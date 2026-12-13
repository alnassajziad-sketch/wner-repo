const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('stockflowDesktop', Object.freeze({
  isDesktop: true,
  getPasswordConfigured: () => ipcRenderer.invoke('auth:configured'),
  setupPassword: (password) => ipcRenderer.invoke('auth:setup', password),
  verifyPassword: (password) => ipcRenderer.invoke('auth:verify', password),
  loadInventory: () => ipcRenderer.invoke('inventory:load'),
  saveInventory: (data) => ipcRenderer.invoke('inventory:save', data),
  getVersion: () => ipcRenderer.invoke('app:version'),
}));
