import * as XLSX from 'xlsx';
import type { PackingLine, Product, WorkspaceData } from '../types';
import { normalizeCode, normalizePalletId } from './data';

const number = (value: unknown) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const raw = String(value ?? '').replace(/,/g, '').trim();
  if (/^0x[0-9a-f]+$/i.test(raw)) return 0;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : 0;
};
const text = (value: unknown) => String(value ?? '').trim();

function rowsFor(workbook: XLSX.WorkBook, name: string): unknown[][] {
  const sheet = workbook.Sheets[name];
  return sheet ? XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null, raw: true }) as unknown[][] : [];
}

function addMetric(target: Map<string, Product>, keyValue: unknown, codeValue: unknown, patch: Partial<Product>) {
  const key = normalizeCode(keyValue || codeValue);
  if (!key || key === '0' || key === 'TOTAL' || key === 'PRODUCTCODE') return;
  const product = target.get(key) ?? {
    key, code: text(codeValue) || key, codes: [], jeddahStock: 0, riyadhStock: 0,
    jeddahSales: 0, riyadhSales: 0, jeddahTransit: 0, riyadhTransit: 0, totalStock: 0, readyQty: 0,
  };
  const code = text(codeValue);
  if (code && !product.codes.includes(code)) product.codes.push(code);
  for (const [field, value] of Object.entries(patch) as [keyof Product, Product[keyof Product]][]) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      const previous = product[field];
      (product as unknown as Record<string, unknown>)[field] = (typeof previous === 'number' ? previous : 0) + value;
    } else if (value !== undefined) {
      (product as unknown as Record<string, unknown>)[field] = value;
    }
  }
  target.set(key, product);
}

function parsePallets(rows: unknown[][], current: WorkspaceData): WorkspaceData['pallets'] {
  const headerIndex = rows.findIndex((row) => /pallet/i.test(text(row[2])) && /quantity|qty/i.test(text(row[3])));
  if (headerIndex < 0) return [];
  const existing = new Map((current.pallets ?? []).map((pallet) => [String(pallet.id), pallet.currentDestination]));
  const pallets = new Map<string, WorkspaceData['pallets'][number]>();
  for (const row of rows.slice(headerIndex + 1)) {
    const productCode = text(row[0]);
    const palletValue = row[2];
    const palletId = normalizePalletId(palletValue);
    const quantity = number(row[3]);
    if (!productCode || !palletId || palletId === '0' || !Number.isFinite(Number(palletValue)) || quantity <= 0) continue;
    let pallet = pallets.get(palletId);
    if (!pallet) {
      pallet = { id: palletId, currentDestination: existing.get(palletId) ?? '', lines: [] };
      pallets.set(palletId, pallet);
    }
    const productKey = normalizeCode(productCode);
    const product = productCode;
    const line = pallet.lines.find((item) => normalizeCode(item.productKey) === productKey && item.productCode === product);
    if (line) line.quantity += quantity;
    else pallet.lines.push({ productKey, productCode: product, quantity });
  }
  return [...pallets.values()];
}

const fieldIndex = (headers: string[], patterns: RegExp[]) => headers.findIndex((header) => patterns.some((pattern) => pattern.test(header.trim().toLowerCase())));
const codePatterns = [/^product code$/, /^product$/, /^sku$/, /رمز المنتج/, /^المنتج$/];

function parseFlatInventory(rows: unknown[][]): Product[] {
  const headerIndex = rows.slice(0, 10).findIndex((row) => row.some((value) => codePatterns.some((p) => p.test(text(value).toLowerCase()))));
  if (headerIndex < 0) return [];
  const headers = rows[headerIndex].map(text);
  const codeCol = fieldIndex(headers, codePatterns);
  const keyCol = fieldIndex(headers, [/matching|material match|المادة المطابقة|رمز المطابقة/]);
  const columns: [keyof Product, RegExp[]][] = [
    ['jeddahStock', [/jeddah stock|stock jeddah|مخزون جدة/]],
    ['riyadhStock', [/riyadh stock|stock riyadh|مخزون الرياض/]],
    ['jeddahSales', [/jeddah sales|sales jeddah|مبيعات جدة|مبيع جدة/]],
    ['riyadhSales', [/riyadh sales|sales riyadh|مبيعات الرياض|مبيع الرياض/]],
    ['jeddahTransit', [/jeddah transit|transit jeddah|طريق جدة|بالطريق جدة/]],
    ['riyadhTransit', [/riyadh transit|transit riyadh|طريق الرياض|بالطريق الرياض/]],
    ['totalStock', [/^total stock$|اجمالي المخزون|إجمالي المخزون/]],
    ['readyQty', [/ready qty|ready quantity|كمية الجاهز/]],
  ];
  const indexes = columns.map(([field, patterns]) => [field, fieldIndex(headers, patterns)] as const);
  const products = new Map<string, Product>();
  for (const row of rows.slice(headerIndex + 1)) {
    const code = text(row[codeCol]);
    if (!code) continue;
    const patch: Partial<Product> = {};
    for (const [field, index] of indexes) if (index >= 0) patch[field] = number(row[index]) as never;
    addMetric(products, keyCol >= 0 ? row[keyCol] : code, code, patch);
  }
  return [...products.values()];
}

export function parseInventoryWorkbook(workbook: XLSX.WorkBook, current: WorkspaceData): WorkspaceData {
  const products = new Map<string, Product>();
  const main = rowsFor(workbook, 'main');
  const headerIndex = main.findIndex((row) => text(row[0]).toLowerCase() === 'pallet' && text(row[1]).toLowerCase() === 'product code');
  if (headerIndex >= 0) {
    const header = main[headerIndex].map((value) => text(value).toLowerCase());
    const col = (pattern: RegExp, fallback: number) => fieldIndex(header, [pattern]) >= 0 ? fieldIndex(header, [pattern]) : fallback;
    const palletCol = col(/^pallet$/, 0), codeCol = col(/^product code$/, 1), qtyCol = col(/sum of quantity|^quantity$/, 2);
    const keyCol = col(/المادة المطابقة|matching material/, 3), jSalesCol = col(/مبيعات جدة|jeddah sales/, 4), rSalesCol = col(/مبيعات الرياض|riyadh sales/, 5);
    const jStockCol = col(/مخزون جدة|jeddah stock/, 6), rStockCol = col(/مخزون الرياض|riyadh stock/, 7);
    const jTransitCol = col(/بالطريق جدة|jeddah transit/, 8), rTransitCol = col(/بالطريق الرياض|riyadh transit/, 9);
    const totalCol = col(/اجمالي المخزون|إجمالي المخزون|total stock/, 10), readyCol = col(/كمية الجاهز|ready qty/, 11);
    const destinationCol = col(/pallet destination/, 12), factorySalesCol = col(/مبيع 3 اشهر مصنف|factory sales/, 13);
    const seenFacts = new Map<string, Set<string>>();
    const pallets = new Map<string, WorkspaceData['pallets'][number]>();
    for (const row of main.slice(headerIndex + 1)) {
      const code = text(row[codeCol]);
      const keyValue = row[keyCol] || code;
      if (code) {
        const productKey = normalizeCode(keyValue);
        let seen = seenFacts.get(productKey);
        if (!seen) { seen = new Set(); seenFacts.set(productKey, seen); }
        // MAIN repeats product metrics for each pallet line; count each source product code once.
        if (!seen.has(code)) {
          seen.add(code);
          addMetric(products, keyValue, code, {
            jeddahSales: number(row[jSalesCol]), riyadhSales: number(row[rSalesCol]),
            jeddahStock: number(row[jStockCol]), riyadhStock: number(row[rStockCol]),
            jeddahTransit: number(row[jTransitCol]), riyadhTransit: number(row[rTransitCol]),
            totalStock: number(row[totalCol]), readyQty: number(row[readyCol]),
            ...(typeof row[factorySalesCol] === 'number' && Number.isFinite(row[factorySalesCol]) ? { factorySales: row[factorySalesCol] as number } : {}),
          });
        }
      }
      const id = text(row[palletCol]);
      const quantity = number(row[qtyCol]);
      if (!id || id === '0' || id.toUpperCase() === 'TOTAL' || !code || quantity <= 0) continue;
      let pallet = pallets.get(id);
      if (!pallet) { pallet = { id, currentDestination: text(row[destinationCol]), lines: [] }; pallets.set(id, pallet); }
      const productKey = normalizeCode(keyValue);
      const line = pallet.lines.find((item) => item.productKey === productKey && item.productCode === code);
      if (line) line.quantity += quantity;
      else pallet.lines.push({ productKey, productCode: code, quantity });
    }
    const parsedPallets = [...pallets.values()];
    if (parsedPallets.length) current = { ...current, pallets: parsedPallets };
  }
  if (!products.size) throw new Error('لم أجد بيانات منتجات في ورقة main. تأكد من وجود أعمدة Product Code والمادة المطابقة.');
  return { source: 'استيراد جديد', products: [...products.values()].sort((a, b) => a.key.localeCompare(b.key)), packingLines: [], pallets: current.pallets ?? [] };
}

export function parsePackingTable(rows: unknown[][]): PackingLine[] {
  if (!rows.length) return [];
  const headers = rows[0].map((value) => text(value).toLowerCase());
  const packingCol = fieldIndex(headers, [/packing list|packing|list no|رقم القائمة|قائمة التعبئة/]);
  const productCol = fieldIndex(headers, [/^product$|product code|sku|المنتج|رمز المنتج/]);
  const quantityCol = fieldIndex(headers, [/^qty$|quantity|كمية/]);
  const destinationCol = fieldIndex(headers, [/destination|location|الوجهة|الموقع/]);
  const hasHeader = packingCol >= 0 || productCol >= 0 || quantityCol >= 0 || destinationCol >= 0;
  const pick = (row: unknown[], index: number, fallback: number) => text(row[index >= 0 ? index : fallback]);
  const sourceRows = hasHeader ? rows.slice(1) : rows;
  return sourceRows.map((row) => ({
    packingList: pick(row, packingCol, 0),
    product: pick(row, productCol, 1),
    quantity: number(row[quantityCol >= 0 ? quantityCol : 2]),
    destination: pick(row, destinationCol, 3),
  })).filter((row) => row.packingList || row.product);
}

export async function readWorkbook(file: File): Promise<XLSX.WorkBook> {
  if (/\.csv$/i.test(file.name)) {
    const parsed = XLSX.read(await file.text(), { type: 'string', dense: true });
    const first = parsed.Sheets[parsed.SheetNames[0]];
    if (!first) throw new Error('ملف CSV فارغ.');
    return { SheetNames: ['main'], Sheets: { main: first } } as XLSX.WorkBook;
  }
  const data = await file.arrayBuffer();
  return XLSX.read(data, { type: 'array', cellDates: true, sheets: ['main'] });
}
