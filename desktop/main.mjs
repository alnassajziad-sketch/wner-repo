import { app, BrowserWindow, ipcMain, safeStorage } from 'electron';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const AUTH_FILE = 'local-auth.bin';
const INVENTORY_FILE = 'inventory.json';
let mainWindow;

function inventoryPath() {
  return path.join(app.getPath('userData'), INVENTORY_FILE);
}

async function readLocalInventory() {
  try {
    const parsed = JSON.parse(await fs.readFile(inventoryPath(), 'utf8'));
    if (parsed && Array.isArray(parsed.products) && Array.isArray(parsed.pallets)) return parsed;
  } catch (error) {
    if (error?.code !== 'ENOENT') console.error('Could not read local inventory:', error);
  }
  const seedPath = path.join(app.getAppPath(), 'dist', 'stock.json');
  const seed = JSON.parse(await fs.readFile(seedPath, 'utf8'));
  if (!Array.isArray(seed?.products) || !Array.isArray(seed?.pallets)) {
    throw new Error('The bundled stock seed has an unsupported format.');
  }
  await writeLocalInventory(seed);
  return seed;
}

async function writeLocalInventory(value) {
  if (!value || !Array.isArray(value.products) || !Array.isArray(value.pallets)) {
    throw new Error('Invalid inventory payload.');
  }
  if (value.products.length > 2_000_000 || value.pallets.length > 500_000) {
    throw new Error('Inventory exceeds the supported size.');
  }
  const directory = app.getPath('userData');
  await fs.mkdir(directory, { recursive: true });
  const target = inventoryPath();
  const temporary = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temporary, JSON.stringify({
    products: value.products,
    packingLines: Array.isArray(value.packingLines) ? value.packingLines : [],
    pallets: value.pallets,
    source: String(value.source || 'local'),
  }), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temporary, target);
}

function authPath() {
  return path.join(app.getPath('userData'), AUTH_FILE);
}

async function getPasswordRecord() {
  try {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('OS secure storage is unavailable.');
    const decrypted = safeStorage.decryptString(await fs.readFile(authPath()));
    return JSON.parse(decrypted);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function passwordDigest(password, salt) {
  return scryptSync(password, salt, 64);
}

ipcMain.handle('auth:configured', async () => Boolean(await getPasswordRecord()));
ipcMain.handle('auth:setup', async (_event, password) => {
  if (typeof password !== 'string' || password.length < 8 || password.length > 256) {
    throw new Error('يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.');
  }
  if (!safeStorage.isEncryptionAvailable()) throw new Error('التخزين الآمن لكلمات المرور غير متاح على هذا الجهاز.');
  if (await getPasswordRecord()) throw new Error('تم إعداد كلمة مرور لهذا الجهاز بالفعل.');
  const salt = randomBytes(16).toString('hex');
  const hash = passwordDigest(password, salt).toString('hex');
  const encrypted = safeStorage.encryptString(JSON.stringify({ salt, hash }));
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  await fs.writeFile(authPath(), encrypted, { mode: 0o600, flag: 'wx' });
  return true;
});
ipcMain.handle('auth:verify', async (_event, password) => {
  if (typeof password !== 'string' || password.length > 256) return false;
  const record = await getPasswordRecord();
  if (!record || typeof record.salt !== 'string' || typeof record.hash !== 'string') return false;
  const actual = passwordDigest(password, record.salt);
  const expected = Buffer.from(record.hash, 'hex');
  return expected.length === actual.length && timingSafeEqual(actual, expected);
});
ipcMain.handle('inventory:load', () => readLocalInventory());
ipcMain.handle('inventory:save', async (_event, value) => {
  await writeLocalInventory(value);
  return true;
});
ipcMain.handle('app:version', () => app.getVersion());

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 980,
    minHeight: 680,
    backgroundColor: '#f6f8fb',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (app.isPackaged || !url.startsWith('http://127.0.0.1:5173')) event.preventDefault();
  });
  if (process.env.STOCKFLOW_DEV_URL) {
    mainWindow.loadURL(process.env.STOCKFLOW_DEV_URL);
  } else {
    mainWindow.loadFile(path.join(app.getAppPath(), 'dist', 'index.html'));
  }
}

app.whenReady().then(() => {
  app.setAppUserModelId('com.stockflow.desktop');
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
