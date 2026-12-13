import type { Pallet, Product, WorkspaceData } from '../types';
import { normalizeCode, normalizePalletId } from './data';

const BATCH_SIZE = 2048;
const text = (value: unknown) => String(value ?? '').replace(/^\uFEFF/, '').trim();
const palletIdText = (value: unknown) => normalizePalletId(value);
const numberOrNull = (value: unknown): number | null => {
  const raw = text(value).replace(/,/g, '');
  if (!raw || /^0x[0-9a-f]+$/i.test(raw)) return null;
  const valueAsNumber = Number(raw);
  return Number.isFinite(valueAsNumber) ? valueAsNumber : null;
};
const number = (value: unknown) => numberOrNull(value) ?? 0;
const fieldIndex = (headers: string[], pattern: RegExp[], fallback: number) => {
  const found = headers.findIndex((value) => pattern.some((item) => item.test(value.trim().toLowerCase())));
  return found >= 0 ? found : fallback;
};

interface Columns {
  pallet: number; code: number; quantity: number; key: number; jeddahSales: number; riyadhSales: number;
  jeddahStock: number; riyadhStock: number; jeddahTransit: number; riyadhTransit: number;
  totalStock: number; readyQty: number; destination: number; factorySales: number;
}
interface Accumulator {
  columns: Columns;
  products: Map<string, Product>;
  seenFacts: Map<string, Set<string>>;
  pallets: Map<string, Pallet>;
  existingDestinations: Map<string, string>;
}

function createAccumulator(headersRaw: string[], current: WorkspaceData): Accumulator {
  const headers = headersRaw.map((value) => text(value).toLowerCase());
  const col = (pattern: RegExp, fallback: number) => fieldIndex(headers, [pattern], fallback);
  return {
    columns: {
      pallet: col(/^pallet$/, 0), code: col(/^product code$/, 1), quantity: col(/sum of quantity|^quantity$/, 2),
      key: col(/المادة المطابقة|matching material/, 3), jeddahSales: col(/مبيعات جدة|jeddah sales/, 4),
      riyadhSales: col(/مبيعات الرياض|riyadh sales/, 5), jeddahStock: col(/مخزون جدة|jeddah stock/, 6),
      riyadhStock: col(/مخزون الرياض|riyadh stock/, 7), jeddahTransit: col(/بالطريق جدة|jeddah transit/, 8),
      riyadhTransit: col(/بالطريق الرياض|riyadh transit/, 9), totalStock: col(/اجمالي المخزون|إجمالي المخزون|total stock/, 10),
      readyQty: col(/كمية الجاهز|ready qty/, 11), destination: col(/^pallet destination$/, 12),
      factorySales: col(/مبيع 3 اشهر مصنف|factory sales/, 13),
    },
    products: new Map(), seenFacts: new Map(), pallets: new Map(),
    existingDestinations: new Map((current.pallets ?? []).map((pallet) => [palletIdText(pallet.id), pallet.currentDestination])),
  };
}

function addMetric(acc: Accumulator, keyValue: unknown, codeValue: unknown, patch: Partial<Product>) {
  const key = normalizeCode(keyValue || codeValue);
  if (!key || key === '0' || key === 'TOTAL' || key === 'PRODUCTCODE') return;
  const current = acc.products.get(key) ?? {
    key, code: text(codeValue) || key, codes: [], jeddahStock: 0, riyadhStock: 0,
    jeddahSales: 0, riyadhSales: 0, jeddahTransit: 0, riyadhTransit: 0, totalStock: 0, readyQty: 0,
  };
  const code = text(codeValue);
  if (code && !current.codes.includes(code)) current.codes.push(code);
  for (const [field, value] of Object.entries(patch) as [keyof Product, Product[keyof Product]][]) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      const previous = current[field];
      (current as unknown as Record<string, unknown>)[field] = (typeof previous === 'number' ? previous : 0) + value;
    } else if (value !== undefined) {
      (current as unknown as Record<string, unknown>)[field] = value;
    }
  }
  acc.products.set(key, current);
}

function processRows(acc: Accumulator, rows: string[][]) {
  const c = acc.columns;
  for (const row of rows) {
    const code = text(row[c.code]);
    const keyValue = row[c.key] || code;
    if (code) {
      const key = normalizeCode(keyValue);
      let seen = acc.seenFacts.get(key);
      if (!seen) { seen = new Set(); acc.seenFacts.set(key, seen); }
      // Metrics repeat on every pallet row; aggregate each distinct source code only once.
      if (!seen.has(code)) {
        seen.add(code);
        const factorySales = numberOrNull(row[c.factorySales]);
        addMetric(acc, keyValue, code, {
          jeddahSales: number(row[c.jeddahSales]), riyadhSales: number(row[c.riyadhSales]),
          jeddahStock: number(row[c.jeddahStock]), riyadhStock: number(row[c.riyadhStock]),
          jeddahTransit: number(row[c.jeddahTransit]), riyadhTransit: number(row[c.riyadhTransit]),
          totalStock: number(row[c.totalStock]), readyQty: number(row[c.readyQty]),
          ...(factorySales === null ? {} : { factorySales }),
        });
      }
    }
    const id = palletIdText(row[c.pallet]);
    const quantity = number(row[c.quantity]);
    if (!id || id === '0' || id.toUpperCase() === 'TOTAL' || !code || quantity <= 0) continue;
    let pallet = acc.pallets.get(id);
    if (!pallet) {
      pallet = { id, currentDestination: acc.existingDestinations.get(id) ?? text(row[c.destination]), lines: [] };
      acc.pallets.set(id, pallet);
    }
    const productKey = normalizeCode(keyValue);
    const existingLine = pallet.lines.find((line) => line.productKey === productKey && line.productCode === code);
    if (existingLine) existingLine.quantity += quantity;
    else pallet.lines.push({ productKey, productCode: code, quantity });
  }
}

/** Robust incremental CSV decoder; quoted commas, escaped quotes and multiline fields are supported. */
export async function parseMainCsvBatched(
  file: File,
  current: WorkspaceData,
  onProgress?: (processedRows: number) => void,
): Promise<WorkspaceData> {
  const reader = file.stream().getReader();
  const decoder = new TextDecoder('utf-8');
  let field = '';
  let row: string[] = [];
  let quoted = false;
  let pendingQuote = false;
  let skipLineFeed = false;
  let headerSeen = false;
  let acc: Accumulator | null = null;
  let batch: string[][] = [];
  let processedRows = 0;
  let firstRow = true;

  const finishField = () => { row.push(field); field = ''; };
  const flushBatch = () => {
    if (!batch.length || !acc) return;
    processRows(acc, batch);
    processedRows += batch.length;
    batch = [];
    onProgress?.(processedRows);
  };
  const finishRow = () => {
    finishField();
    if (firstRow) { row[0] = text(row[0]); firstRow = false; }
    if (!headerSeen) {
      if (text(row[0]).toLowerCase() !== 'pallet' || text(row[1]).toLowerCase() !== 'product code') {
        throw new Error('ملف CSV لا يحتوي على عناوين ورقة MAIN المتوقعة.');
      }
      acc = createAccumulator(row, current);
      headerSeen = true;
    } else {
      batch.push(row);
      if (batch.length >= BATCH_SIZE) flushBatch();
    }
    row = [];
  };
  const consume = (chunk: string, final = false) => {
    if (!chunk && !final) return;
    let i = 0;
    if (skipLineFeed) { if (chunk[i] === '\n') i += 1; skipLineFeed = false; }
    if (pendingQuote) {
      if (chunk[i] === '"') { field += '"'; i += 1; }
      else quoted = false;
      pendingQuote = false;
    }
    for (; i < chunk.length; i += 1) {
      const ch = chunk[i];
      if (quoted) {
        if (ch === '"') {
          if (i + 1 < chunk.length) {
            if (chunk[i + 1] === '"') { field += '"'; i += 1; }
            else quoted = false;
          } else if (final) quoted = false;
          else pendingQuote = true;
        } else field += ch;
        continue;
      }
      if (ch === '"' && field === '') quoted = true;
      else if (ch === ',') finishField();
      else if (ch === '\n') finishRow();
      else if (ch === '\r') { finishRow(); skipLineFeed = true; }
      else field += ch;
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      consume(decoder.decode(value, { stream: true }));
    }
    consume(decoder.decode(), true);
    if (pendingQuote) { quoted = false; pendingQuote = false; }
    if (field.length || row.length) finishRow();
    flushBatch();
    const finalAccumulator = acc as Accumulator | null;
    if (!headerSeen || !finalAccumulator) throw new Error('ملف CSV فارغ أو لا يحتوي على ورقة MAIN.');
    return {
      source: file.name,
      products: [...finalAccumulator.products.values()].sort((a, b) => a.key.localeCompare(b.key)),
      packingLines: current.packingLines ?? [],
      pallets: [...finalAccumulator.pallets.values()],
    };
  } finally {
    reader.releaseLock();
  }
}
