import { contextBridge, ipcRenderer } from 'electron';
import type { McpApprovalDesktopPayload } from '../../shared/mcp-types';

/**
 * Deliberately tiny bridge for the main-process-owned MCP approval window.
 * Unlike the application preload, this window cannot access files, settings,
 * Redux persistence, or any other part of `window.whale`.
 */
const approvalApi = {
  onRequest: (cb: (payload: McpApprovalDesktopPayload) => void) => {
    const listener = (_event: unknown, payload: McpApprovalDesktopPayload): void =>
      cb(payload);
    ipcRenderer.on('mcp:approvalWindowRequest', listener);
    return () => ipcRenderer.off('mcp:approvalWindowRequest', listener);
  },
  resolve: (reqId: string, allowed: boolean) =>
    ipcRenderer.invoke('mcp:resolveApproval', reqId, allowed) as Promise<{
      ok: true;
      settled: boolean;
    }>,
};

contextBridge.exposeInMainWorld('mcpApproval', approvalApi);
