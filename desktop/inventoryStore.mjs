function parseInventoryText(text, label) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} is not valid JSON. The existing inventory was left unchanged.`, { cause: error });
  }

  if (!value || !Array.isArray(value.products) || !Array.isArray(value.pallets)) {
    throw new Error(`${label} has an unsupported format. The existing inventory was left unchanged.`);
  }

  return value;
}

export async function loadLocalInventory({ readSaved, readSeed, writeSeed }) {
  let savedText;
  try {
    savedText = await readSaved();
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw new Error('Could not read the existing local inventory. It was not replaced.', { cause: error });
    }

    const seed = parseInventoryText(await readSeed(), 'The bundled stock seed');
    await writeSeed(seed);
    return seed;
  }

  return parseInventoryText(savedText, 'The local inventory file');
}
