import { ipcMain } from 'electron';
import {
  getMcpStatus,
  applyMcpConfigChange,
  resolveApproval,
  pendingApprovals,
  completeLocationRequest,
  isMcpApprovalSender,
} from './mcp-server';

/**
 * `mcp:*` IPC handlers — the settings UI (enable toggle, read-only switch,
 * token display/regeneration) and the approval dialog's allow/deny answers.
 * Config lives in the main process (mcp-config.ts); the renderer only polls
 * status and pushes decisions, it never holds the authoritative state.
 */
export function registerMcpHandlers(): void {
  ipcMain.handle('mcp:getStatus', () => getMcpStatus());

  ipcMain.handle(
    'mcp:setEnabled',
    (_event, enabled: boolean) => applyMcpConfigChange('enabled', enabled)
  );

  ipcMain.handle(
    'mcp:setReadOnly',
    (_event, readOnly: boolean) => applyMcpConfigChange('readOnly', readOnly)
  );

  ipcMain.handle('mcp:regenerateToken', () => applyMcpConfigChange('token'));

  ipcMain.handle(
    'mcp:resolveApproval',
    (event, reqId: unknown, allowed: unknown) => {
      if (!isMcpApprovalSender(event.sender)) {
        throw new Error('Refused: sender is not a WhaleTag approval surface');
      }
      if (typeof reqId !== 'string' || typeof allowed !== 'boolean') {
        throw new TypeError('Invalid MCP approval answer');
      }
      return {
        ok: true as const,
        // false when the request already timed out or was denied — the dialog
        // then knows it is reconciling a ghost rather than answering anything.
        settled: resolveApproval(reqId, allowed),
      };
    }
  );

  // A window (re)loading mid-approval pulls the current queue on mount so
  // its dialogs survive a dev reload (pending approvals auto-deny after 60s).
  ipcMain.handle('mcp:pendingApprovals', (event) => {
    if (!isMcpApprovalSender(event.sender)) {
      throw new Error('Refused: sender is not a WhaleTag approval surface');
    }
    return pendingApprovals();
  });

  ipcMain.handle(
    'mcp:completeAddLocation',
    (_event, reqId: string, error?: string) => ({
      ok: true as const,
      settled: completeLocationRequest(reqId, error),
    })
  );
}
