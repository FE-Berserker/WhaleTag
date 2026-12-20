/**
 * `useFolderVizNodeActions`: the chart click (enter a directory / open a file
 * with its original `DirEntry`), the right-click anchor, and every action of
 * the per-node menu against a stubbed `ipcApi`.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';

import type { DirEntry } from '../../../shared/ipc-types';
import type { FolderVizChartParam } from './chart-option';
import type {
  FolderVizNodeActionsInput,
  FolderVizNodeContext,
} from './useFolderVizNodeActions';

type TestingLibrary = typeof import('@testing-library/react');
type ActionsModule = typeof import('./useFolderVizNodeActions');
type Actions = ReturnType<ActionsModule['useFolderVizNodeActions']>;

let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let useFolderVizNodeActions: ActionsModule['useFolderVizNodeActions'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);

const DOCS = '/root/Docs';
const NOTE = '/root/Docs/note.txt';

const note: DirEntry = {
  name: 'note.txt',
  path: NOTE,
  isDirectory: false,
  isFile: true,
  size: 12,
  extension: 'txt',
  modified: '2026-01-01T00:00:00.000Z',
};

const DIR: FolderVizNodeContext = { x: 10, y: 20, path: DOCS, isDirectory: true, name: 'Docs' };
const FILE: FolderVizNodeContext = { x: 10, y: 20, path: NOTE, isDirectory: false, name: 'note.txt' };

interface Seen {
  current: Actions | null;
}

function Probe({ seen, input }: { seen: Seen; input: FolderVizNodeActionsInput }) {
  seen.current = useFolderVizNodeActions(input);
  return null;
}

/** what the stubbed `ipcApi` was asked to do */
const ipcCalls: Array<{ method: string; args: unknown[] }> = [];
let ipcFails = false;
let dialogResult: string | null = '/tmp/cover.jpg';

function ipc<T>(method: string, args: unknown[], failure: string, result: T): Promise<T> {
  ipcCalls.push({ method, args });
  return ipcFails ? Promise.reject(new Error(failure)) : Promise.resolve(result);
}

function installFakeIpcApi(): void {
  const id = require_.resolve('-/services/ipc-api');
  require_.cache[id] = {
    id,
    filename: id,
    loaded: true,
    exports: {
      ipcApi: {
        revealPath: (p: string) => ipc<void>('revealPath', [p], 'reveal failed', undefined),
        openNative: (p: string) => ipc<void>('openNative', [p], 'open failed', undefined),
        // The bridge resolves null when the dialog is dismissed; it never rejects.
        openImageFileDialog: () => {
          ipcCalls.push({ method: 'openImageFileDialog', args: [] });
          return Promise.resolve(dialogResult);
        },
        setFolderThumbnail: (target: string, src: string) =>
          ipc<void>('setFolderThumbnail', [target, src], 'thumb failed', undefined),
      },
    },
    children: [],
    paths: [],
  } as unknown as NodeJS.Module;
}

function mount(entries: DirEntry[] = []) {
  const calls = {
    navigateTo: [] as string[],
    opened: [] as DirEntry[],
    toggled: [] as string[],
    notices: [] as string[],
  };
  const seen = { current: null as Actions | null };
  const view = render(
    <Probe
      seen={seen}
      input={{
        navigateTo: (p) => {
          calls.navigateTo.push(p);
        },
        onOpen: (entry) => {
          calls.opened.push({ ...entry });
        },
        entriesByPath: new Map(entries.map((e) => [e.path, e])),
        toggleFolderFiles: (p) => {
          calls.toggled.push(p);
        },
        notify: (message) => {
          calls.notices.push(message);
        },
      }}
    />
  );
  const current = (): Actions => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  /** let the fire-and-forget promise chains inside the handlers settle */
  const flush = () =>
    act(async () => {
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });
  const rightClick = (overrides: Partial<FolderVizNodeContext> = {}, event?: FolderVizChartParam['event']) => {
    const ctx = { ...DIR, ...overrides };
    act(() => {
      current().handleNodeContextMenu({
        data: {
          name: ctx.name,
          value: 7,
          path: ctx.path,
          isDirectory: ctx.isDirectory,
        },
        event,
      });
    });
    return ctx;
  };
  return { view, calls, current, flush, rightClick };
}

const withCoords = () => ({
  event: {
    clientX: 11,
    clientY: 22,
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
  },
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
  installFakeIpcApi();
  const hookId = require_.resolve('./useFolderVizNodeActions');
  delete require_.cache[hookId];
  ({ useFolderVizNodeActions } = require_('./useFolderVizNodeActions') as ActionsModule);
});

afterEach(() => {
  cleanup();
  ipcCalls.length = 0;
  ipcFails = false;
  dialogResult = '/tmp/cover.jpg';
});

after(() => cleanupDom?.());

describe('useFolderVizNodeActions — chart click', () => {
  it('enters a directory', () => {
    const { calls, current } = mount([note]);
    act(() => current().handleChartClick({ data: { name: 'Docs', value: 1, path: DOCS, isDirectory: true } }));
    assert.deepEqual(calls.navigateTo, [DOCS]);
    assert.equal(calls.opened.length, 0);
  });

  it('opens a file with its original DirEntry', () => {
    const { calls, current } = mount([note]);
    act(() => current().handleChartClick({ name: 'note.txt', value: 7, data: { name: 'note.txt', value: 7, path: NOTE, isDirectory: false } }));
    assert.equal(calls.navigateTo.length, 0);
    assert.deepEqual(calls.opened, [note], 'size / modified / extension come from the source entry');
  });

  it('falls back to the chart params for a file missing from the entry map', () => {
    const { calls, current } = mount();
    act(() => current().handleChartClick({ name: 'NOTE.TXT', value: 7, data: { name: 'NOTE.TXT', value: 7, path: NOTE, isDirectory: false } }));
    assert.deepEqual(calls.opened, [
      { name: 'NOTE.TXT', path: NOTE, isDirectory: false, isFile: true, size: 7, modified: '', extension: 'txt' },
    ]);
  });

  it('ignores a click without a node path', () => {
    const { calls, current } = mount([note]);
    act(() => current().handleChartClick({ name: 'nothing' }));
    act(() => current().handleChartClick({ data: { name: 'x', value: 1, path: '', isDirectory: true } }));
    assert.equal(calls.navigateTo.length + calls.opened.length, 0);
  });
});

describe('useFolderVizNodeActions — right-click anchor', () => {
  it('swallows the event even on the empty canvas and opens no menu', () => {
    const events = withCoords().event;
    const { current } = mount();
    act(() => current().handleNodeContextMenu({ event: { event: events } }));
    assert.equal(current().nodeCtx, null, 'no node → no menu (new file/folder belongs to the list views)');
  });

  it('records the node and the pointer position', () => {
    const { current, rightClick } = mount();
    const events = withCoords().event;
    rightClick({}, { event: events });
    assert.deepEqual(current().nodeCtx, { x: 11, y: 22, path: DOCS, isDirectory: true, name: 'Docs' });
  });

  it('defaults the position to the origin when the event carries no coordinates', () => {
    const { current, rightClick } = mount();
    rightClick();
    assert.deepEqual(current().nodeCtx, { x: 0, y: 0, path: DOCS, isDirectory: true, name: 'Docs' });
  });

  it('closeNodeMenu clears the anchor', () => {
    const { current, rightClick } = mount();
    rightClick();
    act(() => current().closeNodeMenu());
    assert.equal(current().nodeCtx, null);
  });
});

describe('useFolderVizNodeActions — menu actions', () => {
  it('enter directory navigates into a directory only, and always closes the menu', () => {
    const { calls, current, rightClick: right } = mount();
    right();
    act(() => current().handleEnterDir());
    assert.deepEqual(calls.navigateTo, [DOCS]);
    assert.equal(current().nodeCtx, null);
    right(FILE);
    act(() => current().handleEnterDir());
    assert.deepEqual(calls.navigateTo, [DOCS], 'a file is not entered');
    assert.equal(current().nodeCtx, null);
  });

  it('reveal hands the path to the main process and reports a failure', async () => {
    const { calls, current, flush, rightClick: right } = mount();
    right();
    act(() => current().handleReveal());
    await flush();
    assert.deepEqual(ipcCalls, [{ method: 'revealPath', args: [DOCS] }]);
    assert.equal(current().nodeCtx, null);
    assert.deepEqual(calls.notices, []);

    ipcCalls.length = 0;
    ipcFails = true;
    right(FILE);
    act(() => current().handleReveal());
    await flush();
    assert.deepEqual(calls.notices, ['reveal failed']);
  });

  it('reveal does nothing without an open menu', () => {
    const { current, flush } = mount();
    act(() => current().handleReveal());
    assert.deepEqual(ipcCalls, []);
    return flush();
  });

  it('set thumbnail asks for an image first and applies it to the folder', async () => {
    const { current, flush, rightClick: right } = mount();
    right();
    act(() => current().handleSetThumb());
    await flush();
    assert.deepEqual(ipcCalls, [
      { method: 'openImageFileDialog', args: [] },
      { method: 'setFolderThumbnail', args: [DOCS, '/tmp/cover.jpg'] },
    ]);
    assert.equal(current().nodeCtx, null);
  });

  it('set thumbnail stops when the dialog is cancelled, and reports a write failure', async () => {
    const { calls, current, flush, rightClick: right } = mount();
    dialogResult = null;
    right();
    act(() => current().handleSetThumb());
    await flush();
    assert.deepEqual(ipcCalls, [{ method: 'openImageFileDialog', args: [] }], 'cancelled → no write');
    assert.deepEqual(calls.notices, [], 'a cancel is silent');

    ipcCalls.length = 0;
    dialogResult = '/tmp/cover.jpg';
    ipcFails = true;
    right();
    act(() => current().handleSetThumb());
    await flush();
    assert.deepEqual(calls.notices, ['thumb failed']);
  });

  it('set thumbnail is a no-op for a file node', () => {
    const { current, flush, rightClick: right } = mount();
    right(FILE);
    act(() => current().handleSetThumb());
    assert.deepEqual(ipcCalls, []);
    return flush();
  });

  it('toggle folder files flips the right-clicked directory only', () => {
    const { calls, current, rightClick: right } = mount();
    right();
    act(() => current().handleToggleFolderFiles());
    assert.deepEqual(calls.toggled, [DOCS]);
    assert.equal(current().nodeCtx, null);
    right(FILE);
    act(() => current().handleToggleFolderFiles());
    assert.deepEqual(calls.toggled, [DOCS], 'files have no files to toggle');
  });

  it('open file passes the original DirEntry and closes the menu', () => {
    const { calls, current, rightClick: right } = mount([note]);
    right(FILE);
    act(() => current().handleOpenFile());
    assert.deepEqual(calls.opened, [note]);
    assert.equal(current().nodeCtx, null);
  });

  it('open file is a no-op for a directory node', () => {
    const { calls, current, rightClick: right } = mount([note]);
    right();
    act(() => current().handleOpenFile());
    assert.equal(calls.opened.length, 0);
    assert.notEqual(current().nodeCtx, null, 'an inapplicable action leaves the menu open');
  });

  it('open with the default app targets files only and reports a failure', async () => {
    const { calls, current, flush, rightClick: right } = mount();
    right();
    act(() => current().handleOpenWithDefaultApp());
    await flush();
    assert.deepEqual(ipcCalls, [], 'a directory has no OS handler to open it with');

    right(FILE);
    act(() => current().handleOpenWithDefaultApp());
    await flush();
    assert.deepEqual(ipcCalls, [{ method: 'openNative', args: [NOTE] }]);
    assert.equal(current().nodeCtx, null);

    ipcFails = true;
    right(FILE);
    act(() => current().handleOpenWithDefaultApp());
    await flush();
    assert.deepEqual(calls.notices, ['open failed']);
  });
});
