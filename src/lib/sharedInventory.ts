import type { Pallet, Product, WorkspaceData } from '../types';

export type SharedInventory = Pick<WorkspaceData, 'products' | 'pallets' | 'source'>;

/** Build a versioned envelope with gzip-compressed JSON and the original workbook bytes. */
export async function publishSharedInventory(file: File, data: SharedInventory): Promise<void> {
  const metadata = new TextEncoder().encode(JSON.stringify({
    source: file.name,
    products: data.products as Product[],
    pallets: data.pallets as Pallet[],
  }));
  const compressedBuffer = await new Response(
    new Blob([metadata]).stream().pipeThrough(new CompressionStream('gzip')),
  ).arrayBuffer();
  const compressedMetadata = new Uint8Array(compressedBuffer);
  const sourceBytes = new Uint8Array(await file.arrayBuffer());
  const metadataOffset = 12;
  const sourceOffset = metadataOffset + compressedMetadata.byteLength;
  const body = new Uint8Array(sourceOffset + sourceBytes.byteLength);
  body.set([0x53, 0x46, 0x42, 0x32], 0); // SFB2
  const view = new DataView(body.buffer);
  view.setUint32(4, metadata.byteLength, false);
  view.setUint32(8, compressedMetadata.byteLength, false);
  body.set(compressedMetadata, metadataOffset);
  body.set(sourceBytes, sourceOffset);

  const response = await fetch('/api/inventory', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/vnd.stockflow.inventory-bundle' },
    body,
  });
  if (response.status === 401) throw new Error('انتهت جلسة الدخول؛ سجّل الدخول مجددًا ثم أعد رفع المصنف.');
  if (!response.ok) {
    const detail = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(detail.error || `تعذر حفظ المصنف المشترك (HTTP ${response.status}).`);
  }
}
