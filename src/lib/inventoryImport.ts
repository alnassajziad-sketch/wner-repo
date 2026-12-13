import type { Pallet, Product } from '../types';
import type { WorkspaceData } from '../types';

type ImportResult = { products: Product[]; pallets: Pallet[] };

export async function parseInventoryFile(
  file: File,
  current: WorkspaceData,
  onProgress?: (processedRows: number) => void,
): Promise<ImportResult> {
  const buffer = await file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./inventoryImport.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<ImportResult | { error: string } | { progress: number }>) => {
      if ('progress' in event.data) { onProgress?.(event.data.progress); return; }
      worker.terminate();
      if ('error' in event.data) reject(new Error(event.data.error));
      else resolve(event.data);
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message || 'تعذّر تشغيل معالجة المصنف في الخلفية.'));
    };
    worker.postMessage({
      buffer, fileName: file.name,
      current: { source: current.source, products: [], packingLines: [], pallets: current.pallets ?? [] },
    }, [buffer]);
  });
}
