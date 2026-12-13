const normalize = (value) => String(value ?? '').trim().toLocaleLowerCase();

export function filterPallets(pallets, {
  shippingFilter = 'all',
  showSelectedOnly = false,
  selectedIds = new Set(),
  query = '',
} = {}) {
  const search = normalize(query);
  return pallets.filter((pallet) => {
    const id = String(pallet.id ?? '');
    const selected = selectedIds.has(id);
    if (showSelectedOnly && !selected) return false;
    if (shippingFilter !== 'all' && (!selected || (pallet.shippingType || pallet.typeSuggestion) !== shippingFilter)) return false;
    if (!search) return true;
    return id.toLocaleLowerCase().includes(search)
      || (pallet.lines || []).some((line) => normalize(line.productCode).includes(search));
  });
}

export function palletContentFingerprint(pallet) {
  const content = (pallet.lines || [])
    .map((line) => [normalize(line.productKey || line.productCode), Number(line.quantity) || 0])
    .sort((left, right) => left[0].localeCompare(right[0]) || left[1] - right[1]);
  return JSON.stringify(content);
}

export function cleanPalletApprovals(pallets, {
  destinations = {},
  shippingTypes = {},
  fingerprints = {},
} = {}) {
  destinations = destinations && typeof destinations === 'object' && !Array.isArray(destinations) ? destinations : {};
  shippingTypes = shippingTypes && typeof shippingTypes === 'object' && !Array.isArray(shippingTypes) ? shippingTypes : {};
  fingerprints = fingerprints && typeof fingerprints === 'object' && !Array.isArray(fingerprints) ? fingerprints : {};
  const liveFingerprints = new Map(pallets.map((pallet) => [String(pallet.id), palletContentFingerprint(pallet)]));
  const isCurrent = (id) => liveFingerprints.has(id)
    && (!Object.hasOwn(fingerprints, id) || fingerprints[id] === liveFingerprints.get(id));

  const cleanDestinations = Object.fromEntries(Object.entries(destinations).filter(([id, value]) => (
    isCurrent(id) && ['jeddah', 'riyadh', 'none'].includes(value)
  )));
  const cleanShippingTypes = Object.fromEntries(Object.entries(shippingTypes).filter(([id, value]) => (
    isCurrent(id) && ['fast', 'slow', 'extended', 'none'].includes(value)
  )));

  return {
    destinations: cleanDestinations,
    shippingTypes: cleanShippingTypes,
    fingerprints: Object.fromEntries(liveFingerprints),
  };
}
