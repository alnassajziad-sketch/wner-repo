import test from 'node:test';
import assert from 'node:assert/strict';
import { loadLocalInventory } from './inventoryStore.mjs';

const savedData = { products: [{ key: 'saved' }], pallets: [] };
const seedData = { products: [{ key: 'seed' }], pallets: [] };

function missingFileError() {
  return Object.assign(new Error('missing'), { code: 'ENOENT' });
}

test('returns an existing valid inventory without reading or writing the seed', async () => {
  let seedReads = 0;
  let writes = 0;
  const result = await loadLocalInventory({
    readSaved: async () => JSON.stringify(savedData),
    readSeed: async () => { seedReads += 1; return JSON.stringify(seedData); },
    writeSeed: async () => { writes += 1; },
  });

  assert.deepEqual(result, savedData);
  assert.equal(seedReads, 0);
  assert.equal(writes, 0);
});

test('initializes from the bundled seed only when the local inventory is missing', async () => {
  let persisted;
  const result = await loadLocalInventory({
    readSaved: async () => { throw missingFileError(); },
    readSeed: async () => JSON.stringify(seedData),
    writeSeed: async (value) => { persisted = value; },
  });

  assert.deepEqual(result, seedData);
  assert.deepEqual(persisted, seedData);
});

test('preserves corrupt local JSON and does not read or write the seed', async () => {
  let seedReads = 0;
  let writes = 0;

  await assert.rejects(
    loadLocalInventory({
      readSaved: async () => '{truncated',
      readSeed: async () => { seedReads += 1; return JSON.stringify(seedData); },
      writeSeed: async () => { writes += 1; },
    }),
    /existing inventory was left unchanged/i,
  );

  assert.equal(seedReads, 0);
  assert.equal(writes, 0);
});

test('preserves local JSON with an unsupported structure', async () => {
  let writes = 0;

  await assert.rejects(
    loadLocalInventory({
      readSaved: async () => JSON.stringify({ products: [], pallets: 'invalid' }),
      readSeed: async () => JSON.stringify(seedData),
      writeSeed: async () => { writes += 1; },
    }),
    /existing inventory was left unchanged/i,
  );

  assert.equal(writes, 0);
});

test('does not replace the inventory when reading it fails for a reason other than missing', async () => {
  let writes = 0;
  const accessError = Object.assign(new Error('permission denied'), { code: 'EACCES' });

  await assert.rejects(
    loadLocalInventory({
      readSaved: async () => { throw accessError; },
      readSeed: async () => JSON.stringify(seedData),
      writeSeed: async () => { writes += 1; },
    }),
    /existing local inventory.*not replaced/i,
  );

  assert.equal(writes, 0);
});

test('does not persist an invalid bundled seed when the local inventory is missing', async () => {
  let writes = 0;

  await assert.rejects(
    loadLocalInventory({
      readSaved: async () => { throw missingFileError(); },
      readSeed: async () => JSON.stringify({ products: [], pallets: null }),
      writeSeed: async () => { writes += 1; },
    }),
    /bundled stock seed has an unsupported format/i,
  );

  assert.equal(writes, 0);
});
