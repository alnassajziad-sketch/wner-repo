import type { PalletLine, Product } from '../types';
import { normalizePalletId } from './data';

type City = 'jeddah' | 'riyadh';
type Dest = City | 'none';
type Ship = 'fast' | 'slow' | 'extended' | 'none';

export interface PalletPlanItem {
  id: string;
  totalQty: number;
  jeddahNeed: number;
  riyadhNeed: number;
  suggestion: City | null;
  approved?: Dest;
  fastQty: number;
  slowQty: number;
  extendedQty: number;
  typeSuggestion: Ship | null;
  shippingType?: Ship;
  lines: (PalletLine & { product?: Product })[];
}

const PRIMARY = 'FF1A5F5F';
const LIGHT = 'FFD3E5E5';
const FONT = 'Arial';
const CAP = 68;
const MAX_METERS_PER_CONTAINER = 40000;
const CITY_LABEL: Record<Dest, string> = { jeddah: 'جدة', riyadh: 'الرياض', none: 'لا أحتاج' };
const SHIP_LABEL: Record<Ship, string> = { fast: 'سريع · 30–45 يومًا', slow: 'بطيء · 46–90 يومًا', extended: 'تغطية ممتدة · 91–180 يومًا', none: 'لا أحتاج' };
const PALLET_SHEET = 'البالتات';

const fill = (argb: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb } });
const thin = { style: 'thin' as const, color: { argb: 'FFD1D1D1' } };

const DETAIL_SHEET = 'تفاصيل الأصناف';
const SUMMARY_SHEET = 'الملخص';
type Cell = string | number | null | { formula: string; result?: string | number };
export async function exportPalletPlanExcel(plan: PalletPlanItem[], source: string, filenamePrefix = 'StockFlow_Pallet_Plan', includeShippingBreakdown = true) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'StockFlow';
  wb.created = new Date();
  wb.calcProperties = { fullCalcOnLoad: true };
  const today = new Date().toISOString().slice(0, 10);
  const setup = (name: string, widths: number[], title: string, subtitle: string, frozenCols = 0, frozenRows = 5) => {
    const ws = wb.addWorksheet(name, {
      views: [{ rightToLeft: true, showGridLines: false, state: frozenRows ? 'frozen' : 'normal', xSplit: frozenCols, ySplit: frozenRows }],
      pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    });
    ws.columns = [{ width: 3 }, ...widths.map((width) => ({ width }))];
    const last = widths.length + 1;
    ws.mergeCells(2, 2, 2, last);
    ws.getCell(2, 2).value = title;
    ws.getCell(2, 2).font = { name: FONT, size: 18, bold: true, color: { argb: PRIMARY } };
    ws.getRow(2).height = 34;
    ws.mergeCells(3, 2, 3, last);
    ws.getCell(3, 2).value = subtitle;
    ws.getCell(3, 2).font = { name: FONT, size: 10, italic: true, color: { argb: 'FF666666' } };
    ws.getCell(3, 2).alignment = { wrapText: true, vertical: 'top' };
    ws.getRow(3).height = 30;
    return ws;
  };
  const header = (ws: import('exceljs').Worksheet, row: number, titles: string[]) => {
    titles.forEach((t, i) => {
      const c = ws.getCell(row, i + 2);
      c.value = t;
      c.font = { name: FONT, size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      c.fill = fill(PRIMARY);
      c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      c.border = { top: thin, left: thin, right: thin, bottom: { style: 'medium', color: { argb: PRIMARY } } };
    });
    ws.getRow(row).height = 34;
  };
  const body = (ws: import('exceljs').Worksheet, start: number, rows: Cell[][], formats: (string | null)[]) => {
    rows.forEach((values, r) => {
      values.forEach((v, i) => {
        const c = ws.getCell(start + r, i + 2);
        c.value = v as never;
        c.font = { name: FONT, size: 10 };
        c.border = { top: thin, bottom: thin, left: thin, right: thin };
        if (formats[i]) { c.numFmt = formats[i]!; c.alignment = { horizontal: 'right', vertical: 'middle' }; }
        else c.alignment = { horizontal: 'center', vertical: 'middle' };
        if (r % 2) c.fill = fill('FFF7FAFA');
      });
    });
  };
  const destOf = (p: PalletPlanItem) => p.approved || p.suggestion;
  const shipOf = (p: PalletPlanItem) => p.shippingType || p.typeSuggestion;
  const D = `'${DETAIL_SHEET}'!`; const P = `'${PALLET_SHEET}'!`;

  // 1) تفاصيل الأصناف — الورقة الأساسية للتعديل (أول صف لكل باليت هو خانة الإدخال)
  const cols3 = ['رقم الباليت', 'الوجهة المعتمدة', 'نوع الشحن المعتمد', 'المنتج', 'كمية الباليت (م)', 'إجمالي كمية الصنف في جميع الباليتات (م)', 'إجمالي المخزون + الطريق (م)', 'مبيعات المصنف · 3 أشهر (م)', 'إجمالي مبيعات المستودع · 90 يومًا (م)',
    'مخزون جدة (م)', 'مخزون الرياض (م)', 'مبيعات جدة · 90 يومًا (م)', 'مبيعات الرياض · 90 يومًا (م)', 'بالطريق إلى جدة (م)', 'بالطريق إلى الرياض (م)'];
  const ws3 = setup(DETAIL_SHEET, [18, 14, 20, 26, 15, 22, 20, 17, 19, 15, 15, 17, 17, 16, 16], 'تفاصيل أصناف البالتات — الورقة الأساسية للتعديل',
    'عدّل الوجهة ونوع الشحن هنا فقط: الخانات الصفراء هي أول صف لكل باليت، وباقي صفوف الباليت تتبعها تلقائيًا. ورقتا «البالتات» و«الملخص» مربوطتان بهذه الورقة.', 5);
  header(ws3, 5, cols3);
  const rows3: Cell[][] = []; const firstRow = new Map<string, number>(); const inputRows: number[] = []; const followRows: number[] = []; const palletEndRows: number[] = [];
  const totalDetailRows = plan.reduce((n, item) => n + item.lines.length, 0);
  const productTotals = new Map<string, number>();
  for (const item of plan) for (const line of item.lines) {
    const key = line.productCode || line.productKey;
    productTotals.set(key, (productTotals.get(key) ?? 0) + line.quantity);
  }
  plan.forEach((p) => {
    const firstGroupRow = rows3.length;
    p.lines.forEach((l, i) => {
      const r = 6 + rows3.length; const pr = l.product; const d = destOf(p); const s = shipOf(p);
      const dl = d ? CITY_LABEL[d] : ''; const sl = s ? SHIP_LABEL[s] : '';
      let dest: Cell; let ship: Cell;
      if (i === 0) { firstRow.set(p.id, r); inputRows.push(r); dest = dl || null; ship = sl || null; }
      else { const f = firstRow.get(p.id)!; followRows.push(r); dest = { formula: `IF($C$${f}="","",$C$${f})`, result: dl }; ship = { formula: `IF($D$${f}="","",$D$${f})`, result: sl }; }
      const st = pr ? pr.jeddahStock + pr.riyadhStock + pr.jeddahTransit + pr.riyadhTransit : null;
      rows3.push([String(p.id), dest, ship, (l.productCode || l.productKey) + (pr ? '' : ' (غير مطابق)'), l.quantity,
        { formula: `SUMIF($E$6:$E$${5 + totalDetailRows},E${r},$F$6:$F$${5 + totalDetailRows})`, result: productTotals.get(l.productCode || l.productKey) ?? 0 },
        pr ? { formula: `K${r}+L${r}+O${r}+P${r}`, result: st! } : null, pr?.factorySales ?? null, pr ? { formula: `M${r}+N${r}`, result: pr.jeddahSales + pr.riyadhSales } : null,
        pr?.jeddahStock ?? null, pr?.riyadhStock ?? null, pr?.jeddahSales ?? null, pr?.riyadhSales ?? null, pr?.jeddahTransit ?? null, pr?.riyadhTransit ?? null,
      ]);
    });
    if (rows3.length > firstGroupRow) palletEndRows.push(5 + rows3.length);
  });
  body(ws3, 6, rows3, ['@', null, null, null, ...Array(11).fill('#,##0.0')]);
  const last3 = 5 + rows3.length;
  for (let r = 6; r <= last3; r++) {
    const c = ws3.getCell(r, 8);
    c.font = { name: FONT, size: 10, bold: true, color: { argb: 'FF16816B' } };
    c.fill = fill('FFEEF7F3');
    ws3.getCell(r, 10).font = { name: FONT, size: 10, bold: true };
    ws3.getCell(r, 5).alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
    ws3.getCell(r, 3).dataValidation = { type: 'list', allowBlank: true, formulae: ['"جدة,الرياض,لا أحتاج"'] };
    ws3.getCell(r, 4).dataValidation = { type: 'list', allowBlank: true, formulae: [`"${SHIP_LABEL.fast},${SHIP_LABEL.slow},${SHIP_LABEL.extended},${SHIP_LABEL.none}"`] };
  }
  for (const r of inputRows) for (const col of [3, 4]) { const c = ws3.getCell(r, col); c.fill = fill('FFFFF6C7'); c.font = { name: FONT, size: 10, bold: true }; }
  for (const r of followRows) for (const col of [3, 4]) { const c = ws3.getCell(r, col); c.font = { name: FONT, size: 9, italic: true, color: { argb: 'FF8A9599' } }; }
  const palletEndBorder = { style: 'medium' as const, color: { argb: PRIMARY } };
  const sales90EndColumn = 2 + cols3.indexOf('إجمالي مبيعات المستودع · 90 يومًا (م)');
  for (const r of palletEndRows) for (let col = 2; col <= sales90EndColumn; col++) {
    const cell = ws3.getCell(r, col);
    cell.border = { ...cell.border, bottom: palletEndBorder };
  }
  ws3.autoFilter = { from: { row: 5, column: 2 }, to: { row: last3, column: cols3.length + 1 } };
  const DB = `${D}$B$6:$B$${last3}`; const DC = `${D}$C$6:$C$${last3}`; const DDc = `${D}$D$6:$D$${last3}`; const DF = `${D}$F$6:$F$${last3}`;
  const previousDetailIds = `${D}$B$5:$B$${last3 - 1}`;
  const detailPalletCount = (destination: string, shipping?: string, result = 0): Cell => {
    const criteria = [`--(${DB}<>"")`, `--(${DB}<>${previousDetailIds})`, `--(${DC}="${destination}")`];
    if (shipping) criteria.push(`--(${DDc}="${shipping}")`);
    return { formula: `SUMPRODUCT(${criteria.join(',')})`, result };
  };

  // 2) البالتات — مربوطة بالتفاصيل
  const cols2 = ['رقم الباليت', 'عدد الأصناف', 'الكمية (م)', 'عجز جدة عن النصف (م)', 'عجز الرياض عن النصف (م)', 'الوجهة المقترحة',
    'كمية سريعة (م)', 'كمية بطيئة (م)', 'كمية ممتدة (م)', 'نوع الشحن المقترح', 'الوجهة المعتمدة', 'نوع الشحن المعتمد', 'مصدر الاعتماد'];
  const ws2 = setup(PALLET_SHEET, [18, 12, 13, 17, 17, 16, 14, 14, 14, 20, 16, 20, 16], 'ملخص البالتات',
    'محسوبة من ورقة «تفاصيل الأصناف»: عدد الأصناف والكمية والوجهة ونوع الشحن المعتمدان تتحدث تلقائيًا. الأعمدة المقترحة ثابتة من وقت التصدير.', 2);
  header(ws2, 5, cols2);
  body(ws2, 6, plan.map((p, i) => {
    const r = 6 + i; const d = destOf(p); const s = shipOf(p);
    const dl = d ? CITY_LABEL[d] : ''; const sl = s ? SHIP_LABEL[s] : '';
    const sugD = p.suggestion ? CITY_LABEL[p.suggestion] : 'اختيار يدوي'; const sugS = p.typeSuggestion ? SHIP_LABEL[p.typeSuggestion] : 'اختيار يدوي';
    return [String(p.id), { formula: `COUNTIF(${DB},$B${r})`, result: p.lines.length }, { formula: `SUMIF(${DB},$B${r},${DF})`, result: p.totalQty }, p.jeddahNeed, p.riyadhNeed, sugD,
      p.fastQty, p.slowQty, p.extendedQty, sugS,
      { formula: `IFERROR(T(INDEX(${DC},MATCH($B${r},${DB},0))),"")`, result: dl },
      { formula: `IFERROR(T(INDEX(${DDc},MATCH($B${r},${DB},0))),"")`, result: sl },
      { formula: `IF(OR(AND(K${r}<>"",K${r}<>G${r}),AND(L${r}<>"",L${r}<>J${r})),"يدوي","تلقائي")`, result: (dl && dl !== sugD) || (sl && sl !== sugS) ? 'يدوي' : 'تلقائي' }];
  }), ['@', '#,##0', '#,##0.0', '#,##0.0', '#,##0.0', '#,##0.0', null, '#,##0.0', '#,##0.0', null, null, null, null]);
  const last2 = 5 + plan.length;
  for (let r = 6; r <= last2; r++) for (const col of [11, 12]) ws2.getCell(r, col).font = { name: FONT, size: 10, bold: true, color: { argb: 'FF1A5F5F' } };
  ws2.addConditionalFormatting({ ref: `K6:K${last2}`, rules: [
    { type: 'cellIs', operator: 'equal', formulae: ['"جدة"'], priority: 1, style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFE8F5E9' } } } },
    { type: 'cellIs', operator: 'equal', formulae: ['"الرياض"'], priority: 2, style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFE6F3FF' } } } },
    { type: 'cellIs', operator: 'equal', formulae: ['"لا أحتاج"'], priority: 3, style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFF3EEEE' } } } },
  ] });
  ws2.autoFilter = { from: { row: 5, column: 2 }, to: { row: last2, column: cols2.length + 1 } };
  // 3) الملخص — تُقرأ بياناته مباشرةً من ورقة التفاصيل الأساسية، وليس من ورقة البالتات.
  const ws = setup(SUMMARY_SHEET, includeShippingBreakdown ? [26, 14, 14, 14, 14, 18, 14, 20] : [26, 16, 18, 16, 20], 'خطة توجيه البالتات — StockFlow',
    `المصدر: ${source} · تاريخ التصدير: ${today} · الكميات بالمتر · الأرقام محسوبة من ورقة «تفاصيل الأصناف»`, 0, 0);
  ws.getCell('B5').value = 'تقدير الحاويات (حتى 68 باليتًا أو 40,000 م لكل حاوية)';
  ws.getCell('B5').font = { name: FONT, size: 13, bold: true, color: { argb: PRIMARY } };
  header(ws, 6, includeShippingBreakdown
    ? ['الوجهة', 'إجمالي البالتات', 'بالتات سريعة', 'بالتات بطيئة', 'بالتات ممتدة', 'الحاويات التقديرية', 'أماكن متبقية', 'إجمالي الكمية (م)']
    : ['الوجهة', 'عدد البالتات', 'الحاويات التقديرية', 'أماكن متبقية', 'إجمالي الكمية (م)']);
  const count = (label: string) => plan.filter((p) => { const d = destOf(p); return d && CITY_LABEL[d] === label; });
  const cityRow = (label: string, r: number): Cell[] => { const items = count(label); const n = items.length;
    const fast = items.filter((p) => shipOf(p) === 'fast').length;
    const slow = items.filter((p) => shipOf(p) === 'slow').length;
    const extended = items.filter((p) => shipOf(p) === 'extended').length;
    const meters = items.reduce((sum, p) => sum + p.totalQty, 0);
    // Container-equivalent is bounded by both pallet slots and total meters.
    const containers = Math.round(Math.max(n / CAP, meters / MAX_METERS_PER_CONTAINER) * 100) / 100;
    const free = n ? Math.ceil(containers) * CAP - n : 0;
    const total = detailPalletCount(label, undefined, n);
    const fastCount = detailPalletCount(label, SHIP_LABEL.fast, fast);
    const slowCount = detailPalletCount(label, SHIP_LABEL.slow, slow);
    const extendedCount = detailPalletCount(label, SHIP_LABEL.extended, extended);
    const quantity = { formula: `SUMIF(${DC},"${label}",${DF})`, result: meters };
    return includeShippingBreakdown
      ? [label, total, fastCount, slowCount, extendedCount, { formula: `ROUND(MAX(C${r}/${CAP},I${r}/${MAX_METERS_PER_CONTAINER}),2)`, result: containers }, { formula: `IF(C${r}=0,0,ROUNDUP(G${r},0)*${CAP}-C${r})`, result: free }, quantity]
      : [label, total, { formula: `ROUND(MAX(C${r}/${CAP},F${r}/${MAX_METERS_PER_CONTAINER}),2)`, result: containers }, { formula: `IF(C${r}=0,0,ROUNDUP(D${r},0)*${CAP}-C${r})`, result: free }, quantity]; };
  const skipped = count('لا أحتاج'); const pending = plan.filter((p) => !destOf(p));
  const skippedRow: Cell[] = includeShippingBreakdown
    ? ['لا أحتاج (مستبعدة)', detailPalletCount('لا أحتاج', undefined, skipped.length), null, null, null, null, null, { formula: `SUMIF(${DC},"لا أحتاج",${DF})`, result: skipped.reduce((s, p) => s + p.totalQty, 0) }]
    : ['لا أحتاج (مستبعدة)', detailPalletCount('لا أحتاج', undefined, skipped.length), null, null, { formula: `SUMIF(${DC},"لا أحتاج",${DF})`, result: skipped.reduce((s, p) => s + p.totalQty, 0) }];
  const pendingRow: Cell[] = includeShippingBreakdown
    ? ['بانتظار اختيار الوجهة', detailPalletCount('', undefined, pending.length), null, null, null, null, null, { formula: `SUMIF(${DC},"",${DF})`, result: pending.reduce((s, p) => s + p.totalQty, 0) }]
    : ['بانتظار اختيار الوجهة', detailPalletCount('', undefined, pending.length), null, null, { formula: `SUMIF(${DC},"",${DF})`, result: pending.reduce((s, p) => s + p.totalQty, 0) }];
  const bodyFormats = includeShippingBreakdown
    ? [null, '#,##0', '#,##0', '#,##0', '#,##0', '#,##0.00', '#,##0', '#,##0.0']
    : [null, '#,##0', '#,##0.00', '#,##0', '#,##0.0'];
  body(ws, 7, [cityRow('جدة', 7), cityRow('الرياض', 8), skippedRow, pendingRow], bodyFormats);
  const totalRow: Cell[] = includeShippingBreakdown
    ? ['الإجمالي', { formula: 'SUM(C7:C10)' }, { formula: 'SUM(D7:D10)' }, { formula: 'SUM(E7:E10)' }, { formula: 'SUM(F7:F10)' }, { formula: 'SUM(G7:G10)' }, { formula: 'SUM(H7:H10)' }, { formula: 'SUM(I7:I10)' }]
    : ['الإجمالي', { formula: 'SUM(C7:C10)' }, { formula: 'SUM(D7:D10)' }, { formula: 'SUM(E7:E10)' }, { formula: 'SUM(F7:F10)' }];
  body(ws, 11, [totalRow], bodyFormats);
  for (let c = 2; c <= (includeShippingBreakdown ? 9 : 6); c++) { ws.getCell(11, c).fill = fill(LIGHT); ws.getCell(11, c).font = { name: FONT, size: 10, bold: true }; }
  const notes = [
    'طريقة العمل:',
    '• ورقة «تفاصيل الأصناف» هي الأساس: عدّل الخانات الصفراء (أول صف لكل باليت) للوجهة ونوع الشحن. باقي صفوف الباليت تتبع الصف الأول لأن الباليت لا تتجزأ.',
    includeShippingBreakdown
      ? '• ورقة «البالتات» وهذا الملخص يتحدثان تلقائيًا من التفاصيل: العدد والكمية والوجهة ونوع الشحن ومصدر الاعتماد والحاويات. أعداد السريع والبطيء والتغطية الممتدة مفصّلة لكل مدينة بحسب نوع الشحن المعتمد.'
      : '• ورقة «البالتات» وهذا الملخص يتحدثان تلقائيًا من التفاصيل: العدد والكمية والوجهة ونوع الشحن ومصدر الاعتماد والحاويات.',
    '• تقدير الحاويات = الأكبر بين (عدد البالتات ÷ 68) و(إجمالي الكمية ÷ 40,000 م)؛ القيمة الكسرية تعني حاوية غير ممتلئة، و«أماكن متبقية» تقيس أماكن البالتات غير المستخدمة.',
    '• فئات التغطية: سريع حتى 60 يومًا، بطيء من 61 إلى 90 يومًا، وممتد من 91 إلى 180 يومًا (هدف أقصى 200% من المبيعات المرجعية لـ90 يومًا). المبيعات المرجعية هي الأعلى بين مبيعات المستودع لـ90 يومًا ومبيعات المصنف لثلاثة أشهر. الوجهة المقترحة وفق قاعدة المناصفة 50/50.',
    '• لإرجاع التعديلات للتطبيق: احفظ الملف ثم استورده من زر «استيراد Excel». الخانة الفارغة تعيد التوصية التلقائية، و«لا أحتاج» يستبعد الباليت من الشحن والحاويات.',
  ];
  notes.forEach((n, i) => {
    const r = 13 + i;
    ws.mergeCells(r, 2, r, includeShippingBreakdown ? 9 : 6);
    const c = ws.getCell(r, 2);
    c.value = n;
    c.font = { name: FONT, size: 10, bold: i === 0, color: { argb: i === 0 ? PRIMARY : 'FF444444' } };
    c.alignment = { wrapText: true, vertical: 'top' };
    ws.getRow(r).height = i ? 32 : 18;
  });
  wb.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 0, visibility: 'visible' }];

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filenamePrefix}_${today}.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
export interface PalletImportResult {
  destinations: Record<string, Dest | null>;
  shipping: Record<string, Ship | null>;
  rows: number;
  unknown: number;
}

const cellText = (v: unknown): string => {
  if (v == null) return '';
  if (typeof v === 'object') {
    const o = v as { result?: unknown; text?: unknown; richText?: { text: string }[] };
    if (o.richText) return o.richText.map((t) => t.text).join('');
    if (o.text != null) return String(o.text);
    if (o.result != null) return String(o.result);
  }
  return String(v).trim();
};
const isSkip = (t: string) => /لا\s*[أا]حتاج|غير مطلوب|skip|not needed|^none$/i.test(t);
const parseCity = (t: string): Dest | null => isSkip(t) ? 'none' : /جد|jed/i.test(t) ? 'jeddah' : /رياض|riy|ruh/i.test(t) ? 'riyadh' : null;
const parseShip = (t: string): Ship | null => isSkip(t) ? 'none' : /سريع|fast/i.test(t) ? 'fast' : /بطيء|بطي|slow/i.test(t) ? 'slow' : /ممتد|extended|91\s*[–-]\s*180/i.test(t) ? 'extended' : null;

/** Reads the «البالتات» sheet of an exported plan (or any sheet with the same headers). */
export async function importPalletPlanExcel(file: File, palletIds: Set<string>): Promise<PalletImportResult> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const sheets = [wb.getWorksheet(DETAIL_SHEET), wb.getWorksheet(PALLET_SHEET), ...wb.worksheets].filter(Boolean) as import('exceljs').Worksheet[];
  for (const ws of sheets) {
    let headerRow = 0; let idCol = 0; let destCol = 0; let shipCol = 0;
    for (let r = 1; r <= Math.min(20, ws.rowCount) && !headerRow; r++) {
      ws.getRow(r).eachCell((cell, col) => {
        const t = cellText(cell.value);
        if (t === 'رقم الباليت') { headerRow = r; idCol = col; }
        if (t === 'الوجهة المعتمدة') destCol = col;
        if (t === 'نوع الشحن المعتمد') shipCol = col;
      });
    }
    if (!headerRow || (!destCol && !shipCol)) continue;
    const result: PalletImportResult = { destinations: {}, shipping: {}, rows: 0, unknown: 0 };
    for (let r = headerRow + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const id = normalizePalletId(cellText(row.getCell(idCol).value));
      if (!id) continue;
      if (!palletIds.has(id) || id in result.destinations) { if (!palletIds.has(id)) result.unknown += 1; continue; }
      result.rows += 1;
      if (destCol) result.destinations[id] = parseCity(cellText(row.getCell(destCol).value));
      if (shipCol) result.shipping[id] = parseShip(cellText(row.getCell(shipCol).value));
    }
    return result;
  }
  throw new Error('لم أجد ورقة تحتوي على «رقم الباليت» و«الوجهة المعتمدة» أو «نوع الشحن المعتمد». استخدم ملفًا مُصدَّرًا من StockFlow.');
}
