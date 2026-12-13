"""Export the StockFlow pallet plan to a formatted Excel workbook.

Replicates the planner logic in src/App.tsx (default recommendations, no manual approvals).
Usage: python3 scripts/export_pallet_plan.py public/stock.json output.xlsx
"""
import json
import math
import re
import sys
from datetime import date
from copy import copy

from openpyxl import Workbook
from openpyxl.formatting.rule import CellIsRule, DataBarRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

PRIMARY, LIGHT = "1A5F5F", "D3E5E5"
FONT = "Arial"
CAP = 68
MAX_METERS_PER_CONTAINER = 40000
CITY = {"jeddah": "جدة", "riyadh": "الرياض", None: "اختيار يدوي"}
SHIP = {"fast": "سريع · 30–45 يومًا", "slow": "بطيء · 46–90 يومًا", None: "اختيار يدوي"}


def norm(value):
    code = re.sub(r"\s+", "", str(value or "").strip().upper())
    code = re.sub(r"^[A-Z]+(?=\d)", "", code)
    parts = code.split("-")
    if len(parts) > 1:
        return "-".join([parts[0]] + [str(int(p)) if p.isdigit() else p for p in parts[1:]])
    return code


def build_plan(data):
    index = {}
    for p in data["products"]:
        index[norm(p["key"])] = p
        for c in p.get("codes") or []:
            index[norm(c)] = p
    find = lambda line: index.get(norm(line["productKey"])) or index.get(norm(line["productCode"]))
    # قاعدة المناصفة: هدف كل مدينة = (مخزون + بالطريق للمدينتين + كميات البالتات) / 2 لكل صنف
    bal = {}
    for pallet in data["pallets"]:
        for line in pallet["lines"]:
            p = find(line)
            if not p:
                continue
            b = bal.setdefault(norm(p["key"]), {"jeddah": p["jeddahStock"] + p["jeddahTransit"], "riyadh": p["riyadhStock"] + p["riyadhTransit"], "t": p["jeddahStock"] + p["jeddahTransit"] + p["riyadhStock"] + p["riyadhTransit"]})
            b["t"] += float(line["quantity"] or 0)
    for b in bal.values():
        b["t"] /= 2

    def evaluate(pallet):
        jn = rn = ij = ir = 0.0
        for line in pallet["lines"]:
            p = find(line)
            if not p:
                continue
            q = float(line["quantity"] or 0); b = bal[norm(p["key"])]
            jn += min(q, max(0, b["t"] - b["jeddah"])); rn += min(q, max(0, b["t"] - b["riyadh"]))
            ij += abs(b["jeddah"] + q - b["riyadh"]); ir += abs(b["riyadh"] + q - b["jeddah"])
        dest = "jeddah" if jn > rn else "riyadh" if rn > jn else "jeddah" if ij < ir else "riyadh" if ir < ij else None
        return jn, rn, dest

    results = {}
    order = sorted(data["pallets"], key=lambda pl: -abs(evaluate(pl)[0] - evaluate(pl)[1]))
    for pallet in order:
        r = evaluate(pallet); results[pallet["id"]] = r
        if r[2]:
            for line in pallet["lines"]:
                p = find(line)
                if p:
                    bal[norm(p["key"])][r[2]] += float(line["quantity"] or 0)
    plan = []
    for pallet in data["pallets"]:
        total = fast = slow = fast_need = 0.0
        grouped = {}
        for pos, line in enumerate(pallet["lines"]):
            qty = float(line["quantity"] or 0)
            total += qty
            p = find(line)
            key = norm(p["key"]) if p else (norm(line["productKey"] or line["productCode"]) or f"u{pos}")
            g = grouped.setdefault(key, {"key": key, "code": line["productCode"] or line["productKey"], "qty": 0.0, "p": p})
            g["qty"] += qty
            if not p:
                continue
            sales = p["jeddahSales"] + p["riyadhSales"]
            avail = p["jeddahStock"] + p["riyadhStock"] + p["jeddahTransit"] + p["riyadhTransit"]
            if sales > 0:
                if avail / (sales / 90) <= 60:
                    fast += qty
                    fast_need += min(qty, max(0, sales - avail))
                else:
                    slow += qty
        jn, rn, dest = results[pallet["id"]]
        ship = "fast" if fast_need > 0 or fast > slow else "slow" if slow > fast else None
        plan.append({"id": pallet["id"], "total": total, "jn": jn, "rn": rn, "dest": dest,
                     "ship": ship, "fast": fast, "slow": slow, "lines": list(grouped.values())})
    product_totals = {}
    for pallet in plan:
        for line in pallet["lines"]:
            product_totals[line["key"]] = product_totals.get(line["key"], 0.0) + line["qty"]
    for pallet in plan:
        for line in pallet["lines"]:
            line["all_pallet_qty"] = product_totals[line["key"]]
    return plan


thin = Side(style="thin", color="D1D1D1")
head_bottom = Side(style="medium", color=PRIMARY)


def style_block(ws, r1, r2, c1, c2):
    for r in range(r1, r2 + 1):
        for c in range(c1, c2 + 1):
            ws.cell(r, c).border = Border(left=thin if c == c1 else None, right=thin if c == c2 else None,
                                          top=thin, bottom=head_bottom if r == r1 else thin)


def header(ws, row, col, titles):
    for i, t in enumerate(titles):
        cell = ws.cell(row, col + i, t)
        cell.font = Font(name=FONT, size=10, bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", start_color=PRIMARY)
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    ws.row_dimensions[row].height = 34


def title(ws, text, sub, width):
    ws.sheet_view.rightToLeft = True
    ws.sheet_view.showGridLines = False
    ws.column_dimensions["A"].width = 3
    ws.merge_cells(start_row=2, start_column=2, end_row=2, end_column=1 + width)
    ws["B2"] = text
    ws["B2"].font = Font(name=FONT, size=18, bold=True, color=PRIMARY)
    ws.row_dimensions[2].height = 34
    ws.merge_cells(start_row=3, start_column=2, end_row=3, end_column=1 + width)
    ws["B3"] = sub
    ws["B3"].font = Font(name=FONT, size=10, italic=True, color="666666")
    ws["B3"].alignment = Alignment(wrap_text=True, vertical="top")
    ws.row_dimensions[3].height = 30


def write_rows(ws, start, rows, formats):
    for r, values in enumerate(rows, start):
        for c, v in enumerate(values, 2):
            cell = ws.cell(r, c, v)
            cell.font = Font(name=FONT, size=10)
            fmt = formats[c - 2]
            if fmt:
                cell.number_format = fmt
                cell.alignment = Alignment(horizontal="right", vertical="center")
            else:
                cell.alignment = Alignment(horizontal="center", vertical="center")
            if (r - start) % 2:
                cell.fill = PatternFill("solid", start_color="F7FAFA")


def main(src, out):
    data = json.load(open(src, encoding="utf-8"))
    plan = build_plan(data)
    today = date.today().isoformat()
    wb = Workbook()

    from openpyxl.worksheet.datavalidation import DataValidation
    from openpyxl.workbook.properties import CalcProperties
    wb.calculation = CalcProperties(fullCalcOnLoad=True)
    DS, PS = "تفاصيل الأصناف", "البالتات"
    D, P = f"'{DS}'!", f"'{PS}'!"

    # 1) Detail sheet = master input (first row of each pallet is the editable cell)
    ws3 = wb.active
    ws3.title = DS
    cols3 = ["رقم الباليت", "الوجهة المعتمدة", "نوع الشحن المعتمد", "المنتج", "كمية الباليت (م)", "إجمالي كمية الصنف في جميع الباليتات (م)", "إجمالي المخزون + الطريق (م)",
             "مبيعات المصنف · 3 أشهر (م)", "إجمالي مبيعات المستودع · 90 يومًا (م)", "مخزون جدة (م)",
             "مخزون الرياض (م)", "مبيعات جدة · 90 يومًا (م)", "مبيعات الرياض · 90 يومًا (م)",
             "بالطريق إلى جدة (م)", "بالطريق إلى الرياض (م)"]
    title(ws3, "تفاصيل أصناف البالتات — الورقة الأساسية للتعديل", "عدّل الوجهة ونوع الشحن هنا فقط: الخانات الصفراء هي أول صف لكل باليت، وباقي صفوف الباليت تتبعها تلقائيًا. ورقتا «البالتات» و«الملخص» مربوطتان بهذه الورقة.", len(cols3))
    header(ws3, 5, 2, cols3)
    rows3, inputs, follows, pallet_end_rows = [], [], [], []
    for p in plan:
        first = None
        for g in p["lines"]:
            r = 6 + len(rows3)
            pr = g["p"]
            vals = [pr[k] if pr else None for k in ("jeddahStock", "riyadhStock", "jeddahSales", "riyadhSales", "jeddahTransit", "riyadhTransit")]
            fs = pr.get("factorySales") if pr else None
            if first is None:
                first = r; inputs.append(r)
                dest, ship = (CITY[p["dest"]] if p["dest"] else None), (SHIP[p["ship"]] if p["ship"] else None)
            else:
                follows.append(r)
                dest, ship = f'=IF($C${first}="","",$C${first})', f'=IF($D${first}="","",$D${first})'
            rows3.append([p["id"], dest, ship, g["code"] + ("" if pr else " (غير مطابق)"), g["qty"], None, None, fs, None, *vals])
        if p["lines"]:
            pallet_end_rows.append(5 + len(rows3))
    write_rows(ws3, 6, rows3, [None, None, None, None] + ["#,##0.0"] * 11)
    last3 = 5 + len(rows3)
    for r in range(6, last3 + 1):
        total_item = ws3.cell(r, 7, f'=SUMIF($E$6:$E${last3},E{r},$F$6:$F${last3})')
        total_item.number_format = "#,##0.0"
        s_ = ws3.cell(r, 10, f'=IF(K{r}="","",M{r}+N{r})')
        s_.number_format = "#,##0.0"; s_.font = Font(name=FONT, size=10, bold=True, color="1D5F8A")
        s_.fill = PatternFill("solid", start_color="F3F8FC"); s_.alignment = Alignment(horizontal="right", vertical="center")
        c = ws3.cell(r, 8, f'=IF(K{r}="","",K{r}+L{r}+O{r}+P{r})')
        c.number_format = "#,##0.0"; c.font = Font(name=FONT, size=10, bold=True, color="16816B")
        c.fill = PatternFill("solid", start_color="EEF7F3"); c.alignment = Alignment(horizontal="right", vertical="center")
        ws3.cell(r, 5).alignment = Alignment(horizontal="left", vertical="center", indent=1)
    for r in inputs:
        for col in (3, 4):
            ws3.cell(r, col).fill = PatternFill("solid", start_color="FFF6C7"); ws3.cell(r, col).font = Font(name=FONT, size=10, bold=True)
    for r in follows:
        for col in (3, 4):
            ws3.cell(r, col).font = Font(name=FONT, size=9, italic=True, color="8A9599")
    style_block(ws3, 5, last3, 2, 1 + len(cols3))
    pallet_end_side = Side(style="medium", color=PRIMARY)
    sales90_end_col = 2 + cols3.index("إجمالي مبيعات المستودع · 90 يومًا (م)")
    for r in pallet_end_rows:
        for c in range(2, sales90_end_col + 1):
            cell = ws3.cell(r, c)
            border = copy(cell.border)
            border.bottom = pallet_end_side
            cell.border = border
    dv1 = DataValidation(type="list", formula1='"جدة,الرياض,لا أحتاج"', allow_blank=True)
    dv2 = DataValidation(type="list", formula1='"سريع · 30–45 يومًا,بطيء · 46–90 يومًا,لا أحتاج"', allow_blank=True)
    ws3.add_data_validation(dv1); ws3.add_data_validation(dv2)
    dv1.add(f"C6:C{last3}"); dv2.add(f"D6:D{last3}")
    ws3.conditional_formatting.add(f"F6:F{last3}", DataBarRule(start_type="min", end_type="max", color="7FB8A8"))
    ws3.freeze_panes = "F6"
    ws3.auto_filter.ref = f"B5:{get_column_letter(1 + len(cols3))}{last3}"
    for i, w in enumerate((18, 14, 20, 26, 15, 22, 20, 17, 19, 15, 15, 17, 17, 16, 16), 2):
        ws3.column_dimensions[get_column_letter(i)].width = w
    DB, DC, DD, DF = (f"{D}${c}$6:${c}${last3}" for c in "BCDF")

    # 2) Pallet sheet linked to details
    ws2 = wb.create_sheet(PS)
    cols2 = ["رقم الباليت", "عدد الأصناف", "الكمية (م)", "عجز جدة عن النصف (م)", "عجز الرياض عن النصف (م)",
             "الوجهة المقترحة", "كمية سريعة (م)", "كمية بطيئة (م)", "نوع الشحن المقترح", "الوجهة المعتمدة", "نوع الشحن المعتمد", "مصدر الاعتماد"]
    title(ws2, "ملخص البالتات", "محسوبة من ورقة «تفاصيل الأصناف»: عدد الأصناف والكمية والوجهة ونوع الشحن المعتمدان تتحدث تلقائيًا. الأعمدة المقترحة ثابتة من وقت التصدير.", len(cols2))
    header(ws2, 5, 2, cols2)
    rows2 = []
    for i, p in enumerate(plan):
        r = 6 + i
        rows2.append([p["id"], f"=COUNTIF({DB},$B{r})", f"=SUMIF({DB},$B{r},{DF})", p["jn"], p["rn"], CITY[p["dest"]], p["fast"], p["slow"], SHIP[p["ship"]],
                      f'=IFERROR(T(INDEX({DC},MATCH($B{r},{DB},0))),"")', f'=IFERROR(T(INDEX({DD},MATCH($B{r},{DB},0))),"")',
                      f'=IF(OR(AND(K{r}<>"",K{r}<>G{r}),AND(L{r}<>"",L{r}<>J{r})),"يدوي","تلقائي")'])
    write_rows(ws2, 6, rows2, [None, "#,##0", "#,##0.0", "#,##0.0", "#,##0.0", None, "#,##0.0", "#,##0.0", None, None, None, None])
    last2 = 5 + len(rows2)
    for r in range(6, last2 + 1):
        for c in (11, 12):
            ws2.cell(r, c).font = Font(name=FONT, size=10, bold=True, color=PRIMARY)
    style_block(ws2, 5, last2, 2, 1 + len(cols2))
    rng = f"K6:K{last2}"
    ws2.conditional_formatting.add(rng, CellIsRule(operator="equal", formula=['"جدة"'], fill=PatternFill("solid", start_color="E8F5E9")))
    ws2.conditional_formatting.add(rng, CellIsRule(operator="equal", formula=['"الرياض"'], fill=PatternFill("solid", start_color="E6F3FF")))
    ws2.conditional_formatting.add(rng, CellIsRule(operator="equal", formula=['"لا أحتاج"'], fill=PatternFill("solid", start_color="F3EEEE")))
    ws2.freeze_panes = "C6"
    ws2.auto_filter.ref = f"B5:{get_column_letter(1 + len(cols2))}{last2}"
    for i, w in enumerate((18, 12, 13, 17, 17, 16, 14, 14, 20, 16, 20, 16), 2):
        ws2.column_dimensions[get_column_letter(i)].width = w
    previous_detail_ids = f"{D}$B$5:$B${last3 - 1}"

    def detail_pallet_count(destination, shipping=None):
        criteria = [f'--({DB}<>"")', f"--({DB}<>{previous_detail_ids})", f'--({DC}="{destination}")']
        if shipping:
            criteria.append(f'--({DD}="{shipping}")')
        return f"=SUMPRODUCT({','.join(criteria)})"

    # 3) Summary reads its counts and quantities directly from the editable detail sheet.
    ws = wb.create_sheet("الملخص")
    title(ws, "خطة توجيه البالتات — StockFlow", f"المصدر: {data['source']} · تاريخ التصدير: {today} · الكميات بالمتر · الأرقام محسوبة من ورقة «تفاصيل الأصناف»", 7)
    counts = {k: sum(1 for p in plan if p["dest"] == k) for k in ("jeddah", "riyadh", None)}
    ws["B5"] = "تقدير الحاويات (حتى 68 باليتًا أو 40,000 م لكل حاوية)"
    ws["B5"].font = Font(name=FONT, size=13, bold=True, color=PRIMARY)
    header(ws, 6, 2, ["الوجهة", "إجمالي البالتات", "بالتات سريعة", "بالتات بطيئة", "الحاويات التقديرية", "أماكن متبقية", "إجمالي الكمية (م)"])
    rows = []
    for r, label, city in ((7, "جدة", "jeddah"), (8, "الرياض", "riyadh")):
        fast = sum(1 for p in plan if p["dest"] == city and p["ship"] == "fast")
        slow = sum(1 for p in plan if p["dest"] == city and p["ship"] == "slow")
        rows.append([label, detail_pallet_count(label), detail_pallet_count(label, SHIP["fast"]), detail_pallet_count(label, SHIP["slow"]), f"=ROUNDUP(MAX(C{r}/{CAP},H{r}/{MAX_METERS_PER_CONTAINER}),0)", f"=IF(C{r}=0,0,F{r}*{CAP}-C{r})", f'=SUMIF({DC},"{label}",{DF})'])
    rows.append(["لا أحتاج (مستبعدة)", detail_pallet_count("لا أحتاج"), None, None, None, None, f'=SUMIF({DC},"لا أحتاج",{DF})'])
    rows.append(["بانتظار اختيار الوجهة", detail_pallet_count(""), None, None, None, None, f'=SUMIF({DC},"",{DF})'])
    write_rows(ws, 7, rows, [None, "#,##0", "#,##0", "#,##0", "#,##0", "#,##0", "#,##0.0"])
    ws.cell(11, 2, "الإجمالي").font = Font(name=FONT, size=10, bold=True)
    for col, f in ((3, "#,##0"), (4, "#,##0"), (5, "#,##0"), (6, "#,##0"), (7, "#,##0"), (8, "#,##0.0")):
        L = get_column_letter(col)
        c = ws.cell(11, col, f"=SUM({L}7:{L}10)")
        c.number_format, c.font = f, Font(name=FONT, size=10, bold=True)
        c.alignment = Alignment(horizontal="right")
    for col in range(2, 9):
        ws.cell(11, col).fill = PatternFill("solid", start_color=LIGHT)
    style_block(ws, 6, 11, 2, 8)
    notes = [
        "طريقة العمل:",
        "• ورقة «تفاصيل الأصناف» هي الأساس: عدّل الخانات الصفراء (أول صف لكل باليت) للوجهة ونوع الشحن. باقي صفوف الباليت تتبع الصف الأول لأن الباليت لا تتجزأ.",
        "• ورقة «البالتات» وهذا الملخص يتحدثان تلقائيًا من التفاصيل: العدد والكمية والوجهة ونوع الشحن ومصدر الاعتماد والحاويات. أعداد السريع والبطيء مفصّلة لكل مدينة بحسب نوع الشحن المعتمد.",
        "• تقدير الحاويات = الأكبر بين عدد البالتات ÷ 68 وإجمالي الكمية ÷ 40,000 م؛ ويطبّق القيدان معًا على الحاوية.",
        "• سريع/بطيء: التغطية = (مخزون المدينتين + الطريق) ÷ (مبيعات 90 يومًا ÷ 90)؛ ≤60 يومًا سريع (30–45 يومًا)، >60 بطيء (46–90 يومًا). إذا احتوت الباليت صنفًا سريعًا عليه عجز غير مغطى، توصى الباليت كاملة بالسريع. الوجهة المقترحة وفق قاعدة المناصفة 50/50.",
        "• لإرجاع التعديلات للتطبيق: احفظ الملف ثم استورده من زر «استيراد Excel». الخانة الفارغة تعيد التوصية التلقائية، و«لا أحتاج» يستبعد الباليت.",
    ]
    for i, n in enumerate(notes, 13):
        ws.merge_cells(start_row=i, start_column=2, end_row=i, end_column=8)
        ws.cell(i, 2, n).font = Font(name=FONT, size=10, bold=(i == 13), color=PRIMARY if i == 13 else "444444")
        ws.cell(i, 2).alignment = Alignment(wrap_text=True, vertical="top")
        ws.row_dimensions[i].height = 32 if i > 13 else 18
    for col, w in zip("BCDEFGH", (24, 14, 14, 14, 18, 14, 20)):
        ws.column_dimensions[col].width = w
    wb.active = 0

    for s in (ws, ws2, ws3):
        s.page_setup.orientation = "landscape"
        s.page_setup.fitToWidth = 1
        s.sheet_properties.pageSetUpPr.fitToPage = True
        s.page_setup.fitToHeight = 0
    wb.save(out)
    print(f"pallets={len(plan)} detail_rows={len(rows3)} jeddah={counts['jeddah']} riyadh={counts['riyadh']} manual={counts[None]}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
