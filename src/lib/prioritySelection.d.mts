import type { PalletLine, Product } from '../types';

export const PALLETS_PER_CONTAINER: 68;
export const MAX_METERS_PER_CONTAINER: 40000;

export function getPrioritySales90(product: Product | undefined): number;

export function recommendPalletShipping(args: {
  fastQty: number;
  slowQty: number;
  extendedQty?: number;
  fastNeedQty?: number;
  slowNeedQty?: number;
  extendedNeedQty?: number;
}): 'fast' | 'slow' | 'extended' | null;

type PlannedPallet = {
  id: string;
  lines: PalletLine[];
  totalQty?: number;
  suggestion?: string | null;
  approved?: string;
  shippingType?: string;
  typeSuggestion?: string | null;
};

type PriorityPallet<T extends PlannedPallet> = {
  pallet: T;
  priority: number;
  fastPriority: number;
  slowPriority: number;
  extendedPriority: number;
  uncoveredMeters: number;
  overageMeters: number;
  hasExcludedProduct: boolean;
  reasonItems: SelectionReasonItem[];
  containerIndex: number;
};

type SelectionReasonItem = {
  productKey: string;
  shippingClass: 'fast' | 'slow' | 'extended';
  sales90: number;
  availableQty: number;
  coverageDays: number;
  targetQty: number;
  previouslySelectedQty: number;
  remainingBeforeQty: number;
  lineQty: number;
  neededQty: number;
  excessQty: number;
};

type ContainerLoad = {
  destination: string;
  pallets: number;
  meters: number;
};

export function selectPriorityPallets<T extends PlannedPallet>(args: {
  palletPlan: T[];
  index: Map<string, Product>;
  requestedContainers: number;
  excludedProductPrefixes: Set<string>;
  excludedPalletIds?: Set<string>;
  normalizeCode: (value: string) => string;
  lineMatchesExcludedProduct: (
    line: PalletLine,
    product: Product | undefined,
    prefixes: Set<string>,
  ) => boolean;
}): {
  capacity: number;
  meterCapacity: number;
  maxMetersPerContainer: number;
  palletsPerContainer: number;
  requestedContainerCount: number;
  containersUsed: number;
  containerLoads: ContainerLoad[];
  selectedMeters: number;
  oversizedPalletCount: number;
  selected: PriorityPallet<T>[];
  selectedIds: Set<string>;
  fastPallets: number;
  slowPallets: number;
  extendedPallets: number;
  unclassifiedPallets: number;
  available: number;
  priorityAvailable: number;
  coverageSelectedCount: number;
  fillSelectedCount: 0;
  remainingCapacityPallets: number;
  remainingCapacityMeters: number;
  remainingNeedMeters: number;
  stopReason: 'capacity-reached' | 'need-covered' | 'container-capacity';
  palletsWithExcludedProducts: number;
};
