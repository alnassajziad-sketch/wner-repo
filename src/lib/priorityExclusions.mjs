export function productFamilyPrefix(value) {
  return String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s\u200B]+/g, '')
    .split('-')[0] || '';
}

export function parseExcludedProductPrefixes(input) {
  return new Set(
    String(input ?? '')
      .split(/[,،;؛\s]+/)
      .map(productFamilyPrefix)
      .filter(Boolean),
  );
}

export function retainAvailableProductPrefixes(input, availablePrefixes = []) {
  const available = new Set(availablePrefixes ?? []);
  return [...parseExcludedProductPrefixes(input)].filter((prefix) => available.has(prefix));
}

export function lineMatchesExcludedProduct(line, product, prefixes) {
  if (!prefixes.size) return false;
  const candidates = [
    line?.productCode,
    line?.productKey,
    product?.code,
    product?.key,
    ...(product?.codes ?? []),
  ];
  return candidates.some((code) => prefixes.has(productFamilyPrefix(code)));
}

export function selectWholePalletsForNonExcludedExport(pallets = [], isExcludedLine) {
  // Exclusions decide whether a pallet qualifies, never which lines are exported.
  return (pallets ?? []).filter((pallet) =>
    (pallet?.lines ?? []).some((line) => !isExcludedLine(line, pallet)));
}

export function collectProductFamilyPrefixes(products = [], pallets = [], packingLines = []) {
  const prefixes = new Set();
  // Only raw source-code cells define product families. Internal normalized keys may
  // introduce hyphens that were absent from the source cell, including around pallet IDs.
  const addCode = (value) => {
    const code = String(value ?? '').trim();
    const separator = code.indexOf('-');
    if (separator <= 0) return;
    const prefix = productFamilyPrefix(code.slice(0, separator));
    if (/^[\p{L}\p{N}]+$/u.test(prefix)) prefixes.add(prefix);
  };

  for (const product of products ?? []) {
    addCode(product?.code);
    for (const code of product?.codes ?? []) addCode(code);
  }
  for (const pallet of pallets ?? []) {
    for (const line of pallet?.lines ?? []) {
      addCode(line?.productCode);
    }
  }
  for (const line of packingLines ?? []) addCode(line?.product);

  return [...prefixes].sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }));
}
