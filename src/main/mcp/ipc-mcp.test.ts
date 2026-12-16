import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'module';

import type { McpApprovalRequest } from '../../shared/mcp-types';

type Handler = (
  event: { sender: unknown },
  ...args: unknown[]
) => unknown | Promise<unknown>;

const allowedSender = { id: 'allowed-approval-surface' };
const deniedSender = { id: 'unrelated-renderer' };
const handlers = new Map<string, Handler>();
let resolveCalls: Array<[string, boolean]> = [];
let pendingSnapshot: McpApprovalRequest[] = [];

const serverStub = {
  getMcpStatus: () => ({}),
  applyMcpConfigChange: async () => ({}),
  completeLocationRequest: () => false,
  isMcpApprovalSender: (sender: unknown) => sender === allowedSender,
  resolveApproval: (reqId: string, allowed: boolean) => {
    resolveCalls.push([reqId, allowed]);
    return true;
  },
  pendingApprovals: () => pendingSnapshot,
};

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
  if (request === 'electron') {
    return {
      ipcMain: {
        handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
      },
    };
  }
  if (request === './mcp-server') return serverStub;
  return originalLoad.apply(Module, [request, ...rest]);
};

before(async () => {
  const mod = await import('./ipc-mcp');
  mod.registerMcpHandlers();
});

after(() => {
  (Module as any)._load = originalLoad;
});

beforeEach(() => {
  resolveCalls = [];
  pendingSnapshot = [];
});

function invoke(
  channel: string,
  args: unknown[] = [],
  sender: unknown = allowedSender
): unknown {
  const handler = handlers.get(channel);
  assert.ok(handler, `missing handler ${channel}`);
  return handler({ sender }, ...args);
}

describe('MCP approval IPC authorization', () => {
  it('accepts a typed answer only from an approval surface', async () => {
    const result = await invoke('mcp:resolveApproval', ['req-1', false]);
    assert.deepEqual(result, { ok: true, settled: true });
    assert.deepEqual(resolveCalls, [['req-1', false]]);
  });

  it('refuses an unrelated sender before it can settle or inspect requests', async () => {
    await assert.rejects(
      async () => invoke('mcp:resolveApproval', ['req-1', true], deniedSender),
      /not a WhaleTag approval surface/
    );
    await assert.rejects(
      async () => invoke('mcp:pendingApprovals', [], deniedSender),
      /not a WhaleTag approval surface/
    );
    assert.deepEqual(resolveCalls, []);
  });

  it('rejects a non-string request id and a non-boolean answer', async () => {
    for (const args of [
      [123, true],
      ['req-1', 'true'],
      ['req-1', 1],
      [null, false],
    ]) {
      await assert.rejects(
        async () => invoke('mcp:resolveApproval', args),
        /Invalid MCP approval answer/
      );
    }
    assert.deepEqual(resolveCalls, []);
  });

  it('returns the pending head to an authorized approval surface', async () => {
    const request: McpApprovalRequest = {
      reqId: 'req-1',
      tool: 'whale_delete_files',
      summary: 'Delete one file',
      details: ['D:\\docs\\a.txt'],
      expiresAt: Date.now() + 60_000,
    };
    pendingSnapshot = [request];
    assert.deepEqual(await invoke('mcp:pendingApprovals'), [request]);
  });
});
