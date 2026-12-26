import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, promises as fsp } from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { getAllowedRoots, setAllowedRoots, setReadOnlyRoots } from '../allowed-roots';
import { clearPickedFiles, rememberPickedFile } from '../picked-sources';

const require_ = createRequire(__filename);
// `./typed` binds `ipcMain` at load: forget it too, or the handlers register
// into a previous rig's stub.
const MODULE_SPECS = [
  './typed',
  './thumbnails',
  './search-index',
  './extensions',
  './meta',
  '../index-write-sync',
];

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown> | unknown;
type CallLog = unknown[][];

type ThumbnailCallName =
  | 'loadFolderThumbnail'
  | 'loadFolderBackground'
  | 'setFolderThumbnail'
  | 'setFolderBackground'
  | 'clearFolderThumbnail'
  | 'clearFolderBackground';

interface TestRig {
  handlers: Map<string, Handler>;
  thumbnailCalls: Record<ThumbnailCallName, CallLog>;
  workerCalls: { channel: string; payload: unknown }[];
  revisionCalls: {
    listRevisions: CallLog;
    cleanupRevisionsForLocation: CallLog;
  };
}

const SAVED_CACHE = new Map<string, NodeJS.Module | undefined>();

function injectMock(moduleName: string, exports: unknown): void {
  const modulePath = require_.resolve(moduleName);
  if (!SAVED_CACHE.has(modulePath)) {
    SAVED_CACHE.set(modulePath, require_.cache[modulePath]);
  }
  const existing = require_.cache[modulePath];
  require_.cache[modulePath] = {
    id: modulePath,
    filename: modulePath,
    loaded: true,
    exports,
    children: existing?.children ?? [],
    paths: existing?.paths ?? [],
  } as NodeJS.Module;
}

function clearInjectedMocks(): void {
  for (const [modulePath, original] of SAVED_CACHE.entries()) {
    if (original) require_.cache[modulePath] = original;
    else delete require_.cache[modulePath];
  }
  SAVED_CACHE.clear();
}

function clearTargetModuleCache(): void {
  for (const spec of MODULE_SPECS) {
    try {
      delete require_.cache[require_.resolve(spec)];
    } catch {
      // The module has not been loaded yet.
    }
  }
}

function buildRig(): TestRig {
  const handlers = new Map<string, Handler>();
  injectMock('electron', {
    ipcMain: {
      handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    },
  });

  const thumbnailCalls: TestRig['thumbnailCalls'] = {
    loadFolderThumbnail: [],
    loadFolderBackground: [],
    setFolderThumbnail: [],
    setFolderBackground: [],
    clearFolderThumbnail: [],
    clearFolderBackground: [],
  };
  const record = (calls: CallLog) => (...args: unknown[]) => {
    calls.push(args);
  };
  injectMock('../thumbnail', {
    getThumbnail: () => null,
    loadFolderThumbnail: record(thumbnailCalls.loadFolderThumbnail),
    loadFolderBackground: record(thumbnailCalls.loadFolderBackground),
    setFolderThumbnail: record(thumbnailCalls.setFolderThumbnail),
    setFolderBackground: record(thumbnailCalls.setFolderBackground),
    clearFolderThumbnail: record(thumbnailCalls.clearFolderThumbnail),
    clearFolderBackground: record(thumbnailCalls.clearFolderBackground),
  });

  const workerCalls: TestRig['workerCalls'] = [];
  injectMock('../index-worker-host', {
    request: (channel: string, payload: unknown) => {
      workerCalls.push({ channel, payload });
      return Promise.resolve([]);
    },
  });
  injectMock('../dir-watcher', {
    setFulltextRoots: () => undefined,
    noteManualRebuild: () => undefined,
    noteManualFulltextRebuild: () => undefined,
  });

  const revisionCalls: TestRig['revisionCalls'] = {
    listRevisions: [],
    cleanupRevisionsForLocation: [],
  };
  injectMock('../revisions', {
    backupRevision: () => undefined,
    listRevisions: record(revisionCalls.listRevisions),
    restoreRevision: () => undefined,
    cleanupRevisionsForLocation: record(revisionCalls.cleanupRevisionsForLocation),
    deleteRevision: () => undefined,
  });

  clearTargetModuleCache();
  require_('./thumbnails').registerThumbnailHandlers();
  require_('./search-index').registerSearchIndexHandlers();
  require_('./extensions').registerExtensionHandlers();
  require_('./meta').registerMetaHandlers();
  return { handlers, thumbnailCalls, workerCalls, revisionCalls };
}

describe('IPC boundary guards', () => {
  let rig: TestRig;
  let root: string;
  let outside: string;

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-ipc-root-'));
    outside = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-ipc-outside-'));
    setAllowedRoots([root]);
    rig = buildRig();
  });

  afterEach(async () => {
    setAllowedRoots([]);
    setReadOnlyRoots([]);
    clearPickedFiles();
    clearInjectedMocks();
    clearTargetModuleCache();
    await Promise.all([
      fsp.rm(root, { recursive: true, force: true }),
      fsp.rm(outside, { recursive: true, force: true }),
    ]);
  });

  const folderLoads = [
    ['thumbnail:loadFolder', 'loadFolderThumbnail'],
    ['thumbnail:loadFolderBackground', 'loadFolderBackground'],
  ] as const;
  for (const [channel, functionName] of folderLoads) {
    it(`${channel} rejects an outside dirPath without reading through the service`, async () => {
      await assert.rejects(async () => rig.handlers.get(channel)!({}, outside), /Refused/);
      assert.equal(rig.thumbnailCalls[functionName].length, 0);
    });
  }

  const folderSets = [
    ['thumbnail:setFolderThumbnail', 'setFolderThumbnail'],
    ['thumbnail:setFolderBackground', 'setFolderBackground'],
  ] as const;
  for (const [channel, functionName] of folderSets) {
    it(`${channel} guards the destination but accepts a user-picked outside source`, async () => {
      const handler = rig.handlers.get(channel)!;
      const insideSource = path.join(root, 'source.jpg');
      const outsideSource = path.join(outside, 'source.jpg');
      rememberPickedFile(insideSource);
      await assert.rejects(async () => handler({}, outside, insideSource), /Refused/);
      assert.equal(rig.thumbnailCalls[functionName].length, 0);

      rememberPickedFile(outsideSource);
      await handler({}, root, outsideSource);
      assert.deepEqual(rig.thumbnailCalls[functionName], [[root, outsideSource]]);
    });

    it(`${channel} refuses a source the user never picked, wherever it lives`, async () => {
      const handler = rig.handlers.get(channel)!;
      // A compromised renderer naming a file on its own: the decode into
      // `.whale/` must never start, for a path outside every location least
      // of all, and no more for one inside.
      const secret = path.join(outside, 'id_rsa');
      const insideSource = path.join(root, 'source.jpg');
      await assert.rejects(
        async () => handler({}, root, secret),
        /Refused: image source was not picked by the user/
      );
      await assert.rejects(async () => handler({}, root, insideSource), /Refused/);
      assert.equal(rig.thumbnailCalls[functionName].length, 0);
    });

    it(`${channel} spends the pick: a second set with the same source is refused`, async () => {
      const handler = rig.handlers.get(channel)!;
      const outsideSource = path.join(outside, 'source.jpg');
      rememberPickedFile(outsideSource);
      await handler({}, root, outsideSource);
      await assert.rejects(
        async () => handler({}, root, outsideSource),
        /Refused: image source was not picked by the user/
      );
      assert.equal(rig.thumbnailCalls[functionName].length, 1);
    });
  }

  const folderClears = [
    ['thumbnail:clearFolderThumbnail', 'clearFolderThumbnail'],
    ['thumbnail:clearFolderBackground', 'clearFolderBackground'],
  ] as const;

  // A set or clear rewrites `.whale/` inside the folder, so a read-only
  // location refuses it before the service is called.
  for (const [channel, functionName] of [...folderSets, ...folderClears]) {
    it(`${channel} refuses a read-only location without calling through`, async () => {
      setReadOnlyRoots([root]);
      try {
        await assert.rejects(
          async () => rig.handlers.get(channel)!({}, root, 'ignored'),
          /read-only/
        );
        assert.equal(rig.thumbnailCalls[functionName].length, 0);
      } finally {
        setReadOnlyRoots([]);
      }
    });
  }

  it('folder thumbnail/background handlers still call through when every path is allowed', async () => {
    const source = path.join(root, 'source.jpg');
    for (const [channel, functionName] of folderLoads) {
      await rig.handlers.get(channel)!({}, root);
      assert.deepEqual(rig.thumbnailCalls[functionName], [[root]]);
    }
    for (const [channel, functionName] of folderSets) {
      rememberPickedFile(source); // one pick per set: the grant is single-use
      await rig.handlers.get(channel)!({}, root, source);
      assert.deepEqual(rig.thumbnailCalls[functionName], [[root, source]]);
    }
    for (const [channel, functionName] of folderClears) {
      await rig.handlers.get(channel)!({}, root);
      assert.deepEqual(rig.thumbnailCalls[functionName], [[root]]);
    }
  });

  // Sidecar batch reads are fenced like every other handler (docs/13 §13):
  // one path outside every location rejects the whole call.
  it('sidecar:readManyDetailed is fenced to configured locations', async () => {
    const read = (dir: string) =>
      rig.handlers.get('sidecar:readManyDetailed')!({}, dir, ['a.txt']);
    await assert.rejects(async () => read(outside), /Refused/);
    await read(root);
  });

  it('sidecar:readForPathsDetailed is fenced to configured locations', async () => {
    const read = (filePaths: string[]) =>
      rig.handlers.get('sidecar:readForPathsDetailed')!({}, filePaths);
    const insideFile = path.join(root, 'a.txt');
    const outsideFile = path.join(outside, 'a.txt');
    await assert.rejects(async () => read([outsideFile]), /Refused/);
    // One stray path is enough to reject the whole batch.
    await assert.rejects(async () => read([insideFile, outsideFile]), /Refused/);
    await read([insideFile]);
  });

  it('sidecar:readForPathsDetailed refuses a directory that is a link out of the location', async () => {
    const read = (filePaths: string[]) =>
      rig.handlers.get('sidecar:readForPathsDetailed')!({}, filePaths);
    const link = path.join(root, 'linked-out');
    await fsp.symlink(outside, link, 'junction');
    // Lexically inside `root`, but the directory resolves to `outside`: the
    // per-directory realpath stage is what refuses it.
    await assert.rejects(async () => read([path.join(link, 'a.txt')]), /Refused/);
    // The realpath stage is per directory — many files in one directory are
    // still one check, and an ordinary batch passes.
    const many = Array.from({ length: 50 }, (_, i) => path.join(root, `f${i}.txt`));
    await read(many);
  });

  it('sidecar:writeMany validates every path before writing any entry', async () => {
    const write = rig.handlers.get('sidecar:writeMany')!;
    const insideFile = path.join(root, 'a.txt');
    const outsideFile = path.join(outside, 'a.txt');
    await assert.rejects(
      async () =>
        write({}, [
          { filePath: insideFile, meta: { tags: ['must-not-land'] } },
          { filePath: outsideFile, meta: { tags: ['x'] } },
        ]),
      /Refused/
    );
    // Validation is all-before-write: the valid prefix was not committed.
    await assert.rejects(fsp.access(path.join(root, '.whale', 'wsd.json')));

    await assert.rejects(
      async () =>
        write({}, [
          { filePath: insideFile, meta: { tags: ['must-not-land'] } },
          { filePath: path.join(root, 'b.txt'), meta: null },
        ]),
      /Refused: sidecar update needs a file path and valid metadata/
    );
    await assert.rejects(fsp.access(path.join(root, '.whale', 'wsd.json')));

    await write({}, [
      { filePath: insideFile, meta: { tags: ['todo'] } },
      { filePath: path.join(root, 'b.txt'), meta: { tags: ['todo'] } },
    ]);
    await fsp.access(path.join(root, '.whale', 'wsd.json'));

    setReadOnlyRoots([root]);
    await assert.rejects(
      async () => write({}, [{ filePath: insideFile, meta: { tags: ['new'] } }]),
      /read-only/
    );
  });

  it('sidecar:write refreshes an existing index after the metadata lands', async () => {
    const file = path.join(root, 'a.txt');
    await fsp.writeFile(file, 'a');
    await fsp.mkdir(path.join(root, '.whale'), { recursive: true });
    await fsp.writeFile(path.join(root, '.whale', 'index.db'), 'existing');
    await rig.handlers.get('sidecar:write')!({}, file, { tags: ['todo'] });
    const sidecar = JSON.parse(
      await fsp.readFile(path.join(root, '.whale', 'wsd.json'), 'utf8')
    ) as { files: Record<string, { tags: string[] }> };
    assert.deepEqual(sidecar.files['a.txt']?.tags, ['todo']);
    assert.ok(
      rig.workerCalls.some(
        (call) =>
          call.channel === 'index:refreshPaths' &&
          JSON.stringify(call.payload) === JSON.stringify({ rootPath: root, paths: ['a.txt'] })
      )
    );
  });

  const searchCases = [
    ['index:query', ['query']],
    ['index:advanced', [{}]],
    ['index:tags', []],
    ['index:status', []],
    ['fulltext:search', ['query']],
    ['fulltext:has', []],
  ] as const;
  for (const [channel, extraArgs] of searchCases) {
    it(`${channel} rejects an outside rootPath without calling the index worker`, async () => {
      const handler = rig.handlers.get(channel)!;
      await assert.rejects(async () => handler({}, outside, ...extraArgs), /Refused/);
      assert.equal(rig.workerCalls.length, 0);
    });
  }

  it('search handlers still forward allowed roots and their original arguments', async () => {
    for (const [channel, extraArgs] of searchCases) {
      await rig.handlers.get(channel)!({}, root, ...extraArgs);
    }
    assert.deepEqual(
      rig.workerCalls.map((call) => call.channel),
      searchCases.map(([channel]) => channel)
    );
    for (const call of rig.workerCalls) {
      assert.equal((call.payload as { rootPath: string }).rootPath, root);
    }
  });

  it('ext:listRevisions rejects an outside filePath without calling the revision service', async () => {
    const handler = rig.handlers.get('ext:listRevisions')!;
    await assert.rejects(
      async () => handler({}, path.join(outside, 'doc.txt')),
      /Refused/
    );
    assert.equal(rig.revisionCalls.listRevisions.length, 0);
  });

  it('ext:listRevisions still calls through for an allowed filePath', async () => {
    const filePath = path.join(root, 'doc.txt');
    await rig.handlers.get('ext:listRevisions')!({}, filePath);
    assert.deepEqual(rig.revisionCalls.listRevisions, [[filePath]]);
  });

  it('ext:writeFile and ext:restoreRevision refuse a file inside the metadata folder', async () => {
    // They rewrite a file in place and were the one write channel without the
    // `.whale` guard: a save could replace a folder's `wsd.json` (its tags).
    const sidecar = path.join(root, '.whale', 'wsd.json');
    const snapshot = path.join(root, '.whale', 'revisions', 'doc.txt', '20260101.txt');
    await assert.rejects(
      async () => rig.handlers.get('ext:writeFile')!({}, sidecar, '{"files":{}}'),
      /metadata folder/
    );
    await assert.rejects(
      async () => rig.handlers.get('ext:restoreRevision')!({}, sidecar, snapshot),
      /metadata folder/
    );
    assert.equal(existsSync(sidecar), false, 'the refused save writes nothing');
  });

  const invalidAges: [string, unknown][] = [
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['a negative number', -1],
    ['a string', '30'],
    ['null', null],
    ['undefined', undefined],
  ];
  for (const [label, value] of invalidAges) {
    it(`ext:cleanupRevisions rejects ${label} without starting any deletion`, async () => {
      const handler = rig.handlers.get('ext:cleanupRevisions')!;
      await assert.rejects(async () => handler({}, value), /Invalid maxAgeDays/);
      assert.equal(rig.revisionCalls.cleanupRevisionsForLocation.length, 0);
    });
  }

  it('ext:cleanupRevisions preserves finite non-negative values, including zero', async () => {
    const handler = rig.handlers.get('ext:cleanupRevisions')!;
    for (const value of [0, 0.5, 30]) await handler({}, value);

    const expectedRoot = getAllowedRoots()[0];
    assert.deepEqual(
      rig.revisionCalls.cleanupRevisionsForLocation,
      [0, 0.5, 30].map((value) => [expectedRoot, value])
    );
  });
});
