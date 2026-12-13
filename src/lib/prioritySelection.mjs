export const PALLETS_PER_CONTAINER = 68;
export const MAX_METERS_PER_CONTAINER = 40000;
const SLOW_COVERAGE_CAP = 1.25;
const EXTENDED_COVERAGE_CAP = 2;

export function getPrioritySales90(product) {
  if (!product) return 0;
  const warehouseSales90 = Math.max(0, Number(product.jeddahSales || 0) + Number(product.riyadhSales || 0));
  const factorySales90 = Math.max(0, Number(product.factorySales || 0));
  return Math.max(warehouseSales90, factorySales90);
}

export function recommendPalletShipping({ fastQty, slowQty, extendedQty = 0, fastNeedQty = 0, slowNeedQty = 0, extendedNeedQty = 0 }) {
  if (fastNeedQty > 0) return 'fast';
  if (slowNeedQty > 0) return 'slow';
  if (extendedNeedQty > 0) return 'extended';
  const ranked = [['fast', fastQty], ['slow', slowQty], ['extended', extendedQty]].sort((a, b) => b[1] - a[1]);
  return ranked[0][1] > ranked[1][1] ? ranked[0][0] : null;
}

export function selectPriorityPallets({
  palletPlan,
  index,
  requestedContainers,
  excludedProductPrefixes,
  excludedPalletIds = new Set(),
  normalizeCode,
  lineMatchesExcludedProduct,
}) {
  const requestedContainerCount = Math.max(0, Math.floor(Number(requestedContainers) || 0));
  const capacity = requestedContainerCount * PALLETS_PER_CONTAINER;
  const meterCapacity = requestedContainerCount * MAX_METERS_PER_CONTAINER;
  const coveredBySelected = new Map();
  const lookupProduct = (line) => index.get(normalizeCode(line.productKey)) || index.get(normalizeCode(line.productCode));
  const eligiblePallets = palletPlan.filter((pallet) => pallet.approved !== 'none' && pallet.shippingType !== 'none');
  const palletMeters = (pallet) => {
    const total = Number(pallet.totalQty);
    if (Number.isFinite(total)) return Math.max(0, total);
    return (pallet.lines || []).reduce((sum, line) => sum + Math.max(0, Number(line.quantity) || 0), 0);
  };
  const destinationOf = (pallet) => pallet.approved || pallet.suggestion || 'unassigned';
  const containerLoads = [];
  const findContainerIndex = (pallet) => {
    const meters = palletMeters(pallet);
    if (meters > MAX_METERS_PER_CONTAINER + 0.001) return -1;
    const destination = destinationOf(pallet);
    let bestIndex = -1;
    let leastRemaining = Infinity;
    for (let i = 0; i < containerLoads.length; i += 1) {
      const load = containerLoads[i];
      if (load.destination !== destination || load.pallets >= PALLETS_PER_CONTAINER) continue;
      const loadedMeters = load.meters + meters;
      if (loadedMeters > MAX_METERS_PER_CONTAINER + 0.001) continue;
      const remainingMeters = MAX_METERS_PER_CONTAINER - loadedMeters;
      if (remainingMeters < leastRemaining) {
        bestIndex = i;
        leastRemaining = remainingMeters;
      }
    }
    if (bestIndex >= 0) return bestIndex;
    return containerLoads.length < requestedContainerCount ? containerLoads.length : -1;
  };
  const placePallet = (pallet) => {
    const containerIndex = findContainerIndex(pallet);
    if (containerIndex < 0) return -1;
    if (containerIndex === containerLoads.length) {
      containerLoads.push({ destination: destinationOf(pallet), pallets: 0, meters: 0 });
    }
    const load = containerLoads[containerIndex];
    load.pallets += 1;
    load.meters += palletMeters(pallet);
    return containerIndex;
  };
  const productNeed = (product, alreadyCovered = 0) => {
    const sales90 = getPrioritySales90(product);
    if (sales90 <= 0) return null;
    const available = Math.max(0, Number(product.jeddahStock || 0)
      + Number(product.riyadhStock || 0)
      + Number(product.jeddahTransit || 0)
      + Number(product.riyadhTransit || 0));
    const coverageDays = available / (sales90 / 90);
    const shippingClass = coverageDays <= 60 ? 'fast' : coverageDays <= 90 ? 'slow' : 'extended';
    const targetQty = sales90 * (shippingClass === 'fast' ? 1 : shippingClass === 'slow' ? SLOW_COVERAGE_CAP : EXTENDED_COVERAGE_CAP);
    const remainingGap = Math.max(0, targetQty - available - alreadyCovered);
    return { sales90, available, coverageDays, shippingClass, targetQty, remainingGap };
  };

  const scorePallet = (pallet) => {
    let priority = 0;
    let fastPriority = 0;
    let slowPriority = 0;
    let extendedPriority = 0;
    let uncoveredMeters = 0;
    let overageMeters = 0;
    let hasExcludedProduct = false;
    const reasonItems = [];

    for (const line of pallet.lines || []) {
      const product = lookupProduct(line);
      if (lineMatchesExcludedProduct(line, product, excludedProductPrefixes)) {
        hasExcludedProduct = true;
        continue;
      }
      if (!product) continue;
      const productKey = normalizeCode(product.key || line.productKey || line.productCode);
      const alreadyCovered = coveredBySelected.get(productKey) || 0;
      const need = productNeed(product, alreadyCovered);
      if (!need || need.remainingGap <= 0) continue;

      const lineQty = Math.max(0, Number(line.quantity) || 0);
      const neededQty = Math.min(lineQty, need.remainingGap);
      if (neededQty <= 0) continue;
      const urgency = Math.max(0, (need.targetQty - need.available - alreadyCovered) / need.targetQty);
      const score = neededQty * urgency;
      priority += score;
      uncoveredMeters += neededQty;
      overageMeters += Math.max(0, lineQty - neededQty);
      if (need.shippingClass === 'fast') fastPriority += score;
      else if (need.shippingClass === 'slow') slowPriority += score;
      else extendedPriority += score;
      reasonItems.push({
        productKey: product.key || line.productKey || line.productCode,
        shippingClass: need.shippingClass,
        sales90: need.sales90,
        availableQty: need.available,
        coverageDays: need.coverageDays,
        targetQty: need.targetQty,
        previouslySelectedQty: alreadyCovered,
        remainingBeforeQty: need.remainingGap,
        lineQty,
        neededQty,
        excessQty: Math.max(0, lineQty - neededQty),
      });
    }

    return {
      pallet,
      priority,
      fastPriority,
      slowPriority,
      extendedPriority,
      uncoveredMeters,
      overageMeters,
      hasExcludedProduct,
      reasonItems,
    };
  };

  const priorityAvailable = eligiblePallets.filter((pallet) => scorePallet(pallet).priority > 0).length;
  const remaining = [...eligiblePallets];
  const selected = [];
  let stopReason = capacity === 0 ? 'capacity-reached' : null;

  while (selected.length < capacity && remaining.length) {
    const ranked = remaining
      .map((pallet) => scorePallet(pallet))
      .filter(({ priority }) => priority > 0)
      .sort((a, b) => b.priority - a.priority
        || b.fastPriority - a.fastPriority
        || b.slowPriority - a.slowPriority
        || b.extendedPriority - a.extendedPriority
        || b.uncoveredMeters - a.uncoveredMeters
        || a.overageMeters - b.overageMeters
        || a.pallet.id.localeCompare(b.pallet.id, undefined, { numeric: true }));
    if (!ranked.length) {
      stopReason = 'need-covered';
      break;
    }
    const next = ranked.find(({ pallet }) => findContainerIndex(pallet) >= 0);
    if (!next) {
      stopReason = 'container-capacity';
      break;
    }

    const containerIndex = placePallet(next.pallet);
    selected.push({ ...next, containerIndex });
    const selectedId = next.pallet.id;
    const remainingIndex = remaining.findIndex((pallet) => pallet.id === selectedId);
    if (remainingIndex >= 0) remaining.splice(remainingIndex, 1);

    // لا تُجزّأ الباليت: كامل كمية كل صنف غير مستثنى تدخل في الرصيد التراكمي.
    for (const line of next.pallet.lines || []) {
      const product = lookupProduct(line);
      if (!product || lineMatchesExcludedProduct(line, product, excludedProductPrefixes)) continue;
      const productKey = normalizeCode(product.key || line.productKey || line.productCode);
      coveredBySelected.set(productKey, (coveredBySelected.get(productKey) || 0) + Math.max(0, Number(line.quantity) || 0));
    }
  }

  if (stopReason === null) stopReason = selected.length >= capacity ? 'capacity-reached' : 'need-covered';
  const selectedIds = new Set(selected.map(({ pallet }) => pallet.id));
  const fastPallets = selected.filter(({ pallet }) => pallet.typeSuggestion === 'fast').length;
  const slowPallets = selected.filter(({ pallet }) => pallet.typeSuggestion === 'slow').length;
  const extendedPallets = selected.filter(({ pallet }) => pallet.typeSuggestion === 'extended').length;
  const unclassifiedPallets = selected.length - fastPallets - slowPallets - extendedPallets;
  const selectedMeters = containerLoads.reduce((sum, load) => sum + load.meters, 0);
  const oversizedPalletCount = eligiblePallets.filter((pallet) => palletMeters(pallet) > MAX_METERS_PER_CONTAINER + 0.001).length;
  const unmetProducts = new Map();
  for (const pallet of remaining) for (const line of pallet.lines || []) {
    const product = lookupProduct(line);
    if (!product || lineMatchesExcludedProduct(line, product, excludedProductPrefixes)) continue;
    const productKey = normalizeCode(product.key || line.productKey || line.productCode);
    const need = productNeed(product, coveredBySelected.get(productKey) || 0);
    if (need) {
      const entry = unmetProducts.get(productKey) || { need, candidateQty: 0 };
      entry.candidateQty += Math.max(0, Number(line.quantity) || 0);
      unmetProducts.set(productKey, entry);
    }
  }
  let remainingNeedMeters = 0;
  for (const { need, candidateQty } of unmetProducts.values()) {
    remainingNeedMeters += Math.min(need.remainingGap, candidateQty);
  }

  return {
    capacity,
    meterCapacity,
    maxMetersPerContainer: MAX_METERS_PER_CONTAINER,
    palletsPerContainer: PALLETS_PER_CONTAINER,
    requestedContainerCount,
    containersUsed: containerLoads.length,
    containerLoads,
    selectedMeters,
    oversizedPalletCount,
    selected,
    selectedIds,
    fastPallets,
    slowPallets,
    extendedPallets,
    unclassifiedPallets,
    available: eligiblePallets.length,
    priorityAvailable,
    coverageSelectedCount: selected.length,
    fillSelectedCount: 0,
    remainingCapacityPallets: Math.max(0, capacity - selected.length),
    remainingCapacityMeters: Math.max(0, meterCapacity - selectedMeters),
    remainingNeedMeters,
    stopReason,
    palletsWithExcludedProducts: excludedPalletIds.size,
  };
}
