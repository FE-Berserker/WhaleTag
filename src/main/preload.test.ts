/**
 * Preload bridge contract tests (docs/01 §13, docs/13 §1).
 *
 * `preload.ts` is the only surface the sandboxed renderer gets, so a typo in
 * a channel name or a dropped subscription helper is invisible until the
 * feature silently no-ops at runtime. These tests pin down:
 *   - the single `whale` bridge object and a representative subset of methods;
 *   - invoke/send channel names and argument order (a renamed channel fails
 *     as "no handler registered" only when the user clicks);
 *   - push-channel helpers forward the payload (not the Electron event) and
 *     unsubscribe the exact listener they registered.
 *
 * Mocking strategy mirrors `ipc.test.ts`: Electron 42's bundled `node:test`
 * predates `t.mock.module`, so we populate `require.cache` with an `electron`
 * stub before the dynamic `require('./preload')`. The stub records every
 * IPC touch; the module is dropped from the cache between tests so each test
 * sees a fresh `contextBridge.exposeInMainWorld` call.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { McpApprovalSettlement } from '../shared/mcp-types';
import { emptyQuery } from '../shared/search-query';

const require_ = createRequire(__filename);

interface IpcCall {
  channel: string;
  args: unknown[];
}

type AnyListener = (...args: unknown[]) => void;

let exposedName: string | null = null;
// The bridge is a plain object of thin IPC wrappers; `any` keeps the test
// able to call methods with their real argument shapes without re-declaring
// the whole `WhaleApi` interface here (that would let the interface and the
// preload object drift apart — the assertions below are the contract).
let exposedApi: Record<string, (...args: any[]) => any> | null = null;
let invokes: IpcCall[] = [];
let sends: IpcCall[] = [];
let onCalls: { channel: string; listener: AnyListener }[] = [];
let offCalls: { channel: string; listener: AnyListener }[] = [];
let pathForFileCalls: unknown[] = [];

const SAVED_CACHE = new Map<string, NodeJS.Module | undefined>();

function injectMock(moduleName: string, exports: unknown): void {
  const modulePath = require_.resolve(moduleName);
  if (!SAVED_CACHE.has(modulePath)) {
    SAVED_CACHE.set(modulePath, require_.cache[modulePath]);
  }
  const existing = require_.cache[modulePath];
  const stub: NodeJS.Module = {
    id: modulePath,
    filename: modulePath,
    loaded: true,
    exports,
    children: existing?.children ?? [],
    paths: existing?.paths ?? [],
  } as NodeJS.Module;
  require_.cache[modulePath] = stub;
}

function restoreMocks(): void {
  for (const [modulePath, original] of SAVED_CACHE.entries()) {
    if (original) {
      require_.cache[modulePath] = original;
    } else {
      delete require_.cache[modulePath];
    }
  }
  SAVED_CACHE.clear();
  const preloadPath = require_.resolve('./preload');
  delete require_.cache[preloadPath];
}

interface Bridge {
  api: Record<string, (...args: any[]) => any>;
}

function loadBridge(snapshotReply?: string): Bridge {
  const electronStub = {
    contextBridge: {
      exposeInMainWorld: (name: string, api: Record<string, never>): void => {
        exposedName = name;
        exposedApi = api;
      },
    },
    ipcRenderer: {
      invoke: async (channel: string, ...args: unknown[]): Promise<unknown> => {
        invokes.push({ channel, args });
        if (channel === 'fs:directorySnapshot' && snapshotReply) return snapshotReply;
        return { channel, args };
      },
      send: (channel: string, ...args: unknown[]): void => {
        sends.push({ channel, args });
      },
      on: (channel: string, listener: AnyListener): void => {
        onCalls.push({ channel, listener });
      },
      off: (channel: string, listener: AnyListener): void => {
        offCalls.push({ channel, listener });
      },
    },
    webUtils: {
      // Stands in for webUtils.getPathForFile: a real dropped File carries a
      // path; a File the page built itself (Blob / fetch) resolves to ''.
      getPathForFile: (file: unknown): string => {
        pathForFileCalls.push(file);
        return (file as { path?: string }).path ?? '';
      },
    },
  };

  injectMock('electron', electronStub);
  require_('./preload');
  assert.ok(exposedApi, 'preload must call contextBridge.exposeInMainWorld');
  return { api: exposedApi! };
}

function lastOn(channel: string): AnyListener {
  const call = [...onCalls].reverse().find((c) => c.channel === channel);
  assert.ok(call, `no listener registered for ${channel}`);
  return call.listener;
}

beforeEach(() => {
  exposedName = null;
  exposedApi = null;
  invokes = [];
  sends = [];
  onCalls = [];
  offCalls = [];
  pathForFileCalls = [];
  restoreMocks();
});

afterEach(() => {
  restoreMocks();
});

describe('preload bridge — exposed shape', () => {
  it('exposes exactly one `whale` object with the public API surface', () => {
    const { api } = loadBridge();
    assert.equal(exposedName, 'whale');

    const expected = [
      'listDirectory',
      'directorySnapshot',
      'directoryChanges',
      'setAllowedRoots',
      'checkLocationRoot',
      'importExternalFiles',
      'writeClipboardFiles',
      'hasClipboardFiles',
      'importClipboardFiles',
      'setUserCommandTemplates',
      'runCommand',
      'openNative',
      'zipEntries',
      'writeSidecar',
      'writeSidecars',
      'editTags',
      'canEditCollection',
      'editCollectionTags',
      'refreshCollectionIndex',
      'verifyCollectionTags',
      'reviewCollectionTags',
      'readSidecarsDetailed',
      'directorySidecars',
      'resolveSidecarOwnership',
      'getThumbnail',
      'loadFolderBackground',
      'buildLocationIndex',
      'mcpGetStatus',
      'mcpResolveApproval',
      'mcpCompleteAddLocation',
      'getWinShareStatus',
      'applyWinShare',
      'setShareKeepAwake',
      'describeShareLocation',
      'getShareBoard',
      'discoverShareHosts',
      'listRemoteShares',
      'connectShare',
      'getShareMessages',
      'postShareMessage',
      'readShareMessages',
      'deleteShareMessage',
      'setShareMessageIdentity',
      'persistRead',
      'listCollectionReceiptTemps',
      'manageCollectionReceiptTemp',
      'persistWrite',
      'flushComplete',
      'onBeforeUnloadFlush',
      'onDirChanged',
      'onIndexProgress',
      'onMcpApprovalRequest',
      'onMcpApprovalSettled',
      'onMcpAddLocationRequest',
      'reportRendererError',
      'startFileDrag',
      'saveTextDialog',
      'writeTextFile',
      'deleteSemanticRelations',
      'onAppUpdateEvent',
    ];
    for (const name of expected) {
      assert.equal(typeof api[name], 'function', `whale.${name} must exist`);
    }
  });

  it('keeps every method a thin invoke/send wrapper (no Node objects leak)', () => {
    const { api } = loadBridge();
    // A renderer must never receive a function that resolves to the bridge
    // itself or to Electron internals; sample one and check the resolved
    // value is the stubbed IPC reply.
    return api.listDirectory('/dir').then((reply: unknown) => {
      assert.deepEqual(reply, {
        channel: 'fs:listDirectory',
        args: ['/dir'],
      });
    });
  });
});

describe('preload bridge — invoke channels', () => {
  it('routes previews to their original request only and drops the listeners on completion', async () => {
    const { api } = loadBridge();
    const seen: string[] = [];
    const opts = { limit: 10001, showHiddenFiles: false };
    const a = api.directorySnapshot('/a', opts, (data: string) => seen.push('a' + data));
    const b = api.directorySnapshot('/b', opts, (data: string) => seen.push('b' + data));
    const listeners = onCalls.filter((c) => c.channel === 'fs:directoryPreview');
    assert.equal(listeners.length, 2);
    for (const { listener } of listeners) listener({}, invokes[1].args[2], '[]');
    await Promise.all([a, b]);
    assert.deepEqual(seen, ['b[]']);
    assert.deepEqual(offCalls.filter((c) => c.channel === 'fs:directoryPreview'), listeners);
    await api.directoryChanges('/b', ['a'], false);
    assert.deepEqual(invokes[2], { channel: 'fs:directoryChanges', args: ['/b', ['a'], false] });
  });

  it('probes only the supplied location via the typed bridge', async () => {
    const { api } = loadBridge();
    await api.checkLocationRoot('/tmp/root');
    assert.deepEqual(invokes, [{ channel: 'fs:checkLocationRoot', args: ['/tmp/root'] }]);
  });

  it('keeps the listener for batches overtaken by the invoke reply', async () => {
    const ack = JSON.stringify({ complete: 600, messages: 2 });
    const { api } = loadBridge(ack);
    const seen: string[] = [];
    const result = api.directorySnapshot('/a', { limit: 10001 }, (data: string) => seen.push(data));
    const receive = onCalls.find((c) => c.channel === 'fs:directoryPreview')!.listener;
    const token = invokes[0].args[2];
    receive({}, token, 'header');
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(offCalls.length, 0);
    receive({}, token, 'tail');
    assert.equal(await result, ack);
    assert.deepEqual(seen, ['header', 'tail']);
    assert.equal(offCalls[0].listener, receive);
  });

  it('releases a missing batch after a bounded wait for renderer recovery', async () => {
    const ack = JSON.stringify({ complete: 600, messages: 2 });
    const { api } = loadBridge(ack);
    const result = await api.directorySnapshot('/a', { limit: 10001 }, () => assert.fail('unexpected message'));
    assert.equal(result, ack);
    assert.equal(offCalls.filter((c) => c.channel === 'fs:directoryPreview').length, 1);
  });

  it('forwards directory snapshot options unchanged', async () => {
    const { api } = loadBridge();
    const options = { limit: 10001, showHiddenFiles: false };
    await api.directorySnapshot('/dir', options);
    await api.directorySnapshot('/dir', { tree: true });
    await api.directorySidecars('/dir', '["file"]');
    assert.deepEqual(invokes, [
      { channel: 'fs:directorySnapshot', args: ['/dir', options] },
      { channel: 'fs:directorySnapshot', args: ['/dir', { tree: true }] },
      { channel: 'sidecar:directorySnapshot', args: ['/dir', '["file"]'] },
    ]);
  });

  it('keeps the advanced search page and legacy array on distinct channels', async () => {
    const { api } = loadBridge();
    const q = { ...emptyQuery(), text: 'report', tags: ['work'] };
    const cursor = { rowid: 300, version: 'a'.repeat(64) };
    await api.advancedIndex('/root', q);
    await api.advancedIndexPage('/root', q);
    await api.advancedIndexPage('/root', q, cursor);
    const sort = { key: 'modified', dir: 'desc' } as const;
    await api.advancedIndexPage('/root', q, undefined, sort);
    await api.advancedIndexPage('/root', q, cursor, sort);
    assert.deepEqual(invokes, [
      { channel: 'index:advanced', args: ['/root', q] },
      { channel: 'index:advancedPage', args: ['/root', q] },
      { channel: 'index:advancedPage', args: ['/root', q, cursor] },
      { channel: 'index:advancedPage', args: ['/root', q, undefined, sort] },
      { channel: 'index:advancedPage', args: ['/root', q, cursor, sort] },
    ]);
  });

  it('forwards the ownership confirmation and its original evidence token together', async () => {
    const { api } = loadBridge();
    const request = {
      dirPath: '/dir', sourceName: 'old.txt', targetName: 'new.txt',
      token: 'a'.repeat(64), workflowValues: ['pending', 'approved'],
    };
    await api.resolveSidecarOwnership(request);
    assert.deepEqual(invokes, [{ channel: 'sidecar:resolveOwnership', args: [request] }]);
  });

  it('binds collection edits and refresh-only retries to their location', async () => {
    const { api } = loadBridge();
    const edits = [{ filePath: '/dir/a', isDir: false, size: 0, mtime: 100,
      tags: ['todo'], add: ['done'], remove: ['todo'] }];
    await api.canEditCollection('/dir');
    await api.editCollectionTags('/dir', edits, ['todo', 'done'], 'op');
    await api.refreshCollectionIndex('/dir', ['/dir/a']);
    const proofs = [{ filePath: '/dir/b', identity: 'a'.repeat(64), operationId: 'b'.repeat(32) }];
    await api.verifyCollectionTags('/dir', proofs, ['/dir/a']);
    await api.reviewCollectionTags('/dir', ['/dir/b']);
    assert.deepEqual(invokes.map(({ channel, args }) => [channel, args]), [
      ['collection:canEdit', ['/dir']],
      ['collection:editTags', ['/dir', edits, ['todo', 'done'], 'op']],
      ['collection:refreshIndex', ['/dir', ['/dir/a']]],
      ['collection:verifyTags', ['/dir', proofs, ['/dir/a']]],
      ['collection:reviewTags', ['/dir', ['/dir/b']]],
    ]);
  });

  it('reviews receipt temps through opaque tokens without exposing a path-based mutation', async () => {
    const { api } = loadBridge();
    await api.listCollectionReceiptTemps();
    await api.manageCollectionReceiptTemp('handle', 'isolate');
    await api.manageCollectionReceiptTemp('handle2', 'restore');
    await api.manageCollectionReceiptTemp('handle3', 'trash');
    await api.manageCollectionReceiptTemp('handle4', 'keepOriginal');
    await api.manageCollectionReceiptTemp('handle5', 'keepIsolated');
    assert.deepEqual(invokes.map(({ channel, args }) => [channel, args]), [
      ['persist:listReceiptTemps', []],
      ['persist:manageReceiptTemp', ['handle', 'isolate']],
      ['persist:manageReceiptTemp', ['handle2', 'restore']],
      ['persist:manageReceiptTemp', ['handle3', 'trash']],
      ['persist:manageReceiptTemp', ['handle4', 'keepOriginal']],
      ['persist:manageReceiptTemp', ['handle5', 'keepIsolated']],
    ]);
  });

  it('maps directory, mutation and sidecar calls to their channels', async () => {
    const { api } = loadBridge();

    await api.listDirectory('/dir');
    await api.setAllowedRoots(['/root']);
    await api.importExternalFiles([{ path: '/src/a.png' }], '/dest');
    await api.writeClipboardFiles(['/src/a.png']);
    await api.hasClipboardFiles();
    await api.importClipboardFiles('/dest', true);
    await api.zipEntries(['/a.txt'], '/out.zip');
    await api.writeSidecar('/a.txt', { tags: ['x'] });
    await api.writeSidecars([
      { filePath: '/a.txt', meta: { tags: ['x'] } },
      { filePath: '/b.txt', meta: { tags: ['x'] } },
    ]);
    await api.persistWrite('wtag-persist', '{}');
    await api.saveTextDialog('/root/graph.json');
    await api.writeTextFile('/root/graph.json', '{}');
    await api.deleteSemanticRelations('/root', ['rel_a', 'rel_b']);
    const edits = [{ filePath: '/a.txt', add: ['done'], remove: ['todo'] }];
    await api.editTags(edits, ['todo', 'done']);

    assert.deepEqual(
      invokes.map((c) => c.channel),
      [
        'fs:listDirectory',
        'fs:setAllowedRoots',
        'fs:importExternal',
        'clipboard:writeFiles',
        'clipboard:hasFiles',
        'clipboard:importFiles',
        'fs:zipEntries',
        'sidecar:write',
        'sidecar:writeMany',
        'persist:write',
        'dialog:saveText',
        'fs:writeTextFile',
        'semanticRelations:deleteMany',
        'sidecar:editTags',
      ]
    );
    assert.deepEqual(invokes[2].args, [['/src/a.png'], '/dest']);
    assert.deepEqual(invokes[3].args, [['/src/a.png']]);
    assert.deepEqual(invokes[4].args, []);
    assert.deepEqual(invokes[5].args, ['/dest', true]);
    assert.deepEqual(invokes[12].args, ['/root', ['rel_a', 'rel_b']]);
    assert.deepEqual(invokes[13].args, [edits, ['todo', 'done']]);
    assert.deepEqual(invokes[7].args, ['/a.txt', { tags: ['x'] }]);
    assert.deepEqual(invokes[8].args, [
      [
        { filePath: '/a.txt', meta: { tags: ['x'] } },
        { filePath: '/b.txt', meta: { tags: ['x'] } },
      ],
    ]);
    assert.deepEqual(invokes[10].args, ['/root/graph.json']);
    assert.deepEqual(invokes[11].args, ['/root/graph.json', '{}']);
  });

  it('maps command, MCP and revision calls to their channels', async () => {
    const { api } = loadBridge();

    await api.setUserCommandTemplates(['echo ${path}']);
    await api.runCommand('echo ${path}', '/dir');
    await api.mcpGetStatus();
    await api.mcpResolveApproval('req-1', true);
    await api.mcpCompleteAddLocation('loc-1');
    await api.listRevisions('/a.drawio');

    assert.deepEqual(
      invokes.map((c) => c.channel),
      [
        'shell:setCommandTemplates',
        'shell:runCommand',
        'mcp:getStatus',
        'mcp:resolveApproval',
        'mcp:completeAddLocation',
        'ext:listRevisions',
      ]
    );
    assert.deepEqual(invokes[1].args, ['echo ${path}', '/dir']);
    assert.deepEqual(invokes[3].args, ['req-1', true]);
  });
});

describe('preload bridge — send channels', () => {
  it('uses send (not invoke) for fire-and-forget lifecycle calls', () => {
    const { api } = loadBridge();

    api.startFileDrag('/a.png');
    api.flushComplete();
    api.requestQuit();
    api.appQuitAndInstall();
    api.reportRendererError('boom');

    assert.deepEqual(
      sends.map((c) => c.channel),
      [
        'drag:startFile',
        'app:flush-complete',
        'app:request-quit',
        'app:update-quit-and-install',
        'app:report-renderer-error',
      ]
    );
    assert.equal(invokes.length, 0, 'send channels must not go through invoke');
  });
});

describe('preload bridge — push channels', () => {
  it('onMcpApprovalSettled forwards only the settlement and unsubscribes', () => {
    const { api } = loadBridge();
    const seen: unknown[] = [];
    const off = api.onMcpApprovalSettled(
      (settlement: McpApprovalSettlement) => seen.push(settlement)
    );
    const listener = lastOn('mcp:approvalSettled');
    const settlement = { reqId: 'req-9', reason: 'timeout' } as const;

    listener({ sender: 'electron-event' }, settlement);
    assert.deepEqual(seen, [settlement]);
    off();
    assert.equal(offCalls[0].channel, 'mcp:approvalSettled');
    assert.equal(offCalls[0].listener, listener);
  });

  it('onMcpAddLocationRequest forwards requests and unsubscribes cleanly', () => {
    const { api } = loadBridge();
    const seen: unknown[] = [];
    const off = api.onMcpAddLocationRequest((req: unknown) => seen.push(req));
    const request = {
      reqId: 'loc-1',
      path: 'D:\\Reference',
      name: 'Reference',
      readOnly: false,
    };

    const listener = lastOn('mcp:addLocation');
    listener({ sender: 'electron-event' }, request);
    assert.deepEqual(seen, [request]);
    off();
    assert.equal(offCalls[0].channel, 'mcp:addLocation');
    assert.equal(offCalls[0].listener, listener);
  });

  it('keeps retry tasks in main and exposes only a change signal and ids', async () => {
    const { api } = loadBridge();
    const seen: unknown[][] = [];
    const off = api.onMetadataRetriesChanged((...args: unknown[]) => seen.push(args));
    const listener = lastOn('sidecar:retriesChanged');
    listener({ sender: 'electron-event' });
    assert.deepEqual(seen, [[]]);
    off();
    assert.equal(offCalls[0].listener, listener);
    await api.listMetadataRetries();
    await api.retryMetadata(['opaque'], ['todo']);
    await api.resumeMoveCleanup('move-id', ['todo']);
    await api.discardMetadataRetry('opaque');
    assert.deepEqual(invokes, [
      { channel: 'sidecar:listRetries', args: [] },
      { channel: 'sidecar:retry', args: [['opaque'], ['todo']] },
      { channel: 'fs:resumeMoveCleanup', args: ['move-id', ['todo']] },
      { channel: 'sidecar:discardRetry', args: ['opaque'] },
    ]);
  });

  it('onDirChanged forwards the payload and unsubscribes its own listener', () => {
    const { api } = loadBridge();
    const seen: unknown[] = [];
    const off = api.onDirChanged((ev: unknown) => seen.push(ev)) as () => void;

    const listener = lastOn('fs:dirChanged');
    listener({ sender: 'electron-event' }, { rootPath: '/r', paths: ['a'] });
    assert.deepEqual(seen, [{ rootPath: '/r', paths: ['a'] }]);

    off();
    assert.equal(offCalls.length, 1);
    assert.equal(offCalls[0].channel, 'fs:dirChanged');
    assert.equal(offCalls[0].listener, listener);
  });

  it('onBeforeUnloadFlush ignores the event argument', () => {
    const { api } = loadBridge();
    let calls = 0;
    api.onBeforeUnloadFlush(() => {
      calls += 1;
    });

    lastOn('app:request-flush')({ sender: 'electron-event' });
    assert.equal(calls, 1);
  });

  it('onAppUpdateEvent derives the wire channel from the state name', () => {
    const { api } = loadBridge();
    const seen: unknown[] = [];
    const off = api.onAppUpdateEvent('progress', (data: unknown) =>
      seen.push(data)
    ) as () => void;

    const listener = lastOn('app:update-progress');
    listener({}, { percent: 42 });
    assert.deepEqual(seen, [{ percent: 42 }]);

    off();
    assert.equal(offCalls[0].channel, 'app:update-progress');
    assert.equal(offCalls[0].listener, listener);
  });
});

describe('preload bridge — dropped files', () => {
  it('importExternalFiles resolves each dropped File with webUtils and skips the pathless ones', async () => {
    const { api } = loadBridge();
    const dropped = { path: '/os/a.png' };
    const pageBuilt = { name: 'made-up.txt' }; // Blob-backed: no path

    await api.importExternalFiles([dropped, pageBuilt, { path: '/os/b' }], '/dest');

    assert.deepEqual(pathForFileCalls, [dropped, pageBuilt, { path: '/os/b' }]);
    assert.deepEqual(invokes, [
      {
        channel: 'fs:importExternal',
        args: [['/os/a.png', '/os/b'], '/dest'],
      },
    ]);
  });

  it('never lets the renderer name a source path itself (File.path is gone in Electron ≥32)', () => {
    const { api } = loadBridge();
    // No string-path import and no path lookup on the bridge: the only way
    // to reach `fs:importExternal` is with File objects the OS handed over.
    assert.equal(api.importExternal, undefined);
    assert.equal(api.getPathForFile, undefined);
  });
});
