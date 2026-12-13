export function productFamilyPrefix(value: unknown): string;
export function parseExcludedProductPrefixes(input: string): Set<string>;
export function retainAvailableProductPrefixes(input: string, availablePrefixes?: readonly string[] | null): string[];
export function lineMatchesExcludedProduct(
  line: { productCode?: string; productKey?: string } | undefined,
  product: { code?: string; key?: string; codes?: string[] } | undefined,
  prefixes: ReadonlySet<string>,
): boolean;

export function selectWholePalletsForNonExcludedExport<
  TLine,
  TPallet extends { lines?: readonly TLine[] | null },
>(
  pallets: readonly TPallet[] | null | undefined,
  isExcludedLine: (line: TLine, pallet: TPallet) => boolean,
): TPallet[];

export function collectProductFamilyPrefixes(
  products?: readonly ({ code?: unknown; key?: unknown; codes?: readonly unknown[] } | null | undefined)[] | null,
  pallets?: readonly ({ lines?: readonly ({ productCode?: unknown; productKey?: unknown } | null | undefined)[] | null } | null | undefined)[] | null,
  packingLines?: readonly ({ product?: unknown } | null | undefined)[] | null,
): string[];
