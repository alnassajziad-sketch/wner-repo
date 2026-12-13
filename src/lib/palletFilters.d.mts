export type PalletFilterItem = {
  id: string | number;
  shippingType?: string | null;
  typeSuggestion?: string | null;
  lines?: Array<{ productCode?: string | null }>;
};

export type PalletFilterOptions = {
  shippingFilter?: 'all' | 'fast' | 'slow' | 'extended';
  showSelectedOnly?: boolean;
  selectedIds?: ReadonlySet<string | number>;
  query?: string;
};

export function filterPallets<T extends PalletFilterItem>(pallets: readonly T[], options?: PalletFilterOptions): T[];

export type ApprovalPallet = {
  id: string | number;
  lines?: Array<{ productKey?: string | null; productCode?: string | null; quantity?: number }>;
};

export function palletContentFingerprint(pallet: ApprovalPallet): string;

export function cleanPalletApprovals<Destination extends string, ShippingType extends string>(
  pallets: readonly ApprovalPallet[],
  state?: {
    destinations?: Record<string, Destination>;
    shippingTypes?: Record<string, ShippingType>;
    fingerprints?: Record<string, string>;
  },
): {
  destinations: Record<string, Destination>;
  shippingTypes: Record<string, ShippingType>;
  fingerprints: Record<string, string>;
};
