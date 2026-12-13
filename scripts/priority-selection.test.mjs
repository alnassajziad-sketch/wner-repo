import assert from 'node:assert/strict';
import test from 'node:test';
import { lineMatchesExcludedProduct, parseExcludedProductPrefixes } from '../src/lib/priorityExclusions.mjs';
import { selectPriorityPallets } from '../src/lib/prioritySelection.mjs';

const normalizeCode = (value) => String(value ?? '').trim().toUpperCase();

function product(key, sales90, available = 0) {
  return {
    key,
    code: key,
    codes: [key],
    jeddahSales: sales90,
    riyadhSales: 0,
    jeddahStock: available,
    riyadhStock: 0,
    jeddahTransit: 0,
    riyadhTransit: 0,
  };
}

function pallet(id, lines) {
  return { id, lines, approved: undefined, shippingType: undefined, typeSuggestion: 'fast' };
}

function select(palletPlan, products, excluded = '', containers = 1) {
  const index = new Map(products.map((item) => [normalizeCode(item.key), item]));
  return selectPriorityPallets({
    palletPlan,
    index,
    requestedContainers: containers,
    excludedProductPrefixes: parseExcludedProductPrefixes(excluded),
    normalizeCode,
    lineMatchesExcludedProduct,
  });
}

const line = (key, quantity) => ({ productKey: key, productCode: key, quantity });

test('stops selecting after the configured sales coverage cap, allowing only whole-pallet overage', () => {
  const result = select([
    pallet('P-1', [line('A-1', 60)]),
    pallet('P-2', [line('A-1', 50)]),
    pallet('P-3', [line('A-1', 35)]),
  ], [product('A-1', 100)]);

  assert.deepEqual(result.selected.map(({ pallet: selected }) => selected.id), ['P-1', 'P-2']);
  assert.equal(result.selected.length, 2);
  assert.equal(result.selected.reduce((sum, item) => sum + item.pallet.lines[0].quantity, 0), 110);
});

test('prefers the pallet with less unavoidable overage when priority coverage is otherwise equal', () => {
  const result = select([
    pallet('too-large', [line('A-1', 120)]),
    pallet('closer-fit', [line('A-1', 105)]),
  ], [product('A-1', 100)]);

  assert.deepEqual(result.selected.map(({ pallet: selected }) => selected.id), ['closer-fit']);
});

test('keeps selecting a pallet needed by a different product after the first product is covered', () => {
  const result = select([
    pallet('A-1', [line('A-1', 70)]),
    pallet('A-2', [line('A-1', 50)]),
    pallet('B-1', [line('B-1', 40)]),
  ], [product('A-1', 100), product('B-1', 40)]);

  assert.equal(result.selected.length, 3);
  assert.deepEqual(new Set(result.selected.map(({ pallet: selected }) => selected.id)), new Set(['A-1', 'A-2', 'B-1']));
});

test('does not fill remaining capacity when stock and transit already meet the 180-day extended-coverage cap', () => {
  const result = select([
    pallet('already-covered', [line('A-1', 30)]),
  ], [product('A-1', 50, 100)]);

  assert.equal(result.selected.length, 0);
  assert.equal(result.available, 1);
  assert.equal(result.priorityAvailable, 0);
  assert.equal(result.stopReason, 'need-covered');
});

test('excluding 11037 adds no priority, but needed 11024 selects the complete mixed pallet', () => {
  const result = select([
    pallet('992000209059', [
      line('11037-004', 12),
      line('11024-010', 24),
      line('11020-003', 6),
    ]),
    pallet('excluded-only', [line('11037-004', 8)]),
  ], [
    product('11037-004', 100),
    product('11024-010', 24),
    product('11020-003', 20, 100),
  ], '11037');

  assert.deepEqual(result.selected.map(({ pallet: selected }) => selected.id), ['992000209059']);
  assert.equal(result.selected[0].hasExcludedProduct, true);
  assert.deepEqual(result.selected[0].reasonItems.map(({ productKey }) => productKey), ['11024-010']);
  assert.deepEqual(
    result.selected[0].pallet.lines.map(({ productCode }) => productCode),
    ['11037-004', '11024-010', '11020-003'],
  );
});
