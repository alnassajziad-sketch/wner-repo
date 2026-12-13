import { parseInventoryWorkbook, readWorkbook } from './importers';
import { parseMainCsvBatched } from './mainCsvImporter';
import type { Pallet, Product, WorkspaceData } from '../types';

type ImportRequest = { buffer: ArrayBuffer; fileName: string; current: WorkspaceData };
type ImportResponse = { products: Product[]; pallets: Pallet[] };
type WorkerScope = {
  onmessage: ((event: MessageEvent<ImportRequest>) => void) | null;
  postMessage: (message: ImportResponse | { error: string } | { progress: number }) => void;
};

const worker = self as unknown as WorkerScope;
worker.onmessage = async (event) => {
  try {
    const { buffer, fileName, current } = event.data;
    const file = new File([buffer], fileName);
    const parsed = /\.csv$/i.test(fileName)
      ? await parseMainCsvBatched(file, current, (progress) => worker.postMessage({ progress }))
      : parseInventoryWorkbook(await readWorkbook(file), current);
    worker.postMessage({ products: parsed.products, pallets: parsed.pallets });
  } catch (error) {
    worker.postMessage({ error: error instanceof Error ? error.message : 'تعذّر تحليل المصنف.' });
  }
};
