import type { WorkspaceData } from './types';

interface StockFlowDesktopBridge {
  readonly isDesktop: true;
  getPasswordConfigured(): Promise<boolean>;
  setupPassword(password: string): Promise<boolean>;
  verifyPassword(password: string): Promise<boolean>;
  loadInventory(): Promise<WorkspaceData>;
  saveInventory(data: WorkspaceData): Promise<boolean>;
  getVersion(): Promise<string>;
}

declare global {
  interface Window {
    stockflowDesktop?: StockFlowDesktopBridge;
  }
}

export {};
