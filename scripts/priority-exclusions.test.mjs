import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectProductFamilyPrefixes,
  lineMatchesExcludedProduct,
  parseExcludedProductPrefixes,
  retainAvailableProductPrefixes,
  selectWholePalletsForNonExcludedExport,
  productFamilyPrefix,
} from '../src/lib/priorityExclusions.mjs';

test('parses prefixes separated by English or Arabic comma, semicolon, whitespace, and newlines', () => {
  assert.deepEqual(
    [...parseExcludedProductPrefixes(' e12018-016, A12018 ؛ B12018\nC12018')],
    ['E12018', 'A12018', 'B12018', 'C12018'],
  );
});

test('keeps saved exclusions that still exist and drops obsolete prefixes', () => {
  assert.deepEqual(
    retainAvailableProductPrefixes('e12018, 12010, 992000187319', ['E12018', 'A12018']),
    ['E12018'],
  );
});

test('matches product family exactly and ignores case and whitespace', () => {
  const excluded = parseExcludedProductPrefixes('E12018');
  assert.equal(productFamilyPrefix(' e12018 - 016 '), 'E12018');
  assert.equal(lineMatchesExcludedProduct({ productCode: 'E12018-016', productKey: '12018-16' }, undefined, excluded), true);
  assert.equal(lineMatchesExcludedProduct({ productCode: 'E120180-016', productKey: '120180-16' }, undefined, excluded), false);
});

test('uses the matched product catalog code when the pallet row only has a normalized key', () => {
  const excluded = parseExcludedProductPrefixes('A12018');
  assert.equal(
    lineMatchesExcludedProduct({ productKey: '12018-6' }, { key: '12018-6', code: 'A12018-006', codes: ['A12018-006'] }, excluded),
    true,
  );
});

test('non-excluded export keeps every line of a mixed 11037/11024 pallet and omits excluded-only pallets', () => {
  const excluded = parseExcludedProductPrefixes('11037');
  const mixedPallet = {
    id: '992000209059',
    lines: [
      { productCode: '11037-004', quantity: 12 },
      { productCode: '11024-010', quantity: 24 },
      { productCode: '11020-003', quantity: 6 },
    ],
  };
  const excludedOnlyPallet = {
    id: 'excluded-only',
    lines: [{ productCode: '11037-004', quantity: 8 }],
  };

  const exportPallets = selectWholePalletsForNonExcludedExport(
    [mixedPallet, excludedOnlyPallet],
    (line) => lineMatchesExcludedProduct(line, undefined, excluded),
  );

  assert.deepEqual(exportPallets.map(({ id }) => id), ['992000209059']);
  assert.deepEqual(exportPallets[0].lines, mixedPallet.lines);
  assert.deepEqual(exportPallets[0].lines.map(({ productCode }) => productCode), [
    '11037-004', '11024-010', '11020-003',
  ]);
});

test('collects unique prefixes before the first hyphen across products, pallet lines, and packing lines', () => {
  const prefixes = collectProductFamilyPrefixes(
    [
      { key: 'e12018-01', code: 'E12018-01', codes: ['a12018-2', 'B12018-1', 'NOHYPHEN', 'A/12018-1'] },
      { key: '12018-3', code: '12018-3', codes: [] },
    ],
    [{ lines: [
      { productKey: 'X9-2', productCode: 'x9-4' },
      { productKey: 'NOHYPHEN', productCode: '' },
      { productKey: '-MISSING', productCode: undefined },
    ] }],
    [{ product: 'B12018-3' }, { product: 'PACKINGONLY-7' }],
  );

  assert.deepEqual([...prefixes].sort(), ['12018', 'A12018', 'B12018', 'E12018', 'PACKINGONLY', 'X9'].sort());
  assert.equal(prefixes.length, new Set(prefixes).size);
});

test('collects only prefixes from raw source cells with a hyphen, not normalized keys or bare pallet IDs', () => {
  assert.deepEqual(
    collectProductFamilyPrefixes(
      [
        { key: '12010-9', code: 'B12010-009', codes: [] },
        { key: '992000187319-25', code: '992000187319 (25)', codes: [] },
        { key: '11050-14', code: '11050-014', codes: [] },
      ],
      [{ lines: [
        { productKey: '11050-14', productCode: '11050' },
        { productKey: '992000187319-25', productCode: '992000187319' },
      ] }],
      [{ product: '12010' }],
    ),
    ['11050', 'B12010'],
  );
});

test('returns an empty list for missing input and ignores prefixes with non-alphanumeric characters', () => {
  assert.deepEqual(collectProductFamilyPrefixes(), []);
  assert.deepEqual(collectProductFamilyPrefixes([{ code: 'A/12018-1', key: 'NOHYPHEN' }]), []);
});
