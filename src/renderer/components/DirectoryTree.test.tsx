import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { CSSProperties, ReactNode } from 'react';
import type { DirEntry } from '../../shared/ipc-types';

type Rtl = typeof import('@testing-library/react');
type DirChangedEvent = { rootPath: string; paths: string[] };

const require_ = createRequire(__filename);
const savedCache = new Map<string, NodeJS.Module | undefined>();
let cleanupDom: (() => void) | undefined;
let rtl: Rtl;
let DirectoryTree!: typeof import('./DirectoryTree').default;
let RefreshProvider!: typeof import('../hooks/DirectoryTreeRefreshContextProvider').DirectoryTreeRefreshContextProvider;
let useDirectoryTreeRefresh!: typeof import('../hooks/DirectoryTreeRefreshContextProvider').useDirectoryTreeRefresh;
type DirectoryTreeRefreshContextValue = ReturnType<
  typeof import('../hooks/DirectoryTreeRefreshContextProvider').useDirectoryTreeRefresh
>;
/** The provider's `refreshTree` bridge, captured from inside the wrapper. */
let refreshApi: DirectoryTreeRefreshContextValue | undefined;

// An in-memory folder tree. Keys are spelled the way the main process spells
// entry paths on Windows (native separators), which is what the tree caches.
const ROOT = 'C:\\root';
const A = `${ROOT}\\a`;
let folders: Map<string, DirEntry[]>;
/** Every `listDirectory` call, in order. */
let calls: string[] = [];
/** When set, `listDirectory` delegates here (deferred / failing reads). */
let listDirectoryImpl: ((dirPath: string) => Promise<DirEntry[]>) | null = null;
let dirChangedListeners: Array<(ev: DirChangedEvent) => void> = [];
/** Every `navigateTo` the tree asked for. */
let navigations: string[] = [];
/** The folder the main file list is showing (the tree follows it on rename/delete). */
let currentDirPath = ROOT;
/**
 * Every call the tree makes besides listing, in order — `[method, ...args]`,
 * across `ipcApi`, the IO-actions context and the list's refresh.
 */
let ioCalls: Array<[string, ...string[]]> = [];
let parentOf: (dirPath: string) => string;
let nameOf: (dirPath: string) => string;

function injectMock(moduleName: string, exports: unknown): void {
  const modulePath = require_.resolve(moduleName);
  if (!savedCache.has(modulePath)) savedCache.set(modulePath, require_.cache[modulePath]);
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

function stamp(): string {
  return '2026-01-01T00:00:00.000Z';
}

function dir(parent: string, name: string): DirEntry {
  return {
    name,
    path: `${parent}\\${name}`,
    isDirectory: true,
    isFile: false,
    size: 0,
    modified: stamp(),
    extension: '',
  };
}

function file(parent: string, name: string): DirEntry {
  return {
    name,
    path: `${parent}\\${name}`,
    isDirectory: false,
    isFile: true,
    size: 1,
    modified: stamp(),
    extension: 'txt',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function resetFixtures(): void {
  folders = new Map([
    [ROOT, [dir(ROOT, 'a'), file(ROOT, 'r.txt')]],
    [A, [file(A, 'a.txt')]],
  ]);
  calls = [];
  listDirectoryImpl = null;
  dirChangedListeners = [];
  navigations = [];
  currentDirPath = ROOT;
  ioCalls = [];
}

/** Apply a rename to the fixture tree: the folder's own key and its row in the parent. */
function moveFixture(from: string, to: string): void {
  const kids = folders.get(from);
  folders.delete(from);
  if (kids) folders.set(to, kids);
  const parent = parentOf(from);
  folders.set(
    parent,
    (folders.get(parent) ?? []).map((e) => (e.path === from ? dir(parent, nameOf(to)) : e))
  );
}

/** Apply a delete to the fixture tree: the folder's own key and its row in the parent. */
function removeFixture(target: string): void {
  folders.delete(target);
  const parent = parentOf(target);
  folders.set(
    parent,
    (folders.get(parent) ?? []).filter((e) => e.path !== target)
  );
}

/**
 * Stand-in for react-window's `List`: jsdom has no layout, so the real
 * virtualizer would mount zero rows. This renders every row through the
 * component's own `rowComponent` / `rowProps` contract (v2 API), which is the
 * only part of it the tree depends on. Virtualization itself is not under test.
 */
function FakeList({
  rowCount,
  rowHeight,
  rowComponent: Row,
  rowProps,
  style,
}: {
  rowCount: number;
  rowHeight: number;
  rowComponent: React.ComponentType<Record<string, unknown>>;
  rowProps?: Record<string, unknown>;
  style?: CSSProperties;
}) {
  return (
    <div style={style}>
      {Array.from({ length: rowCount }, (_, index) => (
        <Row
          key={index}
          index={index}
          style={{
            position: 'absolute',
            top: index * rowHeight,
            height: rowHeight,
            left: 0,
            right: 0,
          }}
          {...rowProps}
        />
      ))}
    </div>
  );
}

before(() => {
  // jsdom first, react-dom after (see AGENTS.md: a static import would load
  // react-dom before the DOM exists and pick its legacy event branch).
  cleanupDom = globalJsdom();
  injectMock('-/services/ipc-api', {
    ipcApi: {
      directorySnapshot: async (dirPath: string) => {
        calls.push(dirPath);
        return JSON.stringify(listDirectoryImpl
          ? await listDirectoryImpl(dirPath)
          : folders.get(dirPath) ?? []);
      },
      onDirChanged: (cb: (ev: DirChangedEvent) => void) => {
        dirChangedListeners.push(cb);
        return () => {
          dirChangedListeners = dirChangedListeners.filter((l) => l !== cb);
        };
      },
      startFileDrag: () => undefined,
      parentDir: (dirPath: string) => {
        ioCalls.push(['parentDir', dirPath]);
        return Promise.resolve(parentOf(dirPath));
      },
      // Delete confirm wording asks whether the volume has a Recycle Bin.
      trashAvailable: async () => true,
      rename: async (from: string, to: string) => {
        ioCalls.push(['rename', from, to]);
        moveFixture(from, to);
      },
      zipDirectory: async (dirPath: string) => {
        ioCalls.push(['zipDirectory', dirPath]);
        // What the main process leaves behind: `<dir>.zip` next to the folder.
        const parent = parentOf(dirPath);
        folders.set(parent, [
          ...(folders.get(parent) ?? []),
          file(parent, `${nameOf(dirPath)}.zip`),
        ]);
      },
    },
  });
  injectMock('-/services/allowed-roots', {
    waitForAllowedRoots: async () => undefined,
  });
  injectMock('-/hooks/CurrentLocationContextProvider', {
    useCurrentLocationContext: () => ({
      currentLocation: { id: 'L1', name: 'Root', path: ROOT },
      currentDirectoryPath: currentDirPath,
      navigateTo: (dirPath: string) => {
        navigations.push(dirPath);
        // The real store switches the current directory at once, so the
        // tree's next render must already see the new one.
        currentDirPath = dirPath;
      },
    }),
  });
  injectMock('-/hooks/DirectoryContentContextProvider', {
    useDirectoryUI: () => ({
      refresh: async () => {
        ioCalls.push(['refresh']);
      },
    }),
  });
  injectMock('-/hooks/IOActionsContextProvider', {
    useIOActionsContext: () => ({
      createFolder: async () => undefined,
      createFile: async () => undefined,
      deleteEntry: async (target: string) => {
        ioCalls.push(['deleteEntry', target]);
        removeFixture(target);
      },
    }),
  });
  injectMock('-/hooks/ExtensionContextProvider', {
    useExtensionActions: () => ({
      openEntryInTab: async () => undefined,
    }),
    useExtensionHasActiveView: () => false,
  });
  injectMock('-/components/ConfirmDialogProvider', {
    useConfirm: () => async () => true,
  });
  injectMock('react-redux', {
    useSelector: (selector: (s: unknown) => unknown) =>
      selector({ settings: { showHiddenFiles: false, deleteToTrash: true } }),
  });
  injectMock('react-i18next', {
    useTranslation: () => ({ t: (key: string) => key }),
  });
  injectMock('react-window', { List: FakeList });
  const pathUtil = require_('../services/path-util') as typeof import('../services/path-util');
  parentOf = pathUtil.parentDir;
  nameOf = pathUtil.basename;
  DirectoryTree = (require_('./DirectoryTree') as typeof import('./DirectoryTree')).default;
  const refresh = require_('../hooks/DirectoryTreeRefreshContextProvider') as typeof import('../hooks/DirectoryTreeRefreshContextProvider');
  RefreshProvider = refresh.DirectoryTreeRefreshContextProvider;
  useDirectoryTreeRefresh = refresh.useDirectoryTreeRefresh;
  return import('@testing-library/react').then((mod) => {
    rtl = mod;
    resetFixtures();
  });
});

afterEach(() => {
  rtl.cleanup();
  refreshApi = undefined;
  resetFixtures();
});

after(() => {
  cleanupDom?.();
  for (const [modulePath, original] of savedCache) {
    if (original) require_.cache[modulePath] = original;
    else delete require_.cache[modulePath];
  }
  delete require_.cache[require_.resolve('./DirectoryTree')];
});

function Capture() {
  refreshApi = useDirectoryTreeRefresh();
  return null;
}

/** The REAL refresh provider around the REAL tree: the whole `refreshTree`
 *  path (provider → registered callback → model → rows) is under test. */
function Wrapper({ children }: { children?: ReactNode }) {
  return (
    <RefreshProvider>
      <Capture />
      {children}
    </RefreshProvider>
  );
}

function mount() {
  return rtl.render(<DirectoryTree />, { wrapper: Wrapper });
}

const settle = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** One macrotask tick inside act(): lets the model's awaits issue their IPC. */
const flush = (): Promise<void> =>
  rtl.act(async () => {
    await settle(0);
  }) as unknown as Promise<void>;

/** The names of every rendered row, top to bottom (folders and files). */
function rows(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('[data-tree-row]')).map(
    (el) => el.textContent?.trim() ?? ''
  );
}

function rowByName(container: HTMLElement, name: string): HTMLElement {
  const el = Array.from(container.querySelectorAll<HTMLElement>('[data-tree-row]')).find(
    (row) => row.textContent?.trim() === name
  );
  assert.ok(el, `the tree must render a row for ${name}`);
  return el;
}

function listed(dirPath: string): number {
  return calls.filter((p) => p === dirPath).length;
}

function emit(ev: DirChangedEvent): void {
  rtl.act(() => {
    for (const listener of [...dirChangedListeners]) listener(ev);
  });
}

const SPINNER = '[role="progressbar"], .MuiCircularProgress-root';

/**
 * Right-click a row and pick the context-menu item labelled `label` (the
 * i18n key: `t` is mocked to return it). MUI renders the menu through a
 * portal, so it is looked up in `document.body`, and it mounts a tick after
 * the click.
 */
async function pickMenuItem(container: HTMLElement, rowName: string, label: string): Promise<void> {
  rtl.fireEvent.contextMenu(rowByName(container, rowName), { clientX: 10, clientY: 10 });
  const item = await rtl.waitFor(() => {
    const found = Array.from(
      document.body.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')
    ).find((el) => el.textContent?.trim() === label);
    assert.ok(found, `the context menu must offer ${label}`);
    return found;
  });
  rtl.fireEvent.click(item);
}

/** The text field of the one open dialog (prompt dialogs render through a portal too). */
function dialogInput(): HTMLInputElement {
  const field = document.body.querySelector<HTMLInputElement>('[role="dialog"] input');
  assert.ok(field, 'a prompt dialog must be open');
  return field;
}

describe('DirectoryTree (component + tree model + refresh provider)', () => {
  it('renders the location, its folders and its files after the first listing', async () => {
    const view = mount();
    await flush();

    assert.deepEqual(rows(view.container), ['Root', 'a', 'r.txt']);
    assert.equal(listed(ROOT), 1, 'the location root is listed once');
    assert.equal(navigations.length, 0, 'mounting must not navigate');
  });

  it('shows a file created elsewhere as soon as the list asks the tree to re-read the folder', async () => {
    const view = mount();
    await flush();

    // What createFile / importExternalFiles / packaging do after their IPC:
    // tell the tree the parent changed, then refresh the list.
    folders.set(ROOT, [...(folders.get(ROOT) ?? []), file(ROOT, 'new.txt')]);
    rtl.act(() => {
      refreshApi?.refreshTree(ROOT);
    });
    await flush();
    assert.ok(rows(view.container).includes('new.txt'));
    assert.equal(listed(ROOT), 2);

    // The blanket form used by the toolbar / context-menu Refresh button.
    folders.set(ROOT, [...(folders.get(ROOT) ?? []), file(ROOT, 'later.txt')]);
    rtl.act(() => {
      refreshApi?.refreshTree();
    });
    await flush();
    assert.ok(rows(view.container).includes('later.txt'));
    assert.equal(listed(ROOT), 3);
  });

  it('expands a folder on click, navigates into it and lists it exactly once', async () => {
    const view = mount();
    await flush();

    rtl.fireEvent.click(rowByName(view.container, 'a'));
    await flush();

    assert.deepEqual(navigations, [A]);
    assert.deepEqual(rows(view.container), ['Root', 'a', 'a.txt', 'r.txt']);
    assert.equal(listed(A), 1);
  });

  it('picks up an external change under an expanded folder (watcher path with mixed separators)', async () => {
    const view = mount();
    await flush();
    rtl.fireEvent.click(rowByName(view.container, 'a'));
    await flush();
    assert.equal(listed(A), 1);

    folders.set(A, [...(folders.get(A) ?? []), file(A, 'ext.txt')]);
    // Exactly what the main process broadcasts on Windows: the location root
    // in its native spelling plus a forward-slash relative path.
    emit({ rootPath: ROOT, paths: ['a/ext.txt'] });
    // Wait for the debounced re-read itself: a fixed 450 ms left 150 ms of
    // slack around the 300 ms debounce and turned into a false failure on a
    // loaded runner.
    await rtl.waitFor(() => assert.equal(listed(A), 2));
    // ...and the rest of the debounce window passes without a further read.
    await rtl.act(async () => {
      await settle(350);
    });

    assert.ok(rows(view.container).includes('ext.txt'), 'the new file is a row');
    assert.equal(listed(A), 2, 'only the folder that changed is re-read, once');
    assert.equal(listed(ROOT), 1, 'the root listing is untouched');
  });

  it('deleting the folder the list is standing in moves up first, then deletes and reloads the parent', async () => {
    currentDirPath = A;
    const view = mount();
    await flush();
    // The reveal chain has already expanded and listed the folder we stand in.
    assert.deepEqual(rows(view.container), ['Root', 'a', 'a.txt', 'r.txt']);

    await pickMenuItem(view.container, 'a', 'delete');
    await rtl.waitFor(() => assert.equal(listed(ROOT), 2, 'the parent is re-read to drop the row'));

    // Up BEFORE the delete: the file list must not be left on a path that is
    // about to disappear.
    assert.deepEqual(ioCalls, [
      ['parentDir', A],
      ['deleteEntry', A],
    ]);
    assert.deepEqual(navigations, [ROOT]);
    assert.deepEqual(rows(view.container), ['Root', 'r.txt']);
  });

  it('renaming the folder the list is standing in follows it to the new path', async () => {
    currentDirPath = A;
    const view = mount();
    await flush();
    assert.deepEqual(rows(view.container), ['Root', 'a', 'a.txt', 'r.txt']);

    await pickMenuItem(view.container, 'a', 'rename');
    await rtl.waitFor(() => assert.ok(document.querySelector('[role="dialog"]')));
    const input = dialogInput();
    assert.equal(input.value, 'a', 'the prompt starts from the current name');
    rtl.fireEvent.change(input, { target: { value: 'b' } });
    rtl.fireEvent.keyDown(input, { key: 'Enter' });
    const renamed = `${ROOT}\\b`;
    await rtl.waitFor(() =>
      assert.equal(listed(ROOT), 2, 'the parent is re-read to show the new name')
    );

    assert.deepEqual(ioCalls, [
      ['parentDir', A],
      ['rename', A, renamed],
    ]);
    // The list follows the folder it is standing in...
    assert.deepEqual(navigations, [renamed]);
    // ...the folder keeps its expansion, its own listing is re-read under the
    // new name, and the parent's fresh listing is the only other read.
    assert.deepEqual(rows(view.container), ['Root', 'b', 'a.txt', 'r.txt']);
    assert.equal(listed(renamed), 1);
    assert.equal(listed(ROOT), 2);
  });

  it('renaming a folder elsewhere neither navigates nor disturbs the folder on screen', async () => {
    folders.set(ROOT, [...(folders.get(ROOT) ?? []), dir(ROOT, 'z')]);
    folders.set(`${ROOT}\\z`, []);
    const view = mount();
    await flush();
    rtl.fireEvent.click(rowByName(view.container, 'a'));
    await flush();
    assert.deepEqual(navigations, [A]);

    await pickMenuItem(view.container, 'z', 'rename');
    await rtl.waitFor(() => assert.ok(document.querySelector('[role="dialog"]')));
    const input = dialogInput();
    rtl.fireEvent.change(input, { target: { value: 'y' } });
    rtl.fireEvent.keyDown(input, { key: 'Enter' });
    await rtl.waitFor(() => assert.ok(rows(view.container).includes('y')));

    assert.deepEqual(navigations, [A], 'standing in "a", a rename of "z" must not navigate');
    assert.deepEqual(rows(view.container), ['Root', 'a', 'a.txt', 'y', 'r.txt']);
    assert.equal(listed(A), 1, 'the open folder is not re-read');
  });

  it('packaging a folder re-reads its parent and refreshes the list, without navigating', async () => {
    const view = mount();
    await flush();
    assert.deepEqual(rows(view.container), ['Root', 'a', 'r.txt']);

    await pickMenuItem(view.container, 'a', 'package');
    await rtl.waitFor(() =>
      assert.equal(listed(ROOT), 2, 'the parent is re-read so the archive is a row at once')
    );

    assert.deepEqual(ioCalls, [
      ['zipDirectory', A],
      ['refresh'],
    ]);
    assert.deepEqual(rows(view.container), ['Root', 'a', 'a.zip', 'r.txt']);
    assert.deepEqual(navigations, []);
  });

  it('spins only until the first listing, never on a background re-read', async () => {
    const view = mount();
    await flush();
    const row = rowByName(view.container, 'a');

    // First load: no cached listing yet, so the chevron gives way to a spinner.
    rtl.fireEvent.click(row);
    assert.ok(row.querySelector(SPINNER), 'first load shows a spinner');

    await flush();
    assert.equal(row.querySelector(SPINNER), null, 'the chevron is back once listed');
    assert.ok(rows(view.container).includes('a.txt'));

    // Background re-read with the old listing still on screen: no spinner.
    const pending = deferred<DirEntry[]>();
    listDirectoryImpl = (dirPath) =>
      dirPath === A
        ? pending.promise
        : Promise.resolve([...(folders.get(dirPath) ?? [])]);
    rtl.act(() => {
      refreshApi?.refreshTree(A);
    });
    await flush();
    assert.equal(row.querySelector(SPINNER), null, 'a re-read must not flicker');
    assert.ok(rows(view.container).includes('a.txt'), 'cached rows stay visible');

    pending.resolve([...(folders.get(A) ?? [])]);
    await flush();
    assert.ok(rows(view.container).includes('a.txt'));
  });

  it('stops listening to the watcher and to refreshTree once unmounted', async () => {
    const view = mount();
    await flush();
    assert.equal(dirChangedListeners.length, 1, 'one subscription while mounted');
    const bridge = refreshApi;
    assert.ok(bridge);

    view.unmount();

    assert.equal(dirChangedListeners.length, 0);
    rtl.act(() => {
      bridge.refreshTree();
    });
    await flush();
    assert.equal(listed(ROOT), 1, 'no reads after unmount');
  });
});
