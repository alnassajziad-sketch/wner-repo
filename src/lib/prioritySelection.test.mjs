import assert from 'node:assert/strict';
import test from 'node:test';
import { getPrioritySales90, recommendPalletShipping, selectPriorityPallets } from './prioritySelection.mjs';

const normalizeCode = (value) => String(value || '').trim().toUpperCase();
const makeProduct = (key, { sales90 = 90, stock = 0, factorySales } = {}) => ({
  key,
  jeddahSales: sales90,
  riyadhSales: 0,
  jeddahStock: stock,
  riyadhStock: 0,
  jeddahTransit: 0,
  riyadhTransit: 0,
  factorySales,
});
const makePallet = (id, productKey, quantity, extra = {}) => ({
  id: String(id),
  lines: [{ productKey, productCode: productKey, quantity }],
  typeSuggestion: 'fast',
  ...extra,
});
const select = ({ palletPlan, products, requestedContainers = 1, excludedProductPrefixes = new Set() }) => {
  const index = new Map(products.map((product) => [normalizeCode(product.key), product]));
  return selectPriorityPallets({
    palletPlan,
    index,
    requestedContainers,
    excludedProductPrefixes,
    normalizeCode,
    lineMatchesExcludedProduct: (_line, product, prefixes) => prefixes.has(product?.key),
  });
};

test('a pallet with uncovered fast demand is recommended fast even when covered slow-item meters dominate', () => {
  assert.equal(recommendPalletShipping({ fastQty: 319.9, slowQty: 400.3, fastNeedQty: 319.9 }), 'fast');
  assert.equal(recommendPalletShipping({ fastQty: 319.9, slowQty: 400.3, fastNeedQty: 0 }), 'slow');
  assert.equal(recommendPalletShipping({ fastQty: 100, slowQty: 100, fastNeedQty: 0 }), null);
});

test('uses the higher factory three-month sales figure to calculate priority coverage', () => {
  const result = select({
    products: [makeProduct('ITEM', { sales90: 100, factorySales: 160 })],
    palletPlan: [makePallet('1', 'ITEM', 100), makePallet('2', 'ITEM', 70)],
  });
  assert.equal(getPrioritySales90({ jeddahSales: 100, riyadhSales: 0, factorySales: 160 }), 160);
  assert.deepEqual(result.selected.map(({ pallet }) => pallet.id), ['1', '2']);
  assert.equal(result.selected[0].reasonItems[0].sales90, 160);
  assert.equal(result.selected[1].reasonItems[0].targetQty, 160);
  assert.equal(result.selected[1].reasonItems[0].neededQty, 60);
});

test('keeps warehouse 90-day sales as the reference when they exceed factory sales', () => {
  const result = select({
    products: [makeProduct('ITEM', { sales90: 160, factorySales: 100 })],
    palletPlan: [makePallet('1', 'ITEM', 170)],
  });
  assert.equal(getPrioritySales90({ jeddahSales: 160, riyadhSales: 0, factorySales: 100 }), 160);
  assert.equal(result.selected[0].reasonItems[0].sales90, 160);
  assert.equal(result.selected[0].reasonItems[0].targetQty, 160);
  assert.equal(result.selected[0].reasonItems[0].neededQty, 160);
});

test('selects extended-coverage products from day 91 through the 200% target at 180 days', () => {
  const result = select({
    products: [makeProduct('EXTENDED', { sales90: 90, stock: 100 })],
    palletPlan: [makePallet('extended-1', 'EXTENDED', 40, { typeSuggestion: 'extended' }), makePallet('extended-2', 'EXTENDED', 50, { typeSuggestion: 'extended' })],
  });
  assert.deepEqual(result.selected.map(({ pallet }) => pallet.id), ['extended-2', 'extended-1']);
  assert.equal(result.selected[0].reasonItems[0].shippingClass, 'extended');
  assert.equal(result.selected[0].reasonItems[0].targetQty, 180);
  assert.equal(result.selected[0].reasonItems[0].remainingBeforeQty, 80);
  assert.equal(result.selected[1].reasonItems[0].remainingBeforeQty, 30);
  assert.equal(result.selected[1].reasonItems[0].neededQty, 30);
  assert.equal(result.extendedPallets, 2);
});

test('does not create extended demand when stock and transit already cover 180 days', () => {
  const result = select({
    products: [makeProduct('EXTENDED', { sales90: 90, stock: 180 })],
    palletPlan: [makePallet('unneeded', 'EXTENDED', 40)],
  });
  assert.equal(result.selected.length, 0);
  assert.equal(result.priorityAvailable, 0);
});

test('stops after fast demand reaches 90-day sales; only whole-pallet excess is allowed', () => {
  const result = select({
    products: [makeProduct('ITEM', { sales90: 100 })],
    palletPlan: [makePallet('1', 'ITEM', 60), makePallet('2', 'ITEM', 50), makePallet('3', 'ITEM', 35)],
  });
  assert.deepEqual(result.selected.map(({ pallet }) => pallet.id), ['1', '2']);
  assert.equal(result.selected[0].reasonItems[0].targetQty, 100);
  assert.equal(result.selected[1].reasonItems[0].remainingBeforeQty, 40);
  assert.equal(result.selected[1].reasonItems[0].excessQty, 10);
  assert.equal(result.selected[1].reasonItems[0].previouslySelectedQty, 60);
  assert.equal(result.remainingNeedMeters, 0);
  assert.equal(result.stopReason, 'need-covered');
  assert.equal(result.fillSelectedCount, 0);
});

test('slow items target no more than 125% of 90-day sales and select only enough to reach the cap', () => {
  const result = select({
    products: [makeProduct('SLOW', { sales90: 100, stock: 70 })],
    palletPlan: [makePallet('slow-1', 'SLOW', 30), makePallet('slow-2', 'SLOW', 30)],
  });
  assert.deepEqual(result.selected.map(({ pallet }) => pallet.id), ['slow-1', 'slow-2']);
  assert.equal(result.selected[0].reasonItems[0].shippingClass, 'slow');
  assert.equal(result.selected[0].reasonItems[0].targetQty, 125);
  assert.equal(result.selected[0].reasonItems[0].remainingBeforeQty, 55);
  assert.equal(result.selected[1].reasonItems[0].remainingBeforeQty, 25);
  assert.equal(result.selected[1].reasonItems[0].neededQty, 25);
  assert.equal(result.selected[1].reasonItems[0].excessQty, 5);
  assert.equal(result.remainingNeedMeters, 0);
});

test('remaining coverable need excludes demand for which no unselected eligible pallet quantity exists', () => {
  const result = select({
    products: [makeProduct('SLOW', { sales90: 100, stock: 100 })],
    palletPlan: [makePallet('only-pallet', 'SLOW', 10)],
  });
  assert.equal(result.selected.length, 1);
  assert.equal(result.remainingNeedMeters, 0);
  assert.equal(result.stopReason, 'need-covered');
});

test('uses accumulated stock, transit, and previously selected quantities against the target', () => {
  const product = makeProduct('ITEM', { sales90: 100, stock: 30 });
  product.jeddahTransit = 20;
  const result = select({
    products: [product],
    palletPlan: [makePallet('1', 'ITEM', 30), makePallet('2', 'ITEM', 30), makePallet('3', 'ITEM', 30)],
  });
  assert.deepEqual(result.selected.map(({ pallet }) => pallet.id), ['1', '2']);
  assert.equal(result.selected[0].reasonItems[0].remainingBeforeQty, 50);
  assert.equal(result.selected[1].reasonItems[0].previouslySelectedQty, 30);
  assert.equal(result.selected[1].reasonItems[0].remainingBeforeQty, 20);
  assert.equal(result.remainingNeedMeters, 0);
});

test('a mixed whole pallet is selected for an unmet item and explains unneeded companion quantity', () => {
  const result = select({
    products: [makeProduct('NEEDED', { sales90: 100 }), makeProduct('COVERED', { sales90: 100, stock: 200 })],
    palletPlan: [{ id: 'mixed', lines: [
      { productKey: 'NEEDED', productCode: 'NEEDED', quantity: 20 },
      { productKey: 'COVERED', productCode: 'COVERED', quantity: 80 },
    ] }],
  });
  assert.equal(result.selected.length, 1);
  assert.equal(result.selected[0].pallet.id, 'mixed');
  assert.equal(result.selected[0].reasonItems.length, 1);
  assert.equal(result.selected[0].reasonItems[0].productKey, 'NEEDED');
  assert.equal(result.selected[0].reasonItems[0].neededQty, 20);
  assert.equal(result.selected[0].reasonItems[0].excessQty, 0);
});

test('does not fill remaining requested capacity after all eligible need is satisfied', () => {
  const result = select({
    products: [makeProduct('URGENT', { sales90: 90 }), makeProduct('COVERED', { sales90: 90, stock: 180 })],
    requestedContainers: 1,
    palletPlan: [makePallet('need', 'URGENT', 20), ...Array.from({ length: 70 }, (_, i) => makePallet(`covered-${i}`, 'COVERED', 10))],
  });
  assert.equal(result.capacity, 68);
  assert.equal(result.available, 71);
  assert.equal(result.priorityAvailable, 1);
  assert.equal(result.selected.length, 1);
  assert.equal(result.remainingCapacityPallets, 67);
  assert.equal(result.remainingCapacityMeters, 39980);
  assert.equal(result.stopReason, 'need-covered');
});

test('excluded product quantities do not add priority, but another needed line retains the whole pallet', () => {
  const result = select({
    products: [makeProduct('NEEDED', { sales90: 100 }), makeProduct('EXCLUDED', { sales90: 100 })],
    excludedProductPrefixes: new Set(['EXCLUDED']),
    palletPlan: [
      { id: 'mixed', lines: [
        { productKey: 'NEEDED', productCode: 'NEEDED', quantity: 20 },
        { productKey: 'EXCLUDED', productCode: 'EXCLUDED', quantity: 80 },
      ] },
      makePallet('excluded-only', 'EXCLUDED', 40),
    ],
  });
  assert.deepEqual(result.selected.map(({ pallet }) => pallet.id), ['mixed']);
  assert.equal(result.selected[0].hasExcludedProduct, true);
});

test('respects whole-pallet container limits and keeps each destination in separate loads', () => {
  const product = makeProduct('ITEM', { sales90: 500000 });
  const palletPlan = Array.from({ length: 680 }, (_, i) => makePallet(
    String(i + 1), 'ITEM', 1000, { suggestion: i % 2 === 0 ? 'jeddah' : 'riyadh' },
  ));
  const result = select({ palletPlan, products: [product], requestedContainers: 10 });
  assert.equal(result.capacity, 680);
  assert.equal(result.meterCapacity, 400000);
  assert.equal(result.selected.length, 400);
  assert.equal(result.selectedMeters, 400000);
  assert.equal(result.containersUsed, 10);
  assert.equal(result.stopReason, 'container-capacity');
  assert.ok(result.containerLoads.every((load) => load.pallets <= 68 && load.meters <= 40000));
  const destinationsByContainer = new Map();
  for (const { pallet, containerIndex } of result.selected) {
    const destination = pallet.suggestion;
    const current = destinationsByContainer.get(containerIndex);
    if (current) assert.equal(destination, current);
    else destinationsByContainer.set(containerIndex, destination);
  }
});

test('the 68-pallet limit applies independently of the meter limit', () => {
  const product = makeProduct('ITEM', { sales90: 50000 });
  const result = select({
    products: [product],
    requestedContainers: 1,
    palletPlan: Array.from({ length: 70 }, (_, i) => makePallet(String(i + 1), 'ITEM', 500)),
  });
  assert.equal(result.selected.length, 68);
  assert.equal(result.selectedMeters, 34000);
  assert.equal(result.containerLoads[0].pallets, 68);
  assert.equal(result.stopReason, 'capacity-reached');
});

test('skips a pallet above 40,000 meters and continues with candidates that fit', () => {
  const result = select({
    products: [makeProduct('ITEM', { sales90: 40000 })],
    requestedContainers: 1,
    palletPlan: [makePallet('large', 'ITEM', 40001), makePallet('fit-1', 'ITEM', 20000), makePallet('fit-2', 'ITEM', 20000)],
  });
  assert.deepEqual(result.selected.map(({ pallet }) => pallet.id), ['fit-1', 'fit-2']);
  assert.equal(result.selectedMeters, 40000);
  assert.equal(result.oversizedPalletCount, 1);
  assert.equal(result.selectedIds.has('large'), false);
});
