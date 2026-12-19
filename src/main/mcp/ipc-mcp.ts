import { typedHandle } from '../ipc/typed';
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
  typedHandle('mcp:getStatus', () => getMcpStatus());

  typedHandle(
    'mcp:setEnabled',
    (_event, enabled: boolean) => applyMcpConfigChange('enabled', enabled)
  );

  typedHandle(
    'mcp:setReadOnly',
    (_event, readOnly: boolean) => applyMcpConfigChange('readOnly', readOnly)
  );

  typedHandle('mcp:regenerateToken', () => applyMcpConfigChange('token'));

  typedHandle(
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
  typedHandle('mcp:pendingApprovals', (event) => {
    if (!isMcpApprovalSender(event.sender)) {
      throw new Error('Refused: sender is not a WhaleTag approval surface');
    }
    return pendingApprovals();
  });

  typedHandle(
    'mcp:completeAddLocation',
    (_event, reqId: string, error?: string) => ({
      ok: true as const,
      settled: completeLocationRequest(reqId, error),
    })
  );
}
