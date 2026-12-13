import type { Product } from '../types';

const text = (value: unknown) => String(value ?? '').trim();

/** Pallet IDs are long integers; Excel CSV exports may write them as "9.92E+11". */
export function normalizePalletId(value: unknown): string {
  const raw = text(value);
  if (/^\d+(?:\.\d+)?e\+?\d+$/i.test(raw)) return String(Math.round(Number(raw)));
  return raw.replace(/^(\d+)\.0+$/, '$1');
}

export function normalizeCode(value: unknown): string {
  let code = text(value).toUpperCase().replace(/\s+/g, '');
  code = code.replace(/^[A-Z]+(?=\d)/, '');
  const parts = code.split('-');
  return parts.length > 1
    ? [parts[0], ...parts.slice(1).map((part) => /^\d+$/.test(part) ? String(Number(part)) : part)].join('-')
    : code;
}

export function productMap(products: Product[]) {
  const map = new Map<string, Product>();
  for (const product of products) {
    map.set(normalizeCode(product.key), product);
    for (const code of product.codes ?? []) map.set(normalizeCode(code), product);
  }
  return map;
}

export function downloadCsv(filename: string, rows: (string | number)[][]) {
  const escape = (value: string | number) => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const csv = '\uFEFF' + rows.map((row) => row.map(escape).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = filename; link.click(); URL.revokeObjectURL(url);
}

export function destinationCity(destination: string): 'jeddah' | 'riyadh' | null {
  const normalized = destination.toUpperCase();
  if (normalized.includes('JD') || normalized.includes('JED') || destination.includes('جدة')) return 'jeddah';
  if (normalized.includes('RU') || normalized.includes('RIY') || destination.includes('الرياض')) return 'riyadh';
  return null;
}
