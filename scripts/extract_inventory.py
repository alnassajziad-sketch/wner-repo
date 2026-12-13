from __future__ import annotations

import json
import re
import sys
from collections import defaultdict
from pathlib import Path

from pyxlsb import open_workbook

SOURCE = Path(sys.argv[1]) if len(sys.argv) > 1 else Path('/home/ubuntu/upload/GlobalStock-Faster.xlsb')
DEST = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).resolve().parents[1] / 'public' / 'stock.json'


def val(row, idx, fallback=None):
    return row[idx] if idx < len(row) and row[idx] is not None else fallback


def clean(value):
    return str(value).strip() if value is not None else ''


def key_for(value):
    text = re.sub(r'\s+', '', clean(value)).upper()
    if not text or text in {'0', '0.0', 'TOTAL', 'PRODUCT CODE'}:
        return ''
    # The workbook's matching-key fields already omit the letter prefix and
    # leading zeroes. Apply the same convention to raw product-code searches.
    text = re.sub(r'^[A-Z]+(?=\d)', '', text)
    parts = text.split('-')
    if len(parts) > 1:
        parts = [parts[0]] + [str(int(p)) if p.isdigit() else p for p in parts[1:]]
    return '-'.join(parts)


def rows_for(wb, name):
    if name not in wb.sheets:
        return []
    with wb.get_sheet(name) as sheet:
        return [[cell.v for cell in row] for row in sheet.rows(sparse=True)]


def index_metrics(rows, key_col, start_row, code_col, value_columns):
    result = {}
    for row in rows[start_row:]:
        key = key_for(val(row, key_col))
        if not key:
            continue
        record = result.setdefault(key, {'key': key, 'codes': [], **{field: 0 for field in value_columns}})
        code = clean(val(row, code_col))
        if code and code not in record['codes']:
            record['codes'].append(code)
        for field, idx in value_columns.items():
            raw = val(row, idx)
            if isinstance(raw, (int, float)):
                record[field] = raw
    return result


with open_workbook(SOURCE) as wb:
    inventory = index_metrics(rows_for(wb, 'المخزون'), 12, 4, 0, {'jeddahStock': 10, 'riyadhStock': 11})
    sales = index_metrics(rows_for(wb, 'المبيعات'), 10, 4, 0, {'jeddahSales': 8, 'riyadhSales': 9})
    transit = index_metrics(rows_for(wb, 'الطريق'), 10, 4, 0, {'jeddahTransit': 8, 'riyadhTransit': 9})
    main_rows = rows_for(wb, 'main')
    main_values = {}
    aliases = defaultdict(set)
    pallet_map = {}
    for row in main_rows[1:]:
        product_code = clean(val(row, 1))
        match = clean(val(row, 3))
        key = key_for(match or product_code)
        if not key:
            continue
        if product_code:
            aliases[key].add(product_code)
        pallet_id = val(row, 0)
        quantity = val(row, 2)
        destination = clean(val(row, 12))
        if isinstance(pallet_id, (int, float)) and pallet_id > 0 and product_code and isinstance(quantity, (int, float)) and quantity > 0:
            pallet = pallet_map.setdefault(str(int(pallet_id)), {'id': str(int(pallet_id)), 'currentDestination': destination, 'lines': []})
            pallet['lines'].append({'productKey': key, 'productCode': product_code, 'quantity': quantity})
        entry = main_values.setdefault(key, {})
        for field, idx in [('totalStock', 10), ('readyQty', 11), ('mainJeddahSales', 4), ('mainRiyadhSales', 5), ('mainJeddahTransit', 8), ('mainRiyadhTransit', 9), ('factorySales', 13)]:
            raw = val(row, idx)
            if isinstance(raw, (int, float)) and (field not in entry or raw > entry[field]):
                entry[field] = raw
    pack_rows = rows_for(wb, 'Sheet1')
    packing_lines = []
    for row in pack_rows[1:]:
        packing_list = clean(val(row, 0))
        product = clean(val(row, 1))
        quantity = val(row, 2)
        destination = clean(val(row, 3))
        if packing_list or product:
            packing_lines.append({'packingList': packing_list, 'product': product,
                                  'quantity': quantity if isinstance(quantity, (int, float)) else 0,
                                  'destination': destination})

    all_keys = set(inventory) | set(sales) | set(transit) | set(main_values)
    products = []
    for key in sorted(all_keys):
        inv = inventory.get(key, {})
        sale = sales.get(key, {})
        ship = transit.get(key, {})
        main = main_values.get(key, {})
        codes = set(aliases[key]) | set(inv.get('codes', [])) | set(sale.get('codes', [])) | set(ship.get('codes', []))
        product_code = next(iter(sorted(codes)), key)
        products.append({
            'key': key,
            'code': product_code,
            'codes': sorted(codes),
            'jeddahStock': inv.get('jeddahStock', 0),
            'riyadhStock': inv.get('riyadhStock', 0),
            'jeddahSales': sale.get('jeddahSales', 0),
            'riyadhSales': sale.get('riyadhSales', 0),
            'jeddahTransit': ship.get('jeddahTransit', 0),
            'riyadhTransit': ship.get('riyadhTransit', 0),
            'totalStock': main.get('totalStock', inv.get('jeddahStock', 0) + inv.get('riyadhStock', 0)),
            'readyQty': main.get('readyQty', 0),
            **({'factorySales': main['factorySales']} if 'factorySales' in main else {}),
        })

    payload = {'source': SOURCE.name, 'products': products, 'packingLines': packing_lines, 'pallets': list(pallet_map.values())}
    DEST.parent.mkdir(parents=True, exist_ok=True)
    DEST.write_text(json.dumps(payload, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    print(f'Wrote {len(products):,} products, {len(packing_lines):,} packing rows, {len(pallet_map):,} pallets to {DEST} ({DEST.stat().st_size / 1024:.0f} KiB)')
