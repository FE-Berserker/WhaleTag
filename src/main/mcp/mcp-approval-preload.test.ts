import Module from 'node:module';
import { createRequire } from 'node:module';
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { McpApprovalDesktopPayload } from '../../shared/mcp-types';

const require_ = createRequire(__filename);
type Listener = (...args: any[]) => void;
let exposedName = '';
let exposedApi: Record<string, (...args: any[]) => any> = {};
let invokes: Array<{ channel: string; args: unknown[] }> = [];
let listeners: Array<{ channel: string; listener: Listener }> = [];
let removals: Array<{ channel: string; listener: Listener }> = [];
let exposures = 0;

const electronStub: any = {
  contextBridge: {
    exposeInMainWorld: (name: string, api: Record<string, never>) => {
      exposures += 1;
      exposedName = name;
      exposedApi = api;
    },
  },
  ipcRenderer: {
    invoke: async (channel: string, ...args: unknown[]) => {
      invokes.push({ channel, args });
      return { channel, args };
    },
    on: (channel: string, listener: Listener) => {
      listeners.push({ channel, listener });
    },
    off: (channel: string, listener: Listener) => {
      removals.push({ channel, listener });
    },
  },
};
const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
  if (request === 'electron') return electronStub;
  return originalLoad.apply(Module, [request, ...rest]);
};

beforeEach(() => {
  exposedName = '';
  exposedApi = {};
  invokes = [];
  listeners = [];
  removals = [];
  exposures = 0;
  delete require_.cache[require_.resolve('./mcp-approval-preload')];
  require_('./mcp-approval-preload');
});

describe('MCP desktop approval preload', () => {
  it('exposes only the two approval methods on a dedicated bridge', () => {
    assert.equal(exposures, 1);
    assert.equal(exposedName, 'mcpApproval');
    assert.deepEqual(Object.keys(exposedApi).sort(), ['onRequest', 'resolve']);
  });

  it('answers through the existing fail-closed approval IPC', async () => {
    await exposedApi.resolve('req-7', true);
    assert.deepEqual(invokes, [
      { channel: 'mcp:resolveApproval', args: ['req-7', true] },
    ]);
  });

  it('forwards payloads without the Electron event and unsubscribes exactly', () => {
    const received: McpApprovalDesktopPayload[] = [];
    const unsubscribe = exposedApi.onRequest((payload: McpApprovalDesktopPayload) =>
      received.push(payload)
    );
    assert.equal(listeners.length, 1);
    assert.equal(listeners[0].channel, 'mcp:approvalWindowRequest');
    const payload: McpApprovalDesktopPayload = {
      request: {
        reqId: 'req-8',
        tool: 'whale_delete_files',
        summary: 'Delete one file',
        details: ['C:\\safe\\file.txt'],
        expiresAt: 123456,
      },
      labels: {
        title: 'title',
        heading: 'heading',
        intro: 'intro',
        notificationHint: 'click for details',
        toolLabel: 'tool',
        allow: 'allow',
        deny: 'deny',
        expiresIn: '{seconds}',
        expired: 'expired',
        failed: 'failed',
      },
    };
    listeners[0].listener({ sender: 'not exposed' }, payload);
    assert.deepEqual(received, [payload]);

    unsubscribe();
    assert.deepEqual(removals, [listeners[0]]);
  });
});
