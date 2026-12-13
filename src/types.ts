export interface Product {
  key: string;
  code: string;
  codes: string[];
  jeddahStock: number;
  riyadhStock: number;
  jeddahSales: number;
  riyadhSales: number;
  jeddahTransit: number;
  riyadhTransit: number;
  totalStock: number;
  readyQty: number;
  /** مبيع 3 أشهر من المصنف (ورقة main، عمود «مبيع 3 اشهر مصنف»). */
  factorySales?: number;
}

export interface PackingLine {
  packingList: string;
  product: string;
  quantity: number;
  destination: string;
}

export interface PalletLine {
  productKey: string;
  productCode: string;
  quantity: number;
}

export interface Pallet {
  id: string;
  currentDestination: string;
  lines: PalletLine[];
}

export interface WorkspaceData {
  source: string;
  products: Product[];
  packingLines: PackingLine[];
  pallets: Pallet[];
}
