import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanPalletApprovals, filterPallets } from './palletFilters.mjs';

const pallets = [
  { id: '101', shippingType: 'fast', typeSuggestion: 'slow', lines: [{ productCode: 'A-RED', quantity: 4 }] },
  { id: '102', typeSuggestion: 'slow', lines: [{ productCode: 'B-BLUE', quantity: 7 }] },
  { id: '103', typeSuggestion: null, lines: [{ productCode: 'C-GREEN', quantity: 2 }] },
  { id: '104', typeSuggestion: 'fast', lines: [{ productCode: 'A-YELLOW', quantity: 3 }] },
  { id: '105', shippingType: 'extended', typeSuggestion: 'extended', lines: [{ productCode: 'D-EXT', quantity: 5 }] },
];
const selectedIds = new Set(['101', '102', '103']);

test('filters fast and slow selected pallets using manual shipping approval before suggestion', () => {
  assert.deepEqual(filterPallets(pallets, { shippingFilter: 'fast', selectedIds }).map((pallet) => pallet.id), ['101']);
  assert.deepEqual(filterPallets(pallets, { shippingFilter: 'slow', selectedIds }).map((pallet) => pallet.id), ['102']);
});

test('filters the extended coverage shipping class and preserves its manual approval', () => {
  assert.deepEqual(filterPallets(pallets, { shippingFilter: 'extended', selectedIds: new Set(['105']) }).map((pallet) => pallet.id), ['105']);
  const clean = cleanPalletApprovals(pallets, { shippingTypes: { 105: 'extended' } });
  assert.deepEqual(clean.shippingTypes, { 105: 'extended' });
});

test('shows only selected pallets and does not leak unselected pallets into shipping filters', () => {
  assert.deepEqual(filterPallets(pallets, { showSelectedOnly: true, selectedIds }).map((pallet) => pallet.id), ['101', '102', '103']);
  assert.deepEqual(filterPallets(pallets, { shippingFilter: 'fast', showSelectedOnly: true, selectedIds }).map((pallet) => pallet.id), ['101']);
});

test('retains unclassified pallets in the all filter but excludes them from fast and slow', () => {
  assert.deepEqual(filterPallets(pallets, { selectedIds }).map((pallet) => pallet.id), ['101', '102', '103', '104', '105']);
  assert.deepEqual(filterPallets(pallets, { shippingFilter: 'fast', selectedIds }).map((pallet) => pallet.id), ['101']);
  assert.deepEqual(filterPallets(pallets, { shippingFilter: 'slow', selectedIds }).map((pallet) => pallet.id), ['102']);
});

test('search matches pallet ids and product codes case-insensitively alongside other filters', () => {
  assert.deepEqual(filterPallets(pallets, { query: 'a-red' }).map((pallet) => pallet.id), ['101']);
  assert.deepEqual(filterPallets(pallets, { query: '04' }).map((pallet) => pallet.id), ['104']);
  assert.deepEqual(filterPallets(pallets, { query: 'a-', shippingFilter: 'fast', selectedIds }).map((pallet) => pallet.id), ['101']);
});

test('removes approvals for deleted pallets and content-reused pallet ids, preserving legacy live ids once', () => {
  const current = [{ id: '1', lines: [{ productKey: 'ITEM-A', productCode: 'ITEM-A', quantity: 25 }] }];
  const changedContent = [{ id: '1', lines: [{ productKey: 'ITEM-B', productCode: 'ITEM-B', quantity: 25 }] }];
  const legacy = cleanPalletApprovals(current, {
    destinations: { 1: 'jeddah', 9: 'riyadh' },
    shippingTypes: { 1: 'fast', 9: 'slow' },
  });
  assert.deepEqual(legacy.destinations, { 1: 'jeddah' });
  assert.deepEqual(legacy.shippingTypes, { 1: 'fast' });

  const cleaned = cleanPalletApprovals(changedContent, {
    destinations: legacy.destinations,
    shippingTypes: legacy.shippingTypes,
    fingerprints: legacy.fingerprints,
  });
  assert.deepEqual(cleaned.destinations, {});
  assert.deepEqual(cleaned.shippingTypes, {});
  assert.equal(Object.keys(cleaned.fingerprints).length, 1);
});

test('drops malformed approval values and records current fingerprints for surviving pallets', () => {
  const result = cleanPalletApprovals(pallets, {
    destinations: { 101: 'jeddah', 102: 'not-a-city', old: 'riyadh' },
    shippingTypes: { 101: 'fast', 103: 'not-a-type', 105: 'extended' },
  });
  assert.deepEqual(result.destinations, { 101: 'jeddah' });
  assert.deepEqual(result.shippingTypes, { 101: 'fast', 105: 'extended' });
  assert.deepEqual(Object.keys(result.fingerprints).sort(), ['101', '102', '103', '104', '105']);
});

test('treats corrupted local-storage values as empty approval maps', () => {
  const result = cleanPalletApprovals(pallets, {
    destinations: null,
    shippingTypes: ['fast'],
    fingerprints: null,
  });
  assert.deepEqual(result.destinations, {});
  assert.deepEqual(result.shippingTypes, {});
  assert.deepEqual(Object.keys(result.fingerprints).sort(), ['101', '102', '103', '104', '105']);
});
