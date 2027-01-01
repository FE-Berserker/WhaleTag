import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import Module from 'node:module';
import { EventEmitter } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { setAllowedRoots, setReadOnlyRoots } from '../allowed-roots';
import { createMcpHttpCore, type McpHttpCore } from './mcp-http';
import { setDriveTypeQueryForTests } from '../services/trash-support';
import type { McpAddLocationRequest } from '../../shared/mcp-types';

/**
 * End-to-end protocol test for the MCP HTTP core: boots the real handler on
 * an ephemeral port and drives it with the OFFICIAL client SDK — covering the
 * initialize handshake, session management, tool listing and a read-only
 * tool call, plus the bearer-token gate.
 *
 * mcp-tools (registered here) transitively imports Electron modules
 * (ipcMain/shell/utilityProcess via fs-write/fs-read/index-worker-host) that
 * only destructure at import time; under `ELECTRON_RUN_AS_NODE` the electron
 * require resolves to the binary path, so we stub it BEFORE the dynamic
 * import below. `utilityProcess.fork` is stubbed with an in-process fake
 * worker (see below) that `whale_extract_text` actually exercises; the other
 * stubbed APIs are never invoked by this suite.
 */

const TMP_USER_DATA = path.join(os.tmpdir(), 'whaletag-mcp-test');
const STARTUP_ROOT = path.join(TMP_USER_DATA, 'startup-root');
fs.mkdirSync(STARTUP_ROOT, { recursive: true });
const workerRequests: { op: string; arg: unknown }[] = [];
/**
 * Per-op scripted answers for the fake index worker. A function receives the
 * request arg and may throw to simulate a worker failure (answered as an
 * `ok: false` message); any other value is returned as the result. Unset ops
 * fall through to the defaults below.
 */
const workerReplies = new Map<string, unknown>();
const nativeDeletePrompts: unknown[] = [];
const nativeDeleteParents: unknown[] = [];
const browserWindows: Array<{ isDestroyed: () => boolean }> = [];
let nativeDeleteResponse = 0;
let nativeDeletePromptHook: (() => void | Promise<void>) | null = null;

const electronStub: any = {
  app: {
    getPath: () => TMP_USER_DATA,
    setName: () => undefined,
    isPackaged: true,
  },
  ipcMain: { handle: () => undefined, on: () => undefined },
  dialog: {
    showMessageBox: async (...args: unknown[]) => {
      const options = args.length === 2 ? args[1] : args[0];
      nativeDeletePrompts.push(options);
      nativeDeleteParents.push(args.length === 2 ? args[0] : null);
      await nativeDeletePromptHook?.();
      return { response: nativeDeleteResponse };
    },
  },
  shell: {
    // `whale_delete_files` trashes through Electron's shell API; the harness
    // simulates it with rm so the tool's own bookkeeping is what gets tested.
    trashItem: async (target: string) => {
      await fs.promises.rm(target, { recursive: true, force: true });
    },
  },
  // In-process stand-in for the index utilityProcess, so tools that route
  // through index-worker-host (whale_extract_text → request('fulltext:
  // extract')) work in tests. Implements the exact surface the host uses:
  // postMessage + the 'spawn'/'message'/'exit' EventEmitter contract
  // (index-worker-host.ts). Only the ops MCP tests can reach are handled;
  // anything else resolves undefined.
  utilityProcess: {
    fork: () => {
      const worker = new EventEmitter();
      (worker as any).postMessage = (msg: unknown) => {
        const req = msg as { reqId?: string; op?: string; arg?: unknown };
        if (!req || typeof req.reqId !== 'string') return;
        workerRequests.push({ op: req.op ?? '', arg: req.arg });
        void (async () => {
          let result: unknown = undefined;
          if (workerReplies.has(req.op ?? '')) {
            const reply = workerReplies.get(req.op ?? '');
            result = typeof reply === 'function' ? await reply(req.arg) : reply;
          } else if (req.op === 'fulltext:extract') {
            // Real extraction, run in-process. Importing fulltext.ts here is
            // safe in tests: index-db's "must run in the worker" guard only
            // throws when NODE_ENV === 'production'.
            const { fullPath, ext, size } = req.arg as {
              fullPath: string;
              ext: string;
              size: number;
            };
            const { extractText } = await import('../fulltext');
            result = await extractText(fullPath, ext, size);
          } else if (req.op === 'fulltext:has') {
            result = false;
          } else if (req.op === 'index:status') {
            // Shape of indexStatus() (index-db.ts): an index nobody built yet.
            result = { count: 0, ready: false, exists: false };
          } else if (req.op === 'index:build') {
            result = { count: 0 };
          } else if (req.op === 'index:refreshPaths') {
            const { paths } = req.arg as { paths: string[] };
            result = { count: paths.length };
          } else if (['index:query', 'index:advanced', 'fulltext:search', 'index:tags'].includes(req.op ?? '')) {
            result = [];
          }
          worker.emit('message', { reqId: req.reqId, ok: true, result });
        })().catch((error: unknown) => {
          worker.emit('message', {
            reqId: req.reqId,
            ok: false,
            error: {
              name: error instanceof Error ? error.name : 'Error',
              message: error instanceof Error ? error.message : String(error),
            },
          });
        });
      };
      (worker as any).kill = () => undefined;
      // Boot signals, deferred so the host attaches its listeners first.
      queueMicrotask(() => {
        worker.emit('spawn');
        worker.emit('message', { kind: 'ready' });
      });
      return worker;
    },
  },
  BrowserWindow: { getAllWindows: () => browserWindows },
};

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
  if (request === 'electron') return electronStub;
  return originalLoad.apply(Module, [request, ...rest]);
};

const TOKEN = 'test-token-0123456789abcdef';
let server: http.Server;
let core: McpHttpCore;
let port = 0;
let unwatchRawRoots: (() => void) | null = null;

before(async () => {
  // Simulate the renderer pushing roots before the MCP service initializes.
  // watchRawRoots must seed this existing snapshot, not only future changes.
  setAllowedRoots([STARTUP_ROOT]);
  setReadOnlyRoots([]);
  // Every drive is "fixed": whale_delete_files asks whether the Recycle Bin
  // exists, and the real check would spawn PowerShell from inside a test.
  setDriveTypeQueryForTests(async () => 3);
  const { registerMcpTools, watchRawRoots } = await import('./mcp-tools');
  unwatchRawRoots = watchRawRoots();
  core = createMcpHttpCore({
    token: () => TOKEN,
    registerTools: registerMcpTools,
    serverInfo: { name: 'whaletag-test', version: '0.0.0' },
  });
  server = http.createServer((req, res) => core.handler(req, res));
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      port = (server.address() as { port: number }).port;
      resolve();
    });
  });
});

after(async () => {
  unwatchRawRoots?.();
  setDriveTypeQueryForTests(null);
  await core.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function connectClient(): Promise<{
  client: Client;
  transport: StreamableHTTPClientTransport;
}> {
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${port}/mcp`),
    {
      requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
    }
  );
  const client = new Client({ name: 'test-client', version: '0.0.1' });
  await client.connect(transport);
  return { client, transport };
}

/** The text parts of a tool result, joined (tools answer `ok(...)` JSON). */
function textOf(res: unknown): string {
  const content = (res as { content?: unknown }).content;
  return ((content as { type: string; text?: string }[] | undefined) ?? [])
    .filter((c) => c.type === 'text')
    .map((c) => c.text ?? '')
    .join('');
}

function jsonOf<T>(res: unknown): T {
  return JSON.parse(textOf(res)) as T;
}

/** Everything the fake index worker was asked since `from`. */
function requestsSince(from: number): { op: string; arg: unknown }[] {
  return workerRequests.slice(from);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(
  what: () => boolean,
  message: string,
  timeoutMs = 8000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!what()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${message}`);
    await sleep(25);
  }
}

describe('mcp http core (official client SDK)', () => {
  it('rejects requests without a valid bearer token (401)', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'x', version: '0' },
        },
      }),
    });
    assert.equal(res.status, 401);
  });

  it('rejects requests whose Host is not the loopback listener (403, pre-auth)', async () => {
    // DNS-rebinding shape: a browser page talking same-origin to a rebound
    // domain presents a non-loopback Host header. Must be refused before the
    // token check, even with valid credentials attached.
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: '/mcp',
          method: 'POST',
          headers: {
            Host: 'attacker.example:80',
            Authorization: `Bearer ${TOKEN}`,
            'content-type': 'application/json',
          },
        },
        resolve
      );
      req.on('error', reject);
      req.end();
    });
    let body = '';
    for await (const chunk of res) body += String(chunk);
    assert.equal(res.statusCode, 403);
    assert.equal(body, 'Forbidden');
  });

  it('completes the initialize handshake and lists the WhaleTag tools', async () => {
    const { client, transport } = await connectClient();
    const result = await client.listTools();
    const names = result.tools.map((t) => t.name);
    assert.ok(names.includes('whale_roots'), 'whale_roots missing');
    assert.ok(names.includes('whale_add_location'), 'whale_add_location missing');
    assert.ok(names.includes('whale_search'), 'whale_search missing');
    assert.ok(names.includes('whale_build_index'), 'whale_build_index missing');
    assert.ok(names.includes('whale_apply_tags'), 'whale_apply_tags missing');
    assert.ok(
      names.includes('whale_smart_tag_catalog'),
      'whale_smart_tag_catalog missing'
    );
    assert.ok(names.includes('whale_zip_files'), 'whale_zip_files missing');
    assert.ok(names.includes('whale_rename'), 'whale_rename missing');
    assert.equal(core.sessionCount(), 1);
    // terminateSession() is the client-side DELETE; plain close() only drops
    // the streams — the server session would linger until server shutdown.
    await transport.terminateSession();
    await client.close();
    assert.equal(core.sessionCount(), 0);
  });

  it('forwards pathPrefix to all search indexes and rejects non-root search paths', async () => {
    // The search tools only open an index that exists (docs/21 §5): stand in
    // the two index files a configured location has once it was indexed.
    const indexPath = path.join(STARTUP_ROOT, '.whale', 'index.db');
    fs.mkdirSync(path.dirname(indexPath), { recursive: true });
    fs.writeFileSync(indexPath, '');
    workerReplies.set('fulltext:has', true);
    try {
      const { client } = await connectClient();
      const firstRequest = workerRequests.length;
      const searches = ['whale_search', 'whale_advanced_search', 'whale_fulltext_search'];
      for (const name of searches) {
        const res = await client.callTool({
          name,
          arguments: { rootPath: STARTUP_ROOT, q: 'needle', pathPrefix: 'project/nested' },
        });
        assert.notEqual(res.isError, true, `${name} should accept pathPrefix`);
      }
      const forwarded = workerRequests
        .slice(firstRequest)
        // `fulltext:has` is the existence check in front of every content
        // search; it is root-scoped and carries no pathPrefix.
        .filter((req) => req.op !== 'fulltext:has');
      assert.deepEqual(
        forwarded.map((req) => req.op),
        ['index:query', 'index:advanced', 'fulltext:search']
      );
      for (const req of forwarded) {
        assert.equal((req.arg as { pathPrefix?: string }).pathPrefix, 'project/nested');
      }

      const nestedRoot = path.join(STARTUP_ROOT, 'not-a-location-root');
      fs.mkdirSync(nestedRoot, { recursive: true });
      const rejectedFrom = workerRequests.length;
      for (const name of searches) {
        const res = await client.callTool({
          name,
          arguments: { rootPath: nestedRoot, q: 'needle' },
        });
        assert.equal(res.isError, true);
        assert.match(textOf(res), /configured location root/);
      }
      assert.equal(
        workerRequests.length,
        rejectedFrom,
        'a subdirectory must not open a separate index database'
      );
      await client.close();
    } finally {
      workerReplies.delete('fulltext:has');
      fs.rmSync(indexPath, { force: true });
    }
  });
  it('calls a read-only tool end-to-end (whale_roots)', async () => {
    const { client } = await connectClient();
    const res = await client.callTool({ name: 'whale_roots', arguments: {} });
    // isError is only present on failure results.
    assert.notEqual(res.isError, true);
    const text = ((res.content as any[]) ?? [])
      .filter((c) => c.type === 'text')
      .map((c) => c.text)
      .join('');
    const parsed = JSON.parse(text) as {
      roots: { rootPath: string }[];
      readOnly: boolean;
    };
    // The root was configured before watchRawRoots started. A late MCP
    // subscriber must still see the existing location immediately.
    assert.deepEqual(parsed.roots.map((root) => root.rootPath), [STARTUP_ROOT]);
    assert.equal(typeof parsed.readOnly, 'boolean');
    await client.close();
  });

  it('serves the complete smart-tag catalog in read-only mode', async () => {
    const config = await import('./mcp-config');
    const previousReadOnly = config.loadMcpConfig().readOnly;
    await config.setMcpReadOnly(true);
    const { client } = await connectClient();
    try {
      const res = await client.callTool({
        name: 'whale_smart_tag_catalog',
        arguments: {},
      });
      assert.notEqual(res.isError, true);
      const text = ((res.content as { type: string; text?: string }[]) ?? [])
        .filter((item) => item.type === 'text')
        .map((item) => item.text)
        .join('');
      const catalog = JSON.parse(text) as {
        applyTool: string;
        families: {
          workflow: { taskMode: string; views: string[]; values: { value: string }[] };
          quadrant: { taskMode: string; views: string[]; values: { value: string }[] };
          rating: { values: { value: string }[] };
          smartDate: { values: { uiAlias: string; storedForm: string }[] };
          geo: { coordinateSystem: string; valuePattern: string; note: string };
        };
      };
      assert.equal(catalog.applyTool, 'whale_apply_tags');
      assert.deepEqual(catalog.families.workflow.views, ['task']);
      assert.equal(catalog.families.workflow.taskMode, 'kanban');
      assert.deepEqual(catalog.families.quadrant.views, ['task']);
      assert.equal(catalog.families.quadrant.taskMode, 'matrix');
      assert.ok(
        catalog.families.workflow.values.some(({ value }) => value === 'in-progress')
      );
      assert.ok(
        catalog.families.quadrant.values.some(
          ({ value }) => value === 'urgent-important'
        )
      );
      assert.deepEqual(
        catalog.families.rating.values.map(({ value }) => value),
        ['1star', '2star', '3star', '4star', '5star']
      );
      assert.ok(
        catalog.families.smartDate.values.some(({ uiAlias }) => uiAlias === 'today')
      );
      assert.equal(catalog.families.geo.coordinateSystem, 'WGS-84');
      assert.equal(catalog.families.geo.valuePattern, 'geo:<latitude>,<longitude>');
      assert.match(catalog.families.geo.note, /first valid coordinate/);
    } finally {
      await client.close();
      await config.setMcpReadOnly(previousReadOnly);
    }
  });

  it('refuses a deletion while no approval surface is live (deny path)', async () => {
    // Deletion is the file operation that still needs approval. With writes
    // enabled and no approval surface bound, the gate fail-closes: the tool
    // reports an error result instead of trashing anything.
    const config = await import('./mcp-config');
    const previousReadOnly = config.loadMcpConfig().readOnly;
    await config.setMcpReadOnly(false);
    const target = path.join(STARTUP_ROOT, 'should-survive.txt');
    fs.writeFileSync(target, 'keep', 'utf8');
    try {
      const { client } = await connectClient();
      const res = await client.callTool({
        name: 'whale_delete_files',
        arguments: { paths: [target] },
      });
      assert.equal(res.isError, true);
      assert.match(textOf(res), /the user denied this operation/);
      assert.equal(fs.readFileSync(target, 'utf8'), 'keep');
      await client.close();
    } finally {
      fs.rmSync(target, { force: true });
      await config.setMcpReadOnly(previousReadOnly);
    }
  });
});

describe('mcp http core — hardening', () => {
  it('only answers /mcp, not arbitrary prefixes', async () => {
    for (const p of ['/mcpfoo', '/mcpx', '/']) {
      const res = await fetch(`http://127.0.0.1:${port}${p}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          'content-type': 'application/json',
        },
        body: '{}',
      });
      assert.equal(res.status, 404, `${p} should not be the MCP endpoint`);
    }
  });

  it('rejects an unknown mcp-session-id with 404 (client must re-initialize)', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'content-type': 'application/json',
        'mcp-session-id': 'does-not-exist',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' }),
    });
    assert.equal(res.status, 404);
  });

  it('treats DELETE for an unknown session as idempotent', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'mcp-session-id': 'already-gone',
      },
    });
    assert.equal(res.status, 204);
  });

  it('answers an oversized body with 413 instead of dropping the socket', async () => {
    // 4 MiB + 1 byte of padding — over the core's limit, well under what the
    // process can allocate for one test.
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {},
      pad: 'x'.repeat(4 * 1024 * 1024 + 1),
    });
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: '/mcp',
          method: 'POST',
          headers: {
            Authorization: `Bearer ${TOKEN}`,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
          },
        },
        resolve
      );
      req.on('error', reject);
      req.end(body);
    });
    assert.equal(res.statusCode, 413);
    for await (const _chunk of res) {
      /* drain */
    }
  });

  it('reaps a session that has been idle past the configured TTL', async () => {
    const idleCore = createMcpHttpCore({
      token: () => TOKEN,
      registerTools: () => undefined,
      serverInfo: { name: 'whaletag-idle', version: '0.0.0' },
      sessionIdleMs: 20,
    });
    const idleServer = http.createServer((req, res) => idleCore.handler(req, res));
    const idlePort = await new Promise<number>((resolve) => {
      idleServer.listen(0, '127.0.0.1', () =>
        resolve((idleServer.address() as { port: number }).port)
      );
    });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${idlePort}/mcp`),
      { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }
    );
    const client = new Client({ name: 'idle-client', version: '0.0.1' });
    await client.connect(transport);
    assert.equal(idleCore.sessionCount(), 1);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(idleCore.reapIdleSessions(), 1);
    assert.equal(idleCore.sessionCount(), 0);
    // A second sweep is a no-op, not a double-close.
    assert.equal(idleCore.reapIdleSessions(), 0);
    await client.close().catch(() => undefined);
    await idleCore.close();
    await new Promise<void>((resolve) => idleServer.close(() => resolve()));
  });

  it('does not reap fresh sessions when the idle TTL is disabled', async () => {
    const coreNoIdle = createMcpHttpCore({
      token: () => TOKEN,
      registerTools: () => undefined,
      serverInfo: { name: 'whaletag-noidle', version: '0.0.0' },
      sessionIdleMs: 0,
      sessionSweepMs: 10,
    });
    const srv = http.createServer((req, res) => coreNoIdle.handler(req, res));
    const p = await new Promise<number>((resolve) => {
      srv.listen(0, '127.0.0.1', () =>
        resolve((srv.address() as { port: number }).port)
      );
    });
    const t = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${p}/mcp`),
      { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }
    );
    const c = new Client({ name: 'keep-client', version: '0.0.1' });
    await c.connect(t);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(coreNoIdle.reapIdleSessions(), 0);
    assert.equal(coreNoIdle.sessionCount(), 1);
    await c.close().catch(() => undefined);
    await coreNoIdle.close();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  });
  it('caps live sessions by evicting the least recently used one', async () => {
    const core = createMcpHttpCore({
      token: () => TOKEN,
      registerTools: () => undefined,
      serverInfo: { name: 'whaletag-capped', version: '0.0.0' },
      sessionIdleMs: 0,
      maxSessions: 2,
    });
    const srv = http.createServer((req, res) => core.handler(req, res));
    const port = await new Promise<number>((resolve) => {
      srv.listen(0, '127.0.0.1', () =>
        resolve((srv.address() as { port: number }).port)
      );
    });
    const connect = async (name: string) => {
      const transport = new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${port}/mcp`),
        { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }
      );
      const client = new Client({ name, version: '0.0.1' });
      await client.connect(transport);
      return client;
    };
    const first = await connect('cap-1');
    const second = await connect('cap-2');
    assert.equal(core.sessionCount(), 2);
    // A third handshake must not push the map past the cap; the idlest session
    // is closed instead of refusing service to the newcomer.
    const third = await connect('cap-3');
    assert.equal(core.sessionCount(), 2);
    for (const client of [first, second, third]) {
      await client.close().catch(() => undefined);
    }
    await core.close();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  });
});

/**
 * The guards that stand between an MCP client and real data: read-only mode,
 * the "a location root is a container, not an entry" rule, and the read cap.
 * These run against a real configured root — unlike the deny-path test above,
 * which never registers one (and therefore exercises assertWithinAllowedRoot
 * rather than the specific guard under test).
 */
describe('mcp tool guards (location roots, read-only, read caps)', () => {
  let ROOT = '';
  let FILE = '';
  let DIR = '';
  let config: typeof import('./mcp-config');

  before(async () => {
    ROOT = await fs.promises.realpath(
      await fs.promises.mkdtemp(path.join(os.tmpdir(), 'whale-mcp-guards-'))
    );
    FILE = path.join(ROOT, 'note.txt');
    DIR = path.join(ROOT, 'sub');
    await fs.promises.writeFile(FILE, 'hello', 'utf8');
    await fs.promises.mkdir(DIR);
    setAllowedRoots([ROOT]);
    config = await import('./mcp-config');
  });

  after(async () => {
    setAllowedRoots([]);
    await config.setMcpReadOnly(true);
    await fs.promises.rm(ROOT, { recursive: true, force: true });
  });

  it('refuses whale_apply_tags in read-only mode', async () => {
    await config.setMcpReadOnly(true);
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_apply_tags',
      arguments: { paths: [FILE], add: ['mcp-guard-test'] },
    });
    assert.equal(res.isError, true);
    assert.match(textOf(res), /read-only/);
    await client.close();
  });

  it('refuses whale_add_location in read-only mode', async () => {
    await config.setMcpReadOnly(true);
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_add_location',
      arguments: { path: DIR },
    });
    assert.equal(res.isError, true);
    assert.match(textOf(res), /read-only/);
    await client.close();
  });

  it('refuses whale_build_fulltext in read-only mode', async () => {
    await config.setMcpReadOnly(true);
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_build_fulltext',
      arguments: { rootPath: ROOT },
    });
    assert.equal(res.isError, true);
    assert.match(textOf(res), /read-only/);
    await client.close();
  });

  it('refuses whale_build_index in read-only mode', async () => {
    await config.setMcpReadOnly(true);
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_build_index',
      arguments: { rootPath: ROOT },
    });
    assert.equal(res.isError, true);
    assert.match(textOf(res), /read-only/);
    assert.equal(
      fs.existsSync(path.join(ROOT, '.whale')),
      false,
      'a refused build must not create the index'
    );
    await client.close();
  });

  it('refuses to tag the configured location root itself', async () => {
    await config.setMcpReadOnly(false);
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_apply_tags',
      arguments: { paths: [ROOT], add: ['should-not-land'] },
    });
    assert.equal(res.isError, true);
    assert.match(textOf(res), /configured location root/);
    // Nothing may be written above the boundary (a root's sidecar would land
    // in the root's PARENT directory).
    const parentSidecar = path.join(path.dirname(ROOT), '.whale');
    assert.equal(fs.existsSync(parentSidecar), false);
    await client.close();
  });

  it('tags a normal file inside the root without approval (sidecar-level write)', async () => {
    await config.setMcpReadOnly(false);
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_apply_tags',
      arguments: { paths: [FILE], add: ['mcp-guard-test'] },
    });
    assert.notEqual(res.isError, true);
    const parsed = JSON.parse(textOf(res)) as { updated: number; errors: unknown[] };
    assert.equal(parsed.updated, 1);
    assert.deepEqual(parsed.errors, []);
    await client.close();
  });

  it('refuses to read a directory as text', async () => {
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_read_text',
      arguments: { path: DIR },
    });
    assert.equal(res.isError, true);
    assert.match(textOf(res), /Not a file/);
    await client.close();
  });
});

/**
 * The rest of the tool surface: read tools that never touch the index worker,
 * sidecar-only writes, the APPROVAL-FREE file operations (rename / move / copy /
 * zip / create — they must not touch the approval queue, yet still honour read-only
 * mode and location confinement) and the APPROVAL-ALLOW path for the two
 * tools that stay gated (delete, add location). Before this suite the only
 * approval test was the deny path, so an approval gate that silently allowed
 * everything — or an approval-free tool that quietly skipped its fences —
 * would have passed.
 */
describe('mcp tool surface (file operations and approval allow path)', () => {
  let ROOT = '';
  let config: typeof import('./mcp-config');
  let approval: typeof import('./mcp-approval');
  let locationRequests: typeof import('./mcp-location-requests');
  let addedRoot = '';
  const extraRoots: string[] = [];
  let locationApprovalCount = 0;
  const deliveredLocations: McpAddLocationRequest[] = [];
  const heldLocationRequests: McpAddLocationRequest[] = [];
  let holdLocationDeliveries = false;
  /** Every request as the approval dialog receives it (summary/details). */
  const shownApprovals: Array<{ tool: string; summary: string; details: string[] }> = [];

  function finishLocationDelivery(req: McpAddLocationRequest): void {
    setAllowedRoots([ROOT, req.path]);
    setReadOnlyRoots(req.readOnly ? [req.path] : []);
    queueMicrotask(() => locationRequests.completeLocationRequest(req.reqId));
  }

  /**
   * Stand-in approval surface: records what the dialog would show, then
   * allows it on the next microtask the way the dialog answers. The approve()
   * path then runs for real.
   */
  function bindAutoApprovingSurface(): void {
    approval.bindApprovalTransport({
      broadcast: (req) => {
        if (req.tool === 'whale_add_location') locationApprovalCount += 1;
        shownApprovals.push({ tool: req.tool, summary: req.summary, details: [...req.details] });
        queueMicrotask(() => approval.resolveApproval(req.reqId, true));
      },
      hasWindows: () => true,
    });
  }

  before(async () => {
    ROOT = await fs.promises.realpath(
      await fs.promises.mkdtemp(path.join(os.tmpdir(), 'whale-mcp-tools-'))
    );
    setAllowedRoots([ROOT]);
    config = await import('./mcp-config');
    await config.setMcpReadOnly(false);
    approval = await import('./mcp-approval');
    bindAutoApprovingSurface();
    locationRequests = await import('./mcp-location-requests');
    // Electron-free stand-in for Root.tsx: the real renderer test separately
    // covers dispatch + persistor.flush(). Here emulate the resulting root
    // push, then acknowledge only after that push is visible to watchers.
    locationRequests.bindLocationRequestTransport({
      deliver: (req) => {
        deliveredLocations.push(req);
        if (holdLocationDeliveries) heldLocationRequests.push(req);
        else finishLocationDelivery(req);
      },
      hasWindows: () => true,
    });
  });

  after(async () => {
    approval.bindApprovalTransport({
      broadcast: () => undefined,
      hasWindows: () => false,
    });
    approval.denyAllPending();
    locationRequests.bindLocationRequestTransport({
      deliver: () => undefined,
      hasWindows: () => false,
    });
    locationRequests.rejectAllLocationRequests('test cleanup');
    await config.setMcpReadOnly(true);
    setAllowedRoots([]);
    setReadOnlyRoots([]);
    await fs.promises.rm(ROOT, { recursive: true, force: true });
    if (addedRoot) {
      await fs.promises.rm(addedRoot, { recursive: true, force: true });
    }
    for (const root of extraRoots.splice(0)) {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it('rejects a regular file as a new location before asking for approval', async () => {
    const file = path.join(ROOT, 'not-a-location.txt');
    await fs.promises.writeFile(file, 'x', 'utf8');
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_add_location',
      arguments: { path: file },
    });
    assert.equal(res.isError, true);
    assert.match(textOf(res), /not a directory/);
    assert.equal(locationApprovalCount, 0);
    assert.equal(deliveredLocations.length, 0);
    await client.close();
  });

  it('refuses a UNC path before resolving it — no SMB session, no approval dialog', async (t) => {
    if (process.platform !== 'win32') {
      t.skip('UNC paths are a Windows-only concern');
      return;
    }
    // `realpath` on this path would make Windows open an SMB session to the
    // named host and authenticate as the logged-on user (NetNTLMv2
    // disclosure) long before an approval dialog could say no. The refusal
    // text is the pre-check's own; a resolve attempt would answer ENOENT.
    const approvalsBefore = locationApprovalCount;
    const deliveredBefore = deliveredLocations.length;
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_add_location',
      arguments: { path: '\\\\whale-mcp-refused.invalid\\share\\sub' },
    });
    assert.equal(res.isError, true);
    assert.match(textOf(res), /network \(UNC\) or device path/);
    assert.doesNotMatch(textOf(res), /ENOENT|realpath/);
    assert.equal(locationApprovalCount, approvalsBefore);
    assert.equal(deliveredLocations.length, deliveredBefore);
    await client.close();
  });

  it('adds a real directory, syncs whale_roots and makes retries idempotent', async () => {
    addedRoot = await fs.promises.realpath(
      await fs.promises.mkdtemp(path.join(os.tmpdir(), 'whale-mcp-location-'))
    );
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_add_location',
      arguments: { path: addedRoot, name: '  Reference  ', readOnly: true },
    });
    assert.notEqual(res.isError, true, textOf(res));
    const parsed = jsonOf<{
      added: boolean;
      rootPath: string;
      name: string;
      readOnly: boolean;
      persisted: boolean;
    }>(res);
    assert.deepEqual(parsed, {
      added: true,
      rootPath: addedRoot,
      name: 'Reference',
      readOnly: true,
      persisted: true,
      indexing: {
        triggered: false,
        hint:
          'The location is not indexed yet. Call whale_build_index with its ' +
          'rootPath to build the file/tag index (whale_search, ' +
          'whale_advanced_search and whale_list_tags read it), then ' +
          'whale_build_fulltext if you need content search.',
      },
    });
    assert.equal(locationApprovalCount, 1);
    assert.equal(deliveredLocations.length, 1);
    assert.equal(deliveredLocations[0].path, addedRoot);

    const roots = await client.callTool({ name: 'whale_roots', arguments: {} });
    const rootsPayload = jsonOf<{ roots: { rootPath: string }[] }>(roots);
    assert.ok(rootsPayload.roots.some((root) => root.rootPath === addedRoot));

    const duplicate = await client.callTool({
      name: 'whale_add_location',
      arguments: { path: addedRoot, name: 'Different name', readOnly: false },
    });
    assert.notEqual(duplicate.isError, true);
    const duplicatePayload = jsonOf<{
      added: boolean;
      alreadyConfigured: boolean;
    }>(duplicate);
    assert.equal(duplicatePayload.added, false);
    assert.equal(duplicatePayload.alreadyConfigured, true);
    assert.equal(locationApprovalCount, 1, 'an existing root needs no new approval');
    assert.equal(deliveredLocations.length, 1, 'no duplicate renderer addition');
    await client.close();
  });

  it('serializes concurrent additions of the same canonical directory', async () => {
    const root = await fs.promises.realpath(
      await fs.promises.mkdtemp(path.join(os.tmpdir(), 'whale-mcp-concurrent-'))
    );
    extraRoots.push(root);
    const { client } = await connectClient();
    const approvalsAtStart = locationApprovalCount;
    const deliveriesAtStart = deliveredLocations.length;
    holdLocationDeliveries = true;
    const first = client.callTool({
      name: 'whale_add_location',
      arguments: { path: root, name: 'Concurrent' },
    });
    const second = client.callTool({
      name: 'whale_add_location',
      arguments: { path: root, name: 'Concurrent duplicate' },
    });
    const both = Promise.all([first, second]);

    for (let i = 0; i < 100 && heldLocationRequests.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    // Give the second request a chance to reach the serialized queue while the
    // first is still waiting for its renderer acknowledgement.
    await new Promise((resolve) => setTimeout(resolve, 25));
    const heldBeforeRelease = heldLocationRequests.length;
    const approvalsBeforeRelease = locationApprovalCount;
    const deliveriesBeforeRelease = deliveredLocations.length;

    holdLocationDeliveries = false;
    for (const req of heldLocationRequests.splice(0)) finishLocationDelivery(req);
    const results = await both;
    await client.close();

    assert.equal(heldBeforeRelease, 1, 'only the first request reaches the renderer');
    assert.equal(approvalsBeforeRelease, approvalsAtStart + 1);
    assert.equal(deliveriesBeforeRelease, deliveriesAtStart + 1);
    const payloads = results.map((result) => {
      assert.notEqual(result.isError, true, textOf(result));
      return jsonOf<{ added: boolean; alreadyConfigured?: boolean }>(result);
    });
    assert.equal(payloads.filter((payload) => payload.added).length, 1);
    assert.equal(
      payloads.filter((payload) => payload.alreadyConfigured).length,
      1
    );
    assert.equal(locationApprovalCount, approvalsAtStart + 1);
    assert.equal(deliveredLocations.length, deliveriesAtStart + 1);
  });

  it('sanitizes control and bidi characters in client-supplied names', async () => {
    const root = await fs.promises.realpath(
      await fs.promises.mkdtemp(path.join(os.tmpdir(), 'whale-mcp-safe-name-'))
    );
    extraRoots.push(root);
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_add_location',
      arguments: { path: root, name: '  Bad\u202e\u0000Name  ' },
    });
    await client.close();
    assert.notEqual(res.isError, true, textOf(res));
    const parsed = jsonOf<{ name: string }>(res);
    assert.equal(parsed.name, 'Bad\uFFFD\uFFFDName');
    assert.equal(deliveredLocations.at(-1)?.name, 'Bad\uFFFD\uFFFDName');
  });

  it('lists one directory level', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'list-'));
    await fs.promises.writeFile(path.join(dir, 'a.txt'), 'A', 'utf8');
    await fs.promises.mkdir(path.join(dir, 'inner'));
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_list_directory',
      arguments: { path: dir },
    });
    assert.notEqual(res.isError, true);
    const parsed = jsonOf<{
      count: number;
      entries: { name: string; isDirectory: boolean }[];
    }>(res);
    assert.equal(parsed.count, 2);
    assert.deepEqual(
      parsed.entries.map((e) => [e.name, e.isDirectory]).sort(),
      [
        ['a.txt', false],
        ['inner', true],
      ]
    );
    await client.close();
  });

  it('reads sidecar metadata back after tagging', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'meta-'));
    const file = path.join(dir, 'note.txt');
    await fs.promises.writeFile(file, 'meta', 'utf8');
    const { client } = await connectClient();
    await client.callTool({
      name: 'whale_apply_tags',
      arguments: { paths: [file], add: ['surface-test'] },
    });
    const res = await client.callTool({
      name: 'whale_get_meta',
      arguments: { paths: [file] },
    });
    assert.notEqual(res.isError, true);
    const parsed = jsonOf<{
      metas: Record<string, { tags: string[] }>;
    }>(res);
    const meta = parsed.metas[file];
    assert.ok(meta, 'the tagged file has metadata');
    assert.deepEqual(meta.tags, ['surface-test']);
    await client.close();
  });

  it('applies canonical smart tags and documents custom workflow limits', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'smart-tags-'));
    const file = path.join(dir, 'task.txt');
    await fs.promises.writeFile(file, 'smart tags', 'utf8');
    const { client } = await connectClient();
    const first = await client.callTool({
      name: 'whale_apply_tags',
      arguments: {
        paths: [file],
        add: [
          'not-started',
          '1star',
          'urgent-important',
          'geo:31.230400,121.473700',
        ],
      },
    });
    assert.notEqual(first.isError, true);
    const second = await client.callTool({
      name: 'whale_apply_tags',
      arguments: {
        paths: [file],
        add: [
          'in-progress',
          '5star',
          'noturgent-important',
          '20261124',
          '20261124-20261130',
          'geo:48.856600,2.352200',
        ],
      },
    });
    assert.notEqual(second.isError, true);
    const parsed = jsonOf<{ results: { after: string[] }[] }>(second);
    assert.deepEqual(
      [...parsed.results[0].after].sort(),
      [
        'in-progress',
        '5star',
        'noturgent-important',
        '20261124',
        '20261124-20261130',
        'geo:31.230400,121.473700',
        'geo:48.856600,2.352200',
      ].sort()
    );
    const third = await client.callTool({
      name: 'whale_apply_tags',
      arguments: {
        paths: [file],
        add: [
          '20261125',
          '20261201-20261207',
          'star5',
          'review',
        ],
      },
    });
    assert.notEqual(third.isError, true);
    const thirdParsed = jsonOf<{ results: { after: string[] }[] }>(third);
    assert.deepEqual(
      [...thirdParsed.results[0].after].sort(),
      [
        'in-progress',
        '5star',
        'noturgent-important',
        '20261125',
        '20261201-20261207',
        'geo:31.230400,121.473700',
        'geo:48.856600,2.352200',
        // UI aliases stay literal; MCP does not turn star5 into 5star.
        'star5',
        // Custom workflow stages are not in the main-process built-in set.
        // Clients must remove old stages explicitly, as the catalog explains.
        'review',
      ].sort()
    );
    await client.close();
  });

  it('writes a description and keeps existing tags', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'desc-'));
    const file = path.join(dir, 'note.txt');
    await fs.promises.writeFile(file, 'desc', 'utf8');
    const { client } = await connectClient();
    await client.callTool({
      name: 'whale_apply_tags',
      arguments: { paths: [file], add: ['keep-me'] },
    });
    const res = await client.callTool({
      name: 'whale_write_description',
      arguments: { path: file, description: 'summary from the assistant' },
    });
    assert.notEqual(res.isError, true);
    const meta = await client.callTool({
      name: 'whale_get_meta',
      arguments: { paths: [file] },
    });
    const parsed = jsonOf<{
      metas: Record<string, { description?: string; tags: string[] }>;
    }>(meta);
    const entry = parsed.metas[file];
    assert.ok(entry, 'the described file has metadata');
    assert.equal(entry.description, 'summary from the assistant');
    assert.deepEqual(entry.tags, ['keep-me']);
    await client.close();
  });

  it('extracts text from a supported document', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'extract-'));
    const file = path.join(dir, 'readme.md');
    await fs.promises.writeFile(file, '# Title\n\nBody text.', 'utf8');
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_extract_text',
      arguments: { path: file },
    });
    assert.notEqual(res.isError, true);
    const parsed = jsonOf<{ text: string }>(res);
    assert.match(parsed.text, /Body text/);
    await fs.promises.rm(dir, { recursive: true, force: true });
    await client.close();
  });

  // ---- approval-free file operations ---------------------------------------
  // Only whale_delete_files still goes through approve(). Everything below
  // must run WITHOUT touching the approval queue, while still honouring
  // read-only mode and allowed-roots confinement — the two fences that remain.

  it('creates a folder without approval', async () => {
    const target = path.join(ROOT, 'created-folder');
    const approvalsBefore = shownApprovals.length;
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_create_folder',
      arguments: { path: target },
    });
    assert.notEqual(res.isError, true);
    assert.equal(fs.statSync(target).isDirectory(), true);
    assert.equal(shownApprovals.length, approvalsBefore, 'creating a folder never asks');
    await client.close();
  });

  it('shows the approval dialog text without control or bidi-override characters', async () => {
    const { client } = await connectClient();
    shownApprovals.length = 0;
    // What the dialog shows is what the user approves. A client-supplied path
    // must not be able to reorder or truncate that text. The dialog text is
    // built from the argument alone, so the path needs no file on disk (NTFS
    // would refuse the control character anyway).
    const target = path.join(ROOT, 'in\u0001voice\u202Egpj.exe');
    await client.callTool({
      name: 'whale_delete_files',
      arguments: { paths: [target] },
    });
    assert.equal(shownApprovals.length, 1, 'deletion always asks');
    assert.equal(shownApprovals[0].tool, 'whale_delete_files');
    const shown = [shownApprovals[0].summary, ...shownApprovals[0].details].join(' | ');
    // eslint-disable-next-line no-control-regex -- the pattern is the point: no control character may survive
    assert.ok(!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(shown), shown);
    assert.ok(shown.includes('in\uFFFDvoice\uFFFDgpj.exe'), 'unsafe characters become visible placeholders');
    await client.close();
  });

  it('creates a text file without approval and refuses to overwrite it', async () => {
    const target = path.join(ROOT, 'report.md');
    const content = '# Report\n\n中文内容。';
    const approvalsBefore = shownApprovals.length;
    const { client } = await connectClient();
    const created = await client.callTool({
      name: 'whale_create_text_file',
      arguments: { path: target, content },
    });
    assert.notEqual(created.isError, true);
    assert.equal(await fs.promises.readFile(target, 'utf8'), content);
    assert.equal(
      jsonOf<{ bytes: number }>(created).bytes,
      Buffer.byteLength(content, 'utf8')
    );
    const again = await client.callTool({
      name: 'whale_create_text_file',
      arguments: { path: target, content: 'clobber' },
    });
    assert.equal(again.isError, true);
    assert.equal(await fs.promises.readFile(target, 'utf8'), content);
    assert.equal(shownApprovals.length, approvalsBefore, 'creating a text file never asks');
    await client.close();
  });

  it('copies files without approval', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'copy-src-'));
    const source = path.join(dir, 'data.txt');
    await fs.promises.writeFile(source, 'COPY ME', 'utf8');
    const dest = await fs.promises.mkdtemp(path.join(ROOT, 'copy-dst-'));
    const approvalsBefore = shownApprovals.length;
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_copy_files',
      arguments: { paths: [source], destDir: dest },
    });
    assert.notEqual(res.isError, true);
    assert.equal(jsonOf<{ copied: number }>(res).copied, 1);
    assert.equal(
      await fs.promises.readFile(path.join(dest, 'data.txt'), 'utf8'),
      'COPY ME'
    );
    assert.equal(fs.existsSync(source), true, 'copy keeps the source');
    assert.equal(shownApprovals.length, approvalsBefore, 'copying never asks');
    await fs.promises.rm(dir, { recursive: true, force: true });
    await client.close();
  });

  it('reports a metadata failure separately from a successful move', async (t) => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'move-tags-'));
    const source = path.join(dir, 'note.txt');
    const dest = path.join(dir, 'target');
    const target = path.join(dest, 'note.txt');
    await fs.promises.writeFile(source, 'note');
    await fs.promises.mkdir(path.join(dest, '.whale'), { recursive: true });
    await fs.promises.writeFile(path.join(dest, '.whale', 'wsd.json'), '{');
    const { client } = await connectClient();
    t.after(async () => { await client.close(); });
    const tagged = await client.callTool({
      name: 'whale_apply_tags', arguments: { paths: [source], add: ['review'] },
    });
    assert.notEqual(tagged.isError, true, textOf(tagged));
    const result = await client.callTool({
      name: 'whale_move_files', arguments: { paths: [source], destDir: dest },
    });
    assert.notEqual(result.isError, true, textOf(result));
    const parsed = jsonOf<{ moved: number; errors: unknown[]; metadataFailures: string[] }>(result);
    assert.equal(parsed.moved, 1);
    assert.deepEqual(parsed.errors, []);
    assert.deepEqual(parsed.metadataFailures, [target]);
    assert.equal(await fs.promises.readFile(target, 'utf8'), 'note');
  });

  it('moves folders without approval', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'move-folder-src-'));
    const source = path.join(dir, 'project');
    await fs.promises.mkdir(source);
    await fs.promises.writeFile(path.join(source, 'data.txt'), 'MOVE FOLDER', 'utf8');
    const dest = await fs.promises.mkdtemp(path.join(ROOT, 'move-folder-dst-'));
    const approvalsBefore = shownApprovals.length;
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_move_files',
      arguments: { paths: [source], destDir: dest },
    });
    assert.notEqual(res.isError, true, textOf(res));
    assert.equal(jsonOf<{ moved: number }>(res).moved, 1);
    assert.equal(fs.existsSync(source), false);
    assert.equal(
      await fs.promises.readFile(path.join(dest, 'project', 'data.txt'), 'utf8'),
      'MOVE FOLDER'
    );
    assert.equal(shownApprovals.length, approvalsBefore, 'moving a folder never asks');
    await client.close();
  });

  it('moves files, mixed batches and directory links without approval', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'move-mixed-src-'));
    const folder = path.join(dir, 'project');
    await fs.promises.mkdir(folder);
    const source = path.join(dir, 'data.txt');
    await fs.promises.writeFile(source, 'MIXED BATCH', 'utf8');
    const realFolder = path.join(dir, 'actual-folder');
    const link = path.join(dir, 'project-link');
    await fs.promises.mkdir(realFolder);
    await fs.promises.symlink(realFolder, link, process.platform === 'win32' ? 'junction' : 'dir');
    const dest = await fs.promises.mkdtemp(path.join(ROOT, 'move-mixed-dst-'));
    const approvalsBefore = shownApprovals.length;
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_move_files',
      arguments: { paths: [folder, source, link], destDir: dest },
    });
    assert.notEqual(res.isError, true, textOf(res));
    assert.equal(jsonOf<{ moved: number }>(res).moved, 3);
    assert.equal(shownApprovals.length, approvalsBefore, 'no batch shape asks for approval');
    assert.equal(fs.existsSync(path.join(dest, 'project')), true);
    assert.equal(await fs.promises.readFile(path.join(dest, 'data.txt'), 'utf8'), 'MIXED BATCH');
    // The link moves as the link itself; it is never resolved into its target.
    assert.equal(fs.lstatSync(path.join(dest, 'project-link')).isSymbolicLink(), true);
    assert.equal(fs.existsSync(link), false);
    await client.close();
  });

  it('reports a missing move source per entry without approval', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'move-missing-src-'));
    const source = path.join(dir, 'missing');
    const dest = await fs.promises.mkdtemp(path.join(ROOT, 'move-missing-dst-'));
    const approvalsBefore = shownApprovals.length;
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_move_files',
      arguments: { paths: [source], destDir: dest },
    });
    // Every entry failed, so the batch is an error result (batchResult).
    assert.equal(res.isError, true);
    const parsed = jsonOf<{ moved: number; errors: { path: string }[] }>(res);
    assert.equal(parsed.moved, 0);
    assert.deepEqual(
      parsed.errors.map((e) => e.path),
      [source]
    );
    assert.equal(shownApprovals.length, approvalsBefore, 'a failing move never asks');
    assert.equal(fs.existsSync(path.join(dest, 'missing')), false);
    await client.close();
  });

  it('still refuses every approval-free file operation in read-only mode', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'readonly-src-'));
    const source = path.join(dir, 'data.txt');
    await fs.promises.writeFile(source, 'KEEP', 'utf8');
    const dest = await fs.promises.mkdtemp(path.join(ROOT, 'readonly-dst-'));
    const approvalsBefore = shownApprovals.length;
    const { client } = await connectClient();
    await config.setMcpReadOnly(true);
    try {
      const calls = [
        { name: 'whale_move_files', arguments: { paths: [source], destDir: dest } },
        { name: 'whale_copy_files', arguments: { paths: [source], destDir: dest } },
        { name: 'whale_create_folder', arguments: { path: path.join(dest, 'folder') } },
        {
          name: 'whale_create_text_file',
          arguments: { path: path.join(dest, 'note.md'), content: 'x' },
        },
        {
          name: 'whale_zip_files',
          arguments: { paths: [source], zipPath: path.join(dest, 'bundle.zip') },
        },
        {
          name: 'whale_rename',
          arguments: { items: [{ path: source, newName: 'renamed.txt' }] },
        },
      ];
      for (const call of calls) {
        const res = await client.callTool(call);
        assert.equal(res.isError, true, `${call.name} is refused in read-only mode`);
        assert.match(textOf(res), /read-only mode/);
      }
      assert.equal(await fs.promises.readFile(source, 'utf8'), 'KEEP', 'the source is untouched');
      assert.deepEqual(fs.readdirSync(dest), [], 'nothing was written');
      assert.equal(shownApprovals.length, approvalsBefore);
    } finally {
      await config.setMcpReadOnly(false);
      await client.close();
    }
  });

  it('still confines approval-free file operations to configured locations', async () => {
    // Approval used to be a second line of defence for these tools; the
    // allowed-roots fence is now the only one, so a destination outside every
    // location must fail before anything is written.
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'confine-src-'));
    const source = path.join(dir, 'data.txt');
    await fs.promises.writeFile(source, 'KEEP', 'utf8');
    const outside = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'whale-mcp-outside-'));
    const { client } = await connectClient();
    try {
      const calls = [
        { name: 'whale_move_files', arguments: { paths: [source], destDir: outside } },
        { name: 'whale_copy_files', arguments: { paths: [source], destDir: outside } },
        { name: 'whale_create_folder', arguments: { path: path.join(outside, 'folder') } },
        {
          name: 'whale_create_text_file',
          arguments: { path: path.join(outside, 'note.md'), content: 'x' },
        },
        {
          name: 'whale_zip_files',
          arguments: { paths: [source], zipPath: path.join(outside, 'bundle.zip') },
        },
        {
          name: 'whale_rename',
          arguments: { items: [{ path: path.join(outside, 'note.md'), newName: 'renamed.md' }] },
        },
      ];
      for (const call of calls) {
        const res = await client.callTool(call);
        assert.equal(res.isError, true, `${call.name} refuses a path outside configured locations`);
        assert.match(textOf(res), /outside any configured location/);
      }
      assert.equal(await fs.promises.readFile(source, 'utf8'), 'KEEP', 'the source is untouched');
      assert.deepEqual(fs.readdirSync(outside), [], 'nothing was written outside');
    } finally {
      await client.close();
      await fs.promises.rm(outside, { recursive: true, force: true });
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
  });

  it('deletes files only after approval (trash)', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'delete-'));
    const target = path.join(dir, 'trash-me.txt');
    await fs.promises.writeFile(target, 'bye', 'utf8');
    const approvalsBefore = shownApprovals.length;
    const nativeBefore = nativeDeletePrompts.length;
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_delete_files',
      arguments: { paths: [target] },
    });
    assert.notEqual(res.isError, true);
    assert.equal(jsonOf<{ deleted: number }>(res).deleted, 1);
    assert.equal(fs.existsSync(target), false);
    assert.equal(shownApprovals.length, approvalsBefore + 1, 'deletion always asks');
    assert.equal(shownApprovals.at(-1)?.tool, 'whale_delete_files');
    assert.deepEqual(shownApprovals.at(-1)?.details, [target]);
    assert.equal(nativeDeletePrompts.length, nativeBefore, 'trash deletion never asks to delete permanently');
    await client.close();
  });

  it(
    'refuses a trash delete on a volume without a Recycle Bin (nothing deleted)',
    { skip: process.platform !== 'win32' },
    async () => {
      // shell.trashItem would delete for real on such a volume while
      // reporting success; the tool description promises trash only.
      const dir = await fs.promises.mkdtemp(path.join(ROOT, 'delete-stick-'));
      const target = path.join(dir, 'on-stick.txt');
      await fs.promises.writeFile(target, 'stay', 'utf8');
      setDriveTypeQueryForTests(async () => 2); // removable
      const nativeBefore = nativeDeletePrompts.length;
      const { client } = await connectClient();
      try {
        const res = await client.callTool({
          name: 'whale_delete_files',
          arguments: { paths: [target] },
        });
        assert.equal(res.isError, true);
        assert.match(textOf(res), /TRASH_UNAVAILABLE/);
        assert.equal(await fs.promises.readFile(target, 'utf8'), 'stay');
        assert.equal(nativeDeletePrompts.length, nativeBefore, 'no implicit permanent-delete fallback');
      } finally {
        setDriveTypeQueryForTests(async () => 3);
        await client.close();
      }
    }
  );

  it(
    'permanently deletes on a network volume only after explicit mode and native confirmation',
    { skip: process.platform !== 'win32' },
    async () => {
      const dir = await fs.promises.mkdtemp(path.join(ROOT, 'delete-network-'));
      const target = path.join(dir, 'old.iso');
      await fs.promises.writeFile(target, 'remove', 'utf8');
      setDriveTypeQueryForTests(async () => 4); // mapped network drive
      const approvalsBefore = shownApprovals.length;
      const nativeBefore = nativeDeletePrompts.length;
      const { client } = await connectClient();
      try {
        const refused = await client.callTool({
          name: 'whale_delete_files',
          arguments: { paths: [target] },
        });
        assert.equal(refused.isError, true);
        assert.match(textOf(refused), /TRASH_UNAVAILABLE/);
        assert.equal(await fs.promises.readFile(target, 'utf8'), 'remove');
        assert.equal(nativeDeletePrompts.length, nativeBefore, 'the default never hard-deletes');
        const res = await client.callTool({
          name: 'whale_delete_files',
          arguments: { paths: [target], permanent: true },
        });
        assert.notEqual(res.isError, true, textOf(res));
        const result = jsonOf<{ deleted: number; permanent: boolean; errors: unknown[] }>(res);
        assert.equal(result.deleted, 1);
        assert.equal(result.permanent, true);
        assert.deepEqual(result.errors, []);
        assert.equal(fs.existsSync(target), false);
        assert.equal(shownApprovals.length, approvalsBefore + 2);
        assert.match(shownApprovals.at(-1)?.summary ?? '', /Permanently delete .*cannot be undone/);
        assert.equal(nativeDeletePrompts.length, nativeBefore + 1);
        assert.equal(nativeDeleteParents.at(-1), null, 'no app window means a parentless native prompt');
        const prompt = nativeDeletePrompts.at(-1) as { message: string; detail: string };
        assert.match(prompt.message, /permanently.*cannot be undone/i);
        assert.match(prompt.detail, /NOT go to the Recycle Bin/);
      } finally {
        setDriveTypeQueryForTests(async () => 3);
        await client.close();
      }
    }
  );

  it('keeps the file when native permanent-delete confirmation is cancelled', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'delete-permanent-denied-'));
    const target = path.join(dir, 'keep.iso');
    await fs.promises.writeFile(target, 'stay', 'utf8');
    const nativeBefore = nativeDeletePrompts.length;
    nativeDeleteResponse = 1;
    const { client } = await connectClient();
    try {
      const res = await client.callTool({
        name: 'whale_delete_files',
        arguments: { paths: [target], permanent: true },
      });
      assert.equal(res.isError, true);
      assert.match(textOf(res), /DELETE_CANCELLED/);
      assert.equal(await fs.promises.readFile(target, 'utf8'), 'stay');
      assert.equal(nativeDeletePrompts.length, nativeBefore + 1);
    } finally {
      nativeDeleteResponse = 0;
      await client.close();
    }
  });

  it('re-checks read-only mode after the native permanent-delete prompt', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'delete-permanent-readonly-'));
    const target = path.join(dir, 'keep.iso');
    await fs.promises.writeFile(target, 'stay', 'utf8');
    const nativeBefore = nativeDeletePrompts.length;
    nativeDeletePromptHook = async () => {
      await config.setMcpReadOnly(true);
    };
    const { client } = await connectClient();
    try {
      const res = await client.callTool({
        name: 'whale_delete_files',
        arguments: { paths: [target], permanent: true },
      });
      assert.equal(res.isError, true);
      assert.match(textOf(res), /read-only mode/);
      assert.equal(await fs.promises.readFile(target, 'utf8'), 'stay');
      assert.equal(nativeDeletePrompts.length, nativeBefore + 1);
    } finally {
      nativeDeletePromptHook = null;
      await config.setMcpReadOnly(false);
      await client.close();
    }
  });

  it('stops the remaining permanent deletes when read-only changes mid-batch', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'delete-permanent-midbatch-'));
    const first = path.join(dir, 'first.iso');
    const second = path.join(dir, 'second.iso');
    await fs.promises.writeFile(first, 'first', 'utf8');
    await fs.promises.writeFile(second, 'second', 'utf8');
    const writeModule = await import('../services/fs-write');
    const originalDelete = writeModule.deletePath;
    let calls = 0;
    writeModule.deletePath = async (...args) => {
      await originalDelete(...args);
      calls += 1;
      if (calls === 1) await config.setMcpReadOnly(true);
    };
    const { client } = await connectClient();
    try {
      const res = await client.callTool({
        name: 'whale_delete_files',
        arguments: { paths: [first, second], permanent: true },
      });
      const result = jsonOf<{ deleted: number; errors: { path: string; error: string }[] }>(res);
      assert.equal(result.deleted, 1);
      assert.equal(fs.existsSync(first), false);
      assert.equal(await fs.promises.readFile(second, 'utf8'), 'second');
      assert.equal(result.errors.length, 1);
      assert.match(result.errors[0].error, /read-only mode/);
    } finally {
      writeModule.deletePath = originalDelete;
      await config.setMcpReadOnly(false);
      await client.close();
    }
  });

  it('sanitizes native permanent-delete names and skips destroyed parent windows', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'delete-permanent-display-'));
    const target = path.join(dir, 'misleading\u202Ename.iso');
    await fs.promises.writeFile(target, 'bye', 'utf8');
    const destroyed = { isDestroyed: () => true };
    const live = { isDestroyed: () => false };
    browserWindows.push(destroyed, live);
    const nativeBefore = nativeDeletePrompts.length;
    const { client } = await connectClient();
    try {
      const res = await client.callTool({
        name: 'whale_delete_files',
        arguments: { paths: [target], permanent: true },
      });
      assert.notEqual(res.isError, true, textOf(res));
      assert.equal(nativeDeleteParents.at(-1), live);
      const prompt = nativeDeletePrompts.at(-1) as { message: string; detail: string };
      assert.ok(!prompt.message.includes('\u202E'));
      assert.ok(!prompt.detail.includes('\u202E'));
      assert.match(prompt.message, /\uFFFD/);
      assert.equal(nativeDeletePrompts.length, nativeBefore + 1);
    } finally {
      browserWindows.length = 0;
      await client.close();
    }
  });

  it('keeps the file when the user denies a deletion', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'delete-denied-'));
    const target = path.join(dir, 'keep-me.txt');
    await fs.promises.writeFile(target, 'stay', 'utf8');
    const nativeBefore = nativeDeletePrompts.length;
    approval.bindApprovalTransport({
      broadcast: (req) => {
        queueMicrotask(() => approval.resolveApproval(req.reqId, false));
      },
      hasWindows: () => true,
    });
    const { client } = await connectClient();
    try {
      const res = await client.callTool({
        name: 'whale_delete_files',
        arguments: { paths: [target] },
      });
      assert.equal(res.isError, true);
      assert.match(textOf(res), /the user denied this operation/);
      assert.equal(
        await fs.promises.readFile(target, 'utf8'),
        'stay',
        'a denied delete keeps the file'
      );
      const permanent = await client.callTool({
        name: 'whale_delete_files',
        arguments: { paths: [target], permanent: true },
      });
      assert.equal(permanent.isError, true);
      assert.match(textOf(permanent), /the user denied this operation/);
      assert.equal(nativeDeletePrompts.length, nativeBefore, 'MCP denial skips the native prompt');
      assert.equal(await fs.promises.readFile(target, 'utf8'), 'stay');
    } finally {
      bindAutoApprovingSurface();
      await client.close();
    }
  });

  it('zips files without approval', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'zip-'));
    await fs.promises.writeFile(path.join(dir, 'one.txt'), 'ONE', 'utf8');
    const archive = path.join(ROOT, 'bundle.zip');
    const approvalsBefore = shownApprovals.length;
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_zip_files',
      arguments: { paths: [dir], zipPath: archive },
    });
    assert.notEqual(res.isError, true);
    assert.equal(fs.existsSync(archive), true);
    assert.ok(fs.statSync(archive).size > 0, 'the archive has content');
    assert.equal(shownApprovals.length, approvalsBefore, 'zipping never asks');
    await client.close();
  });

  it('renames files and folders without approval, and the sidecar follows', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'rename-'));
    const file = path.join(dir, 'note.txt');
    await fs.promises.writeFile(file, 'RENAME ME', 'utf8');
    const folder = path.join(dir, 'drafts');
    await fs.promises.mkdir(folder);
    const renamedFile = path.join(dir, 'final.txt');
    const renamedFolder = path.join(dir, 'published');
    const approvalsBefore = shownApprovals.length;
    const { client } = await connectClient();
    const tagged = await client.callTool({
      name: 'whale_apply_tags',
      arguments: { paths: [file], add: ['rename-test'] },
    });
    assert.notEqual(tagged.isError, true, textOf(tagged));
    const res = await client.callTool({
      name: 'whale_rename',
      arguments: {
        items: [
          { path: file, newName: 'final.txt' },
          { path: folder, newName: 'published' },
        ],
      },
    });
    assert.notEqual(res.isError, true, textOf(res));
    const parsed = jsonOf<{
      renamed: number;
      results: { from: string; to: string }[];
      errors: unknown[];
    }>(res);
    assert.equal(parsed.renamed, 2);
    assert.deepEqual(parsed.errors, []);
    assert.deepEqual(
      parsed.results.map((r) => r.to).sort(),
      [renamedFile, renamedFolder].sort()
    );
    assert.equal(fs.existsSync(file), false, 'the old file name is gone');
    assert.equal(await fs.promises.readFile(renamedFile, 'utf8'), 'RENAME ME');
    assert.equal(fs.statSync(renamedFolder).isDirectory(), true, 'folders rename too');
    assert.equal(shownApprovals.length, approvalsBefore, 'renaming never asks');
    const meta = await client.callTool({
      name: 'whale_get_meta',
      arguments: { paths: [renamedFile, file] },
    });
    assert.notEqual(meta.isError, true, textOf(meta));
    const metas = jsonOf<{ metas: Record<string, { tags: string[] }> }>(meta).metas;
    assert.deepEqual(metas[renamedFile]?.tags, ['rename-test'], 'the tags moved with the file');
    assert.equal(metas[file], undefined, 'nothing is left behind at the old path');
    await client.close();
  });

  it('never overwrites on a name clash and reports a missing source per item', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'rename-clash-'));
    const a = path.join(dir, 'a.txt');
    const b = path.join(dir, 'b.txt');
    await fs.promises.writeFile(a, 'A', 'utf8');
    await fs.promises.writeFile(b, 'B', 'utf8');
    const missing = path.join(dir, 'missing.txt');
    const { client } = await connectClient();
    const res = await client.callTool({
      name: 'whale_rename',
      arguments: {
        items: [
          { path: a, newName: 'b.txt' },
          { path: missing, newName: 'c.txt' },
        ],
      },
    });
    // Every item failed, so the whole result is an error (docs/21 §4.6).
    assert.equal(res.isError, true, 'an all-failed batch is an error result');
    const parsed = jsonOf<{
      renamed: number;
      results: unknown[];
      errors: { path: string; error: string }[];
    }>(res);
    assert.equal(parsed.renamed, 0);
    assert.deepEqual(parsed.results, []);
    assert.deepEqual(
      parsed.errors.map((e) => e.path),
      [a, missing]
    );
    assert.match(parsed.errors[0].error, /already exists/);
    assert.match(parsed.errors[1].error, /No such file or folder/);
    assert.equal(await fs.promises.readFile(a, 'utf8'), 'A', 'the source keeps its name');
    assert.equal(await fs.promises.readFile(b, 'utf8'), 'B', 'the existing entry is not replaced');
    await client.close();
  });

  it('refuses names that would turn a rename into a move, before touching anything', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'rename-bad-name-'));
    const file = path.join(dir, 'note.txt');
    await fs.promises.mkdir(path.join(dir, 'other'));
    await fs.promises.writeFile(file, 'KEEP', 'utf8');
    const { client } = await connectClient();
    const badNames = [
      '.',
      '..',
      `..${path.sep}escape.txt`,
      'sub/child.txt',
      'sub\\child.txt',
      ' note.txt',
      'note.txt ',
      'note\u0000.txt',
    ];
    for (const newName of badNames) {
      const res = await client.callTool({
        name: 'whale_rename',
        arguments: { items: [{ path: file, newName }] },
      });
      assert.equal(res.isError, true, `newName ${JSON.stringify(newName)} is refused`);
      assert.match(textOf(res), /whale_rename failed: Invalid newName/);
    }
    assert.equal(await fs.promises.readFile(file, 'utf8'), 'KEEP', 'nothing was renamed');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['note.txt', 'other'], 'the directory is unchanged');
    await client.close();
  });

  it('refuses the location root itself and the .whale metadata name', async () => {
    const dir = await fs.promises.mkdtemp(path.join(ROOT, 'rename-guards-'));
    const file = path.join(dir, 'note.txt');
    await fs.promises.writeFile(file, 'KEEP', 'utf8');
    const { client } = await connectClient();
    const rootRes = await client.callTool({
      name: 'whale_rename',
      arguments: { items: [{ path: ROOT, newName: 'relocated' }] },
    });
    assert.equal(rootRes.isError, true, 'a location root is a container, not an entry');
    assert.match(textOf(rootRes), /configured location root/);
    const metaRes = await client.callTool({
      name: 'whale_rename',
      arguments: { items: [{ path: file, newName: '.whale' }] },
    });
    assert.equal(metaRes.isError, true, "WhaleTag's metadata folder name is refused");
    assert.match(
      jsonOf<{ errors: { error: string }[] }>(metaRes).errors[0].error,
      /metadata folder \(\.whale\)/
    );
    assert.equal(await fs.promises.readFile(file, 'utf8'), 'KEEP', 'the file is untouched');
    assert.deepEqual(fs.readdirSync(dir), ['note.txt']);
    await client.close();
  });
});

/**
 * Index consistency (docs/21 §5): an MCP client brings a location's search
 * index up to date itself, and the read tools never answer from an index that
 * is missing or still being rebuilt. Before this the only way to get a
 * file/tag index was the WhaleTag search bar, so clients kept asking the user
 * to click "Build index" by hand.
 */
describe('mcp tool index consistency (docs/21 §5)', () => {
  let ROOT = '';
  let config: typeof import('./mcp-config');
  let approval: typeof import('./mcp-approval');
  /**
   * The watcher-driven tests here exercise the real fs.watch rebuild chain.
   * Shrink its debounce/backoff through the dir-watcher test seams so they do
   * not wait out the production 500 ms + 1.5 s windows on every write.
   */
  const WATCHER_FLUSH_MS = 50;
  const WATCHER_REINDEX_MS = 100;
  const WATCHER_RETRY_BASE_MS = 100;
  /** Tools the approval dialog was asked about during a test. */
  const shownApprovals: string[] = [];

  const indexPath = (): string => path.join(ROOT, '.whale', 'index.db');

  /** Stand in for "this location was indexed before" (the fake worker never opens it). */
  function ensureIndexFile(): void {
    fs.mkdirSync(path.dirname(indexPath()), { recursive: true });
    fs.writeFileSync(indexPath(), '');
  }

  function removeIndexFile(): void {
    fs.rmSync(path.join(ROOT, '.whale'), { recursive: true, force: true });
  }

  before(async () => {
    ROOT = await fs.promises.realpath(
      await fs.promises.mkdtemp(path.join(os.tmpdir(), 'whale-mcp-index-'))
    );
    setAllowedRoots([ROOT]);
    setReadOnlyRoots([]);
    config = await import('./mcp-config');
    await config.setMcpReadOnly(false);
    approval = await import('./mcp-approval');
    const watcher = await import('../dir-watcher');
    watcher._setDebounceForTest(WATCHER_FLUSH_MS);
    watcher._setReindexDebounceForTest(WATCHER_REINDEX_MS);
    watcher._setRetryBaseDelayForTest(WATCHER_RETRY_BASE_MS);
    approval.bindApprovalTransport({
      broadcast: (req) => {
        shownApprovals.push(req.tool);
        queueMicrotask(() => approval.resolveApproval(req.reqId, true));
      },
      hasWindows: () => true,
    });
  });

  after(async () => {
    const watcher = await import('../dir-watcher');
    watcher.closeAllWatchers();
    watcher._setDebounceForTest(500);
    watcher._setReindexDebounceForTest(1_500);
    watcher._setRetryBaseDelayForTest(1_500);
    approval.bindApprovalTransport({
      broadcast: () => undefined,
      hasWindows: () => false,
    });
    approval.denyAllPending();
    await config.setMcpReadOnly(true);
    setAllowedRoots([]);
    setReadOnlyRoots([]);
    workerReplies.clear();
    await fs.promises.rm(ROOT, { recursive: true, force: true });
  });

  afterEach(() => {
    workerReplies.clear();
    shownApprovals.length = 0;
    setReadOnlyRoots([]);
  });

  it('refuses to search a location that has no index, and names the tool that builds it', async () => {
    removeIndexFile();
    const { client } = await connectClient();
    const before = workerRequests.length;
    for (const name of ['whale_search', 'whale_advanced_search']) {
      const res = await client.callTool({ name, arguments: { rootPath: ROOT, q: 'needle' } });
      assert.equal(res.isError, true, `${name} must not answer from a missing index`);
      assert.match(textOf(res), /no file\/tag index yet/);
      assert.match(textOf(res), /whale_build_index/);
    }
    assert.deepEqual(
      requestsSince(before),
      [],
      'no query reaches the worker, and no empty index.db is created on the way'
    );
    assert.equal(fs.existsSync(indexPath()), false);

    const fulltext = await client.callTool({
      name: 'whale_fulltext_search',
      arguments: { rootPath: ROOT, q: 'needle' },
    });
    assert.equal(fulltext.isError, true);
    assert.match(textOf(fulltext), /whale_build_fulltext/);

    const tags = await client.callTool({ name: 'whale_list_tags', arguments: { rootPath: ROOT } });
    assert.notEqual(tags.isError, true, 'the tag library is readable without an index');
    const tagPayload = jsonOf<{ tags: unknown[]; indexReady: boolean; note: string }>(tags);
    assert.deepEqual(tagPayload.tags, []);
    assert.equal(tagPayload.indexReady, false);
    assert.match(tagPayload.note, /whale_build_index/);
    assert.deepEqual(
      requestsSince(before).map((req) => req.op),
      ['fulltext:has'],
      'index:tags is not asked of a location without an index'
    );

    const roots = await client.callTool({ name: 'whale_roots', arguments: {} });
    const payload = jsonOf<{
      roots: Array<{
        rootPath: string;
        exists: boolean;
        hint?: string;
        indexSync: string;
        locationReadOnly: boolean;
      }>;
    }>(roots);
    const root = payload.roots.find((entry) => entry.rootPath === ROOT);
    assert.ok(root, 'the location is listed');
    assert.equal(root.exists, false);
    assert.equal(root.indexSync, 'unwatched');
    assert.equal(root.locationReadOnly, false);
    assert.match(root.hint ?? '', /whale_build_index/);
    await client.close();
  });

  it('builds the file/tag index on request, without an approval dialog', async () => {
    removeIndexFile();
    workerReplies.set('index:build', (arg: unknown) => {
      assert.deepEqual(arg, { rootPath: ROOT });
      ensureIndexFile();
      return { count: 3 };
    });
    const { client } = await connectClient();
    const before = workerRequests.length;
    const res = await client.callTool({ name: 'whale_build_index', arguments: { rootPath: ROOT } });
    assert.notEqual(res.isError, true, textOf(res));
    assert.deepEqual(jsonOf(res), { rootPath: ROOT, mode: 'full', indexed: 3, ready: true });
    assert.deepEqual(
      requestsSince(before).map((req) => req.op),
      ['index:build']
    );
    assert.deepEqual(shownApprovals, [], 'the app-owned index is not a user-file write');
    assert.equal(fs.existsSync(indexPath()), true);

    // From here on the same search answers instead of refusing.
    const search = await client.callTool({ name: 'whale_search', arguments: { rootPath: ROOT, q: 'needle' } });
    assert.notEqual(search.isError, true, textOf(search));
    assert.deepEqual(jsonOf(search), { count: 0, results: [] });
    await client.close();
  });

  it('re-checks only the given paths once an index exists, spelled as on disk', async () => {
    ensureIndexFile();
    fs.mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'docs', 'Note.TXT'), 'note');
    const refreshes: { rootPath: string; paths: string[] }[] = [];
    workerReplies.set('index:refreshPaths', (arg: unknown) => {
      const { rootPath, paths } = arg as { rootPath: string; paths: string[] };
      refreshes.push({ rootPath, paths });
      return { count: paths.length };
    });
    const { client } = await connectClient();
    const targeted = await client.callTool({
      name: 'whale_build_index',
      arguments: { rootPath: ROOT, paths: ['docs/Note.TXT', path.join(ROOT, 'docs')] },
    });
    assert.notEqual(targeted.isError, true, textOf(targeted));
    assert.deepEqual(jsonOf(targeted), { rootPath: ROOT, mode: 'targeted', paths: 2, indexed: 2 });
    assert.deepEqual(refreshes, [{ rootPath: ROOT, paths: ['docs/Note.TXT', 'docs'] }]);
    const before = workerRequests.length;

    // The location itself and anything outside it are not "inside rootPath".
    for (const bad of ['.', '..', ROOT, path.resolve(ROOT, '..', 'outside.txt')]) {
      const refused = await client.callTool({
        name: 'whale_build_index',
        arguments: { rootPath: ROOT, paths: [bad] },
      });
      assert.equal(refused.isError, true, `${bad} must be refused`);
      assert.match(textOf(refused), /inside rootPath/);
    }
    // An empty list is not "re-check nothing" (which would come back as a
    // "targeted" no-op) and must not fall through to a full walk either.
    const empty = await client.callTool({
      name: 'whale_build_index',
      arguments: { rootPath: ROOT, paths: [] },
    });
    assert.equal(empty.isError, true);
    assert.match(textOf(empty), /at least one/);
    assert.equal(refreshes.length, 1, 'a refused call sends no refresh');
    assert.deepEqual(requestsSince(before), [], 'a refused call reaches no worker op at all');

    // With no index yet, paths cannot be re-checked: the first call is a full build.
    removeIndexFile();
    const first = await client.callTool({
      name: 'whale_build_index',
      arguments: { rootPath: ROOT, paths: ['docs'] },
    });
    assert.notEqual(first.isError, true, textOf(first));
    assert.equal(jsonOf<{ mode: string }>(first).mode, 'full');
    assert.equal(refreshes.length, 1);
    await client.close();
  });

  it('refuses whale_build_index for a read-only location and says so in whale_roots', async () => {
    removeIndexFile();
    setReadOnlyRoots([ROOT]);
    const { client } = await connectClient();
    const before = workerRequests.length;
    const res = await client.callTool({ name: 'whale_build_index', arguments: { rootPath: ROOT } });
    assert.equal(res.isError, true);
    assert.match(textOf(res), /read-only/);
    assert.deepEqual(requestsSince(before), [], 'a refused build reaches no worker');
    assert.equal(fs.existsSync(indexPath()), false);

    const roots = await client.callTool({ name: 'whale_roots', arguments: {} });
    const payload = jsonOf<{
      roots: Array<{ rootPath: string; locationReadOnly: boolean; hint?: string }>;
    }>(roots);
    const root = payload.roots.find((entry) => entry.rootPath === ROOT);
    assert.ok(root);
    assert.equal(root.locationReadOnly, true);
    assert.match(root.hint ?? '', /read-only/);

    // The server-wide read-only mode gets the same upfront explanation, so
    // the client does not have to try (and fail) first.
    setReadOnlyRoots([]);
    await config.setMcpReadOnly(true);
    try {
      const readOnlyRoots = await client.callTool({ name: 'whale_roots', arguments: {} });
      const readOnlyPayload = jsonOf<{ readOnly: boolean; roots: Array<{ rootPath: string; hint?: string }> }>(
        readOnlyRoots
      );
      assert.equal(readOnlyPayload.readOnly, true);
      const readOnlyRoot = readOnlyPayload.roots.find((entry) => entry.rootPath === ROOT);
      assert.match(readOnlyRoot?.hint ?? '', /read-only mode/);
      assert.match(readOnlyRoot?.hint ?? '', /whale_build_index is refused/);
    } finally {
      await config.setMcpReadOnly(false);
    }
    await client.close();
  });

  it('refreshes the index after a write tool, so the next search sees the change', async () => {
    ensureIndexFile();
    const report = path.join(ROOT, 'report.md');
    fs.writeFileSync(report, '# report');
    const refreshes: { rootPath: string; paths: string[] }[] = [];
    workerReplies.set('index:refreshPaths', async (arg: unknown) => {
      const { rootPath, paths } = arg as { rootPath: string; paths: string[] };
      refreshes.push({ rootPath, paths });
      await sleep(30);
      return { count: paths.length };
    });
    const { client } = await connectClient();

    const tagged = await client.callTool({
      name: 'whale_apply_tags',
      arguments: { paths: [report], add: ['quarterly'] },
    });
    assert.notEqual(tagged.isError, true, textOf(tagged));
    const payload = jsonOf<{ updated: number; indexSync: unknown }>(tagged);
    assert.equal(payload.updated, 1);
    assert.deepEqual(payload.indexSync, [{ rootPath: ROOT, status: 'refreshed', paths: 1 }]);
    assert.deepEqual(refreshes, [{ rootPath: ROOT, paths: ['report.md'] }]);

    const folder = await client.callTool({
      name: 'whale_create_folder',
      arguments: { path: path.join(ROOT, 'notes') },
    });
    assert.notEqual(folder.isError, true, textOf(folder));
    assert.deepEqual(
      jsonOf<{ indexSync: { paths: number }[] }>(folder).indexSync.map((sync) => sync.paths),
      [1]
    );
    assert.equal(refreshes[1].paths[0], 'notes');

    // Without an index a write tool does not create one — the rule the
    // dir-watcher follows too.
    removeIndexFile();
    const refreshCount = refreshes.length;
    const plain = await client.callTool({
      name: 'whale_apply_tags',
      arguments: { paths: [report], add: ['draft'] },
    });
    assert.notEqual(plain.isError, true, textOf(plain));
    assert.equal(
      'indexSync' in jsonOf<Record<string, unknown>>(plain),
      false,
      'nothing was refreshed'
    );
    assert.equal(refreshes.length, refreshCount);
    assert.equal(fs.existsSync(indexPath()), false, 'a write tool must not create an index');

    // A refresh that fails is reported on the (successful) write, not hidden.
    ensureIndexFile();
    const warnings: unknown[][] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    try {
      workerReplies.set('index:refreshPaths', () => {
        throw new Error('worker exploded');
      });
      const degraded = await client.callTool({
        name: 'whale_apply_tags',
        arguments: { paths: [report], add: ['final'] },
      });
      console.warn = originalWarn;
      assert.notEqual(degraded.isError, true, 'the tagging itself succeeded');
      const sync = jsonOf<{ indexSync: Array<{ status: string; error?: string }> }>(degraded)
        .indexSync;
      assert.equal(sync.length, 1);
      assert.equal(sync[0].status, 'error');
      assert.match(sync[0].error ?? '', /worker exploded/);
      assert.equal(warnings.length, 1, 'the failure is logged');
    } finally {
      console.warn = originalWarn;
    }
    await client.close();
  });

  it('answers a search from the rebuilt index while the watcher is rebuilding', async () => {
    ensureIndexFile();
    const watcher = await import('../dir-watcher');
    const gate = { open: false };
    const rebuildOps: string[] = [];
    const gated = async (op: string): Promise<{ count: number }> => {
      rebuildOps.push(op);
      // Hold the rebuild open until the test lets it finish.
      while (!gate.open) await sleep(10);
      return { count: 1 };
    };
    workerReplies.set('index:status', { count: 1, ready: true, exists: true });
    workerReplies.set('index:refreshPaths', () => gated('index:refreshPaths'));
    workerReplies.set('index:build', () => gated('index:build'));
    watcher.syncWatchedRoots([ROOT]);
    try {
      const { client } = await connectClient();
      const warm = await client.callTool({ name: 'whale_search', arguments: { rootPath: ROOT, q: 'warm' } });
      assert.notEqual(warm.isError, true, textOf(warm));

      // Another program changes the location: the watcher schedules a rebuild…
      const before = workerRequests.length;
      fs.writeFileSync(path.join(ROOT, 'external.txt'), 'changed on disk');
      await waitFor(() => rebuildOps.length === 1, 'the watcher to start its rebuild');

      // …and a search issued right now must not answer from the old index.
      let answered = false;
      const search = client
        .callTool({ name: 'whale_search', arguments: { rootPath: ROOT, q: 'external' } })
        .then((res) => {
          answered = true;
          return res;
        });
      await sleep(300);
      assert.equal(answered, false, 'the search sits out the rebuild');

      gate.open = true;
      const res = await search;
      assert.notEqual(res.isError, true, textOf(res));
      assert.equal(
        'indexSyncPending' in jsonOf<Record<string, unknown>>(res),
        false,
        'the rebuild landed in time'
      );
      const ops = requestsSince(before).map((req) => req.op);
      const rebuildAt = ops.findIndex(
        (op) => op === 'index:refreshPaths' || op === 'index:build'
      );
      const queryAt = ops.indexOf('index:query');
      assert.ok(rebuildAt !== -1, `the rebuild was requested: ${ops.join(', ')}`);
      assert.ok(queryAt !== -1, `the query was sent: ${ops.join(', ')}`);
      assert.ok(rebuildAt < queryAt, `rebuild before query, got: ${ops.join(', ')}`);
      await client.close();
    } finally {
      gate.open = true;
      watcher.syncWatchedRoots([]);
    }
  });

  it('flags a failing automatic rebuild instead of waiting for it', async () => {
    ensureIndexFile();
    const watcher = await import('../dir-watcher');
    const warn = console.warn;
    console.warn = () => undefined; // the watcher logs every failed attempt
    try {
      // Every rebuild the watcher asks for fails, as with a crashed index
      // worker, and the back-off retry is a minute away.
      workerReplies.set('index:status', { count: 1, ready: true, exists: true });
      const fail = (): never => {
        throw new Error('index worker unavailable');
      };
      workerReplies.set('index:refreshPaths', fail);
      workerReplies.set('index:build', fail);
      watcher._setRetryBaseDelayForTest(60_000);
      watcher.syncWatchedRoots([ROOT]);
      const { client } = await connectClient();
      try {
        fs.writeFileSync(path.join(ROOT, 'broken.txt'), 'x');
        await waitFor(() => watcher.indexSyncState(ROOT) === 'pending', 'the change to be picked up');
        await waitFor(() => watcher.indexSyncState(ROOT) === 'error', 'the failed rebuild to be reported');

        // Waiting cannot help: the search answers at once and says why.
        const started = Date.now();
        const res = await client.callTool({ name: 'whale_search', arguments: { rootPath: ROOT, q: 'broken' } });
        assert.ok(Date.now() - started < 2500, 'a failing rebuild is not worth waiting for');
        assert.notEqual(res.isError, true, textOf(res));
        const payload = jsonOf<Record<string, unknown>>(res);
        assert.equal(payload.indexSyncPending, true);
        assert.match(String(payload.note), /failed/);
        assert.match(String(payload.note), /whale_build_index/);

        const roots = await client.callTool({ name: 'whale_roots', arguments: {} });
        const listed = jsonOf<{ roots: Array<{ rootPath: string; indexSync: string; hint?: string }> }>(
          roots
        );
        const entry = listed.roots.find((item) => item.rootPath === ROOT);
        assert.equal(entry?.indexSync, 'error');
        assert.match(entry?.hint ?? '', /failing/);

        // Rebuilt by hand and it worked: the tool's success withdraws the
        // verdict, so the client is not sent round the same loop again.
        workerReplies.set('index:build', { count: 3 });
        const rebuilt = await client.callTool({ name: 'whale_build_index', arguments: { rootPath: ROOT } });
        assert.notEqual(rebuilt.isError, true, textOf(rebuilt));
        await waitFor(() => watcher.indexSyncState(ROOT) === 'idle', 'the manual rebuild to clear the failed state');
        const after = await client.callTool({ name: 'whale_roots', arguments: {} });
        const clean = jsonOf<{ roots: Array<{ rootPath: string; indexSync: string; hint?: string }> }>(after);
        const cleanEntry = clean.roots.find((item) => item.rootPath === ROOT);
        assert.equal(cleanEntry?.indexSync, 'idle');
        assert.doesNotMatch(cleanEntry?.hint ?? '', /failing/);
        const search = await client.callTool({ name: 'whale_search', arguments: { rootPath: ROOT, q: 'broken' } });
        assert.notEqual(search.isError, true, textOf(search));
        assert.equal(jsonOf<{ indexSyncPending?: boolean }>(search).indexSyncPending, undefined);
      } finally {
        await client.close();
      }
    } finally {
      watcher.syncWatchedRoots([]);
      watcher._setRetryBaseDelayForTest(WATCHER_RETRY_BASE_MS);
      console.warn = warn;
    }
  });

  it('refuses a targeted refresh that would leave the location through a linked folder', async (t) => {
    ensureIndexFile();
    const outside = await fs.promises.realpath(
      await fs.promises.mkdtemp(path.join(os.tmpdir(), 'whale-mcp-outside-'))
    );
    const link = path.join(ROOT, 'link');
    try {
      await fs.promises.writeFile(path.join(outside, 'secret.txt'), 'outside');
      // A junction needs no symlink privilege on Windows.
      try {
        await fs.promises.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
      } catch (error) {
        t.skip(`directory links cannot be created here: ${(error as Error).message}`);
        return;
      }

      const { client } = await connectClient();
      try {
        const before = workerRequests.length;
        // Relative, absolute, and a folder that does not even exist behind
        // the link: the worker would list the whole outside tree for each.
        for (const entry of ['link/secret.txt', path.join(ROOT, 'link', 'sub')]) {
          const res = await client.callTool({
            name: 'whale_build_index',
            arguments: { rootPath: ROOT, paths: [entry] },
          });
          assert.equal(res.isError, true, `${entry} must be refused`);
          assert.match(textOf(res), /symbolic link or junction/);
        }
        assert.deepEqual(requestsSince(before), [], 'no refresh reaches the worker');
      } finally {
        await client.close();
      }
    } finally {
      // The link goes first, so removing the location cannot be led into the
      // other tree.
      await fs.promises.rm(link, { force: true }).catch(() => undefined);
      await fs.promises.rm(outside, { recursive: true, force: true });
    }
  });

  it('refuses spellings of the root itself instead of rebuilding everything as "targeted"', async () => {
    ensureIndexFile();
    const { client } = await connectClient();
    try {
      const before = workerRequests.length;
      // Case and trailing-separator variants resolve to the root; the worker
      // would read the resulting empty relative path as "walk everything".
      const variants = [ROOT + path.sep];
      if (process.platform === 'win32') variants.push(ROOT.toLowerCase());
      for (const entry of variants) {
        const res = await client.callTool({
          name: 'whale_build_index',
          arguments: { rootPath: ROOT, paths: [entry] },
        });
        assert.equal(res.isError, true, `${entry} must be refused`);
        assert.match(textOf(res), /inside rootPath/);
      }
      assert.deepEqual(requestsSince(before), [], 'no request reaches the worker');
    } finally {
      await client.close();
    }
  });

  it('hands the worker the configured spelling of the root', async () => {
    ensureIndexFile();
    const before = workerRequests.length;
    workerReplies.set('fulltext:build', { count: 0 });
    const { client } = await connectClient();
    // rootPath may arrive in another spelling (trailing separator; on Windows
    // another case). The index worker keys its per-root build chain on the
    // string it is handed, so it must always get the configured one — two
    // spellings would run two builds on the same index.db at once.
    const spellings = [ROOT + path.sep];
    if (process.platform === 'win32') spellings.push(ROOT.toLowerCase());
    try {
      for (const spelling of spellings) {
        const res = await client.callTool({
          name: 'whale_build_index',
          arguments: { rootPath: spelling, paths: ['docs'] },
        });
        assert.notEqual(res.isError, true, textOf(res));
        assert.equal(jsonOf<{ rootPath: string; mode: string }>(res).rootPath, ROOT);
      }
      const fulltext = await client.callTool({
        name: 'whale_build_fulltext',
        arguments: { rootPath: spellings[spellings.length - 1] },
      });
      assert.notEqual(fulltext.isError, true, textOf(fulltext));
    } finally {
      await client.close();
    }
    const sent = (op: string): string[] =>
      requestsSince(before)
        .filter((req) => req.op === op)
        .map((req) => (req.arg as { rootPath: string }).rootPath);
    assert.deepEqual(sent('index:build'), [], 'an index exists and paths were given: nothing is walked in full');
    assert.deepEqual(sent('index:refreshPaths'), spellings.map(() => ROOT));
    assert.deepEqual(sent('fulltext:build'), [ROOT]);
  });

  it('keeps a failing full-text rebuild out of the file/tag search path', async () => {
    ensureIndexFile();
    const watcher = await import('../dir-watcher');
    const warn = console.warn;
    console.warn = () => undefined; // the watcher logs every failed attempt
    try {
      // The file/tag index is fine; only the full-text pass keeps failing,
      // and its back-off retry is a minute away.
      workerReplies.set('index:status', { count: 1, ready: true, exists: true });
      workerReplies.set('fulltext:has', true);
      workerReplies.set('fulltext:build', (): never => {
        throw new Error('fulltext worker unavailable');
      });
      watcher._setRetryBaseDelayForTest(60_000);
      watcher.syncWatchedRoots([ROOT]);
      watcher.setFulltextRoots([ROOT]);
      fs.writeFileSync(path.join(ROOT, 'note-fulltext.txt'), 'note');
      await waitFor(
        () =>
          watcher.indexSyncState(ROOT) === 'idle' && watcher.indexSyncState(ROOT, 'fulltext') === 'error',
        'the full-text rebuild to fail'
      );

      const { client } = await connectClient();
      try {
        // The file/tag search neither waits for that pass nor warns about it.
        const started = Date.now();
        const search = await client.callTool({ name: 'whale_search', arguments: { rootPath: ROOT, q: 'note' } });
        assert.ok(Date.now() - started < 2500, 'a full-text pass must not hold up the file/tag search');
        assert.notEqual(search.isError, true, textOf(search));
        assert.equal(jsonOf<{ indexSyncPending?: boolean }>(search).indexSyncPending, undefined);

        // The full-text search gets the verdict and names its own build tool.
        const fulltext = await client.callTool({
          name: 'whale_fulltext_search',
          arguments: { rootPath: ROOT, q: 'note' },
        });
        assert.notEqual(fulltext.isError, true, textOf(fulltext));
        assert.match(textOf(fulltext), /whale_build_fulltext/);

        // Status reports the two indexes separately.
        const roots = await client.callTool({ name: 'whale_roots', arguments: {} });
        const listed = jsonOf<{
          roots: Array<{ rootPath: string; indexSync: string; fulltextSync: string; hint?: string }>;
        }>(roots);
        const entry = listed.roots.find((item) => item.rootPath === ROOT);
        assert.equal(entry?.indexSync, 'idle');
        assert.equal(entry?.fulltextSync, 'error');
        assert.match(entry?.hint ?? '', /whale_build_fulltext/);
        assert.doesNotMatch(entry?.hint ?? '', /whale_build_index/);
      } finally {
        await client.close();
      }
    } finally {
      watcher.syncWatchedRoots([]);
      watcher.setFulltextRoots([]);
      watcher._setRetryBaseDelayForTest(WATCHER_RETRY_BASE_MS);
      console.warn = warn;
    }
  });

  it('refuses to build into a `.whale` that is a link, and says so in whale_roots', async (t) => {
    removeIndexFile();
    const outside = await fs.promises.realpath(
      await fs.promises.mkdtemp(path.join(os.tmpdir(), 'whale-mcp-outside-'))
    );
    const link = path.join(ROOT, '.whale');
    try {
      // A junction needs no symlink privilege on Windows.
      try {
        await fs.promises.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
      } catch (error) {
        t.skip(`directory links cannot be created here: ${(error as Error).message}`);
        return;
      }

      const { client } = await connectClient();
      try {
        const before = workerRequests.length;
        const build = await client.callTool({ name: 'whale_build_index', arguments: { rootPath: ROOT } });
        assert.equal(build.isError, true, textOf(build));
        assert.match(textOf(build), /symbolic link or junction/);
        assert.deepEqual(requestsSince(before), [], 'the build stops before any walk');
        assert.deepEqual(await fs.promises.readdir(outside), [], 'no index lands behind the link');

        // What the index worker reports for such a location — indexStatus
        // refuses the redirected store — is relayed as "unusable", not as
        // "never built": a build would bounce into the same refusal.
        workerReplies.set('index:status', {
          count: 0,
          ready: false,
          exists: false,
          error: `${link} is a symbolic link or junction: WhaleTag would write its metadata outside ${ROOT}.`,
        });
        const roots = await client.callTool({ name: 'whale_roots', arguments: {} });
        const listed = jsonOf<{
          roots: Array<{ rootPath: string; exists: boolean; error?: string; hint?: string }>;
        }>(roots);
        const entry = listed.roots.find((item) => item.rootPath === ROOT);
        assert.equal(entry?.exists, false);
        assert.match(entry?.error ?? '', /symbolic link or junction/);
        assert.match(entry?.hint ?? '', /unusable/);
        assert.doesNotMatch(entry?.hint ?? '', /call whale_build_index/);
      } finally {
        await client.close();
      }
    } finally {
      // The link goes first, so removing the location cannot be led into the
      // other tree.
      await fs.promises.rm(link, { force: true }).catch(() => undefined);
      await fs.promises.rm(outside, { recursive: true, force: true });
    }
  });
});
