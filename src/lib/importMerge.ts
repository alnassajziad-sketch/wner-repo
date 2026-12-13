import type { Pallet, Product, WorkspaceData } from '../types';
import { normalizeCode } from './data';

const palletId = (value: unknown) => String(value ?? '').trim().replace(/^(\d+)\.0+$/, '$1');

export interface ImportMergeStats {
  refreshedProducts: number;
  removedProducts: number;
  refreshedPallets: number;
}

export function mergeImportedInventory(
  current: WorkspaceData,
  imported: Pick<WorkspaceData, 'products' | 'pallets' | 'source'>,
): { workspace: WorkspaceData; stats: ImportMergeStats } {
  // MAIN is the single source of truth: products missing from the file are dropped so the
  // dashboard totals always equal the imported workbook instead of mixing in stale rows.
  const previousProducts = new Map<string, Product>();
  for (const item of current.products) previousProducts.set(normalizeCode(item.key), item);

  const products: Product[] = [];
  let refreshedProducts = 0;
  for (const incoming of imported.products) {
    const key = normalizeCode(incoming.key);
    if (!key || key === '0') continue;
    const previous = previousProducts.get(key);
    if (previous) refreshedProducts += 1;
    const codes = [...new Set([
      ...(previous?.codes ?? []), ...(previous?.code ? [previous.code] : []),
      ...(incoming.codes ?? []), ...(incoming.code ? [incoming.code] : []),
    ])];
    products.push({
      ...incoming,
      key: previous?.key ?? incoming.key,
      code: incoming.code || previous?.code || key,
      codes,
      // MAIN may contain Excel error tokens in this optional column; preserve the last valid value.
      ...(incoming.factorySales === undefined && previous?.factorySales !== undefined ? { factorySales: previous.factorySales } : {}),
    });
  }

  const previousPallets = new Map((current.pallets ?? []).map((pallet) => [palletId(pallet.id), pallet]));
  const uniqueIncoming = new Map<string, Pallet>();
  for (const incomingPallet of imported.pallets) {
    const id = palletId(incomingPallet.id);
    if (!id || id === '0' || id.toUpperCase() === 'TOTAL') continue;
    const existing = uniqueIncoming.get(id);
    if (!existing) {
      uniqueIncoming.set(id, { ...incomingPallet, id });
      continue;
    }
    for (const line of incomingPallet.lines) {
      const existingLine = existing.lines.find((item) => item.productKey === line.productKey && item.productCode === line.productCode);
      if (existingLine) existingLine.quantity += line.quantity;
      else existing.lines.push({ ...line });
    }
  }
  const incomingIds = new Set(uniqueIncoming.keys());
  const matchedPallets = [...incomingIds].filter((id) => previousPallets.has(id)).length;
  const importedPallets: Pallet[] = [...uniqueIncoming.values()].map((pallet) => {
    const previous = previousPallets.get(palletId(pallet.id));
    return {
      ...pallet,
      currentDestination: previous?.currentDestination || pallet.currentDestination || '',
    };
  });
  const workspace: WorkspaceData = {
    source: imported.source,
    products: products.sort((a, b) => a.key.localeCompare(b.key)),
    packingLines: current.packingLines ?? [],
    // MAIN is authoritative for pallet membership: remove previous pallets absent from this import.
    pallets: importedPallets,
  };
  return {
    workspace,
    stats: {
      refreshedProducts,
      removedProducts: Math.max(0, current.products.length - refreshedProducts),
      refreshedPallets: matchedPallets,
    },
  };
}
