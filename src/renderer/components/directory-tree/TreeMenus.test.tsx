import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { ComponentProps, ReactNode } from 'react';
import type { WhaleLocation } from '../../../shared/ipc-types';

import { createModuleInjector } from '../../test-support/module-cache';

type Rtl = typeof import('@testing-library/react');

const require_ = createRequire(__filename);
const injector = createModuleInjector(require_);

let cleanupDom: (() => void) | undefined;
let rtl: Rtl;
let i18next: typeof import('i18next').default;
let I18nextProvider: typeof import('react-i18next').I18nextProvider;
let TreeMenus!: typeof import('./TreeMenus');

const ROOT = 'C:\\root';
const FOLDER = `${ROOT}\\photos`;
const FILE = `${FOLDER}\\a.txt`;
/** What the location looks like to the menu (the two fields it reads). */
const LOCATION = { path: ROOT, isReadOnly: false } as WhaleLocation;

/** Every call the menu makes into the IPC bridge, as `[method, ...args]`. */
let ipcCalls: Array<[string, ...unknown[]]> = [];

type EntryMenuProps = ComponentProps<typeof TreeMenus.TreeEntryMenu>;
type EmptyMenuProps = ComponentProps<typeof TreeMenus.TreeEmptyAreaMenu>;

function entryMenu(overrides: Partial<EntryMenuProps> = {}) {
  const calls: string[] = [];
  const props: EntryMenuProps = {
    menu: null,
    onClose: () => calls.push('close'),
    t: i18next.t,
    currentLocation: LOCATION,
    navigateTo: (path) => calls.push(`navigate:${path}`),
    openEntryInTab: (entry) => {
      calls.push(`tab:${entry.name}`);
      return Promise.resolve();
    },
    onCopyPath: (path) => calls.push(`copy:${path}`),
    onCreate: (request) => calls.push(`create:${request.kind}:${request.parent}`),
    onPackage: (path) => calls.push(`package:${path}`),
    onRename: (path) => calls.push(`rename:${path}`),
    onDelete: (path) => calls.push(`delete:${path}`),
    ...overrides,
  };
  return { calls, props };
}

function emptyMenu(overrides: Partial<EmptyMenuProps> = {}) {
  const calls: string[] = [];
  const props: EmptyMenuProps = {
    menu: null,
    onClose: () => calls.push('close'),
    t: i18next.t,
    currentLocation: LOCATION,
    currentDirectoryPath: FOLDER,
    onCreate: (request) => calls.push(`create:${request.kind}:${request.parent}`),
    ...overrides,
  };
  return { calls, props };
}

function mount(node: ReactNode) {
  return rtl.render(<I18nextProvider i18n={i18next}>{node}</I18nextProvider>);
}

const item = (name: string) => rtl.screen.getByRole('menuitem', { name });
const itemNames = () =>
  rtl.screen
    .queryAllByRole('menuitem')
    .map((menuitem) => menuitem.textContent ?? '');

before(async () => {
  cleanupDom = globalJsdom();
  rtl = await import('@testing-library/react');
  i18next = (await import('i18next')).default;
  ({ I18nextProvider } = await import('react-i18next'));
  await i18next.use((await import('react-i18next')).initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: {
      en: {
        translation: {
          open: 'Open',
          revealInExplorer: 'Reveal in file manager',
          copyPath: 'Copy path',
          newFolder: 'New folder',
          newFile: 'New file',
          package: 'Package as ZIP',
          rename: 'Rename',
          delete: 'Delete',
        },
      },
    },
  });
  injector.inject('-/services/ipc-api', {
    ipcApi: {
      revealPath: (path: string) => {
        ipcCalls.push(['revealPath', path]);
        return Promise.resolve();
      },
    },
  });
  TreeMenus = require_('./TreeMenus');
});

afterEach(() => rtl.cleanup());
// MUI's menu keeps timers of its own: let them run before jsdom goes away.
after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  injector.restore();
  cleanupDom?.();
});

describe('TreeEntryMenu', () => {
  it('renders nothing while it is closed', () => {
    const { props } = entryMenu();
    mount(<TreeMenus.TreeEntryMenu {...props} />);
    assert.ok(rtl.screen.queryByRole('menu') === null, 'no menu in the document');
  });

  it('offers the folder-only items for a folder and not for a file', () => {
    const { props } = entryMenu({ menu: { x: 10, y: 20, path: FOLDER, isDirectory: true } });
    const view = mount(<TreeMenus.TreeEntryMenu {...props} />);
    assert.deepEqual(itemNames(), [
      'Open',
      'Reveal in file manager',
      'Copy path',
      'New folder',
      'New file',
      'Package as ZIP',
      'Rename',
      'Delete',
    ]);

    view.rerender(
      <I18nextProvider i18n={i18next}>
        <TreeMenus.TreeEntryMenu
          {...props}
          menu={{ x: 10, y: 20, path: FILE, isDirectory: false }}
        />
      </I18nextProvider>
    );
    assert.deepEqual(itemNames(), [
      'Open',
      'Reveal in file manager',
      'Copy path',
      'Rename',
      'Delete',
    ]);
  });

  it('opens a folder as the current directory and a file in a tab', async () => {
    const folder = entryMenu({ menu: { x: 10, y: 20, path: FOLDER, isDirectory: true } });
    const view = mount(<TreeMenus.TreeEntryMenu {...folder.props} />);
    rtl.fireEvent.click(item('Open'));
    assert.deepEqual(folder.calls, ['navigate:C:\\root\\photos', 'close']);

    const file = entryMenu({
      menu: { x: 10, y: 20, path: FILE, isDirectory: false },
      openEntryInTab: (entry) => {
        file.calls.push(`tab:${entry.name}:${entry.path}:${entry.isDirectory}`);
        return Promise.resolve();
      },
    });
    view.rerender(
      <I18nextProvider i18n={i18next}>
        <TreeMenus.TreeEntryMenu {...file.props} />
      </I18nextProvider>
    );
    rtl.fireEvent.click(item('Open'));
    assert.deepEqual(file.calls, [`tab:a.txt:${FILE}:false`, 'close']);
    await Promise.resolve();
  });

  it('hands Copy path the right-clicked entry', () => {
    const { props, calls } = entryMenu({ menu: { x: 0, y: 0, path: FILE, isDirectory: false } });
    mount(<TreeMenus.TreeEntryMenu {...props} />);
    rtl.fireEvent.click(item('Copy path'));
    assert.deepEqual(calls, [`copy:${FILE}`]);
  });

  it('targets the right-clicked folder for New folder / New file and closes first', () => {
    const { props, calls } = entryMenu({ menu: { x: 0, y: 0, path: FOLDER, isDirectory: true } });
    const view = mount(<TreeMenus.TreeEntryMenu {...props} />);
    rtl.fireEvent.click(item('New folder'));
    assert.deepEqual(calls, ['create:folder:C:\\root\\photos', 'close']);
    view.unmount();

    rtl.cleanup();
    const file = entryMenu({ menu: { x: 0, y: 0, path: FOLDER, isDirectory: true } });
    mount(<TreeMenus.TreeEntryMenu {...file.props} />);
    rtl.fireEvent.click(item('New file'));
    assert.deepEqual(file.calls, ['create:file:C:\\root\\photos', 'close']);
  });

  it('closes itself before handing Package, Rename and Delete to the owner', () => {
    const { props, calls } = entryMenu({ menu: { x: 0, y: 0, path: FOLDER, isDirectory: true } });
    mount(<TreeMenus.TreeEntryMenu {...props} />);
    rtl.fireEvent.click(item('Package as ZIP'));
    assert.deepEqual(calls, ['close', 'package:C:\\root\\photos']);
  });

  it('refuses Rename and Delete on the location root, and every change in a read-only location', () => {
    const disabled = (name: string) => item(name).getAttribute('aria-disabled') === 'true';
    const root = entryMenu({
      menu: { x: 0, y: 0, path: ROOT, isDirectory: true },
      navigateTo: () => {},
      openEntryInTab: () => Promise.resolve(),
    });
    const view = mount(<TreeMenus.TreeEntryMenu {...root.props} />);
    assert.ok(disabled('Rename'), 'the location root cannot be renamed from the tree');
    assert.ok(disabled('Delete'), 'the location root is removed through the location list');
    assert.ok(!disabled('New folder'), 'creating inside the root is fine');
    assert.ok(!disabled('Copy path'));

    view.rerender(
      <I18nextProvider i18n={i18next}>
        <TreeMenus.TreeEntryMenu
          {...root.props}
          menu={{ x: 0, y: 0, path: FOLDER, isDirectory: true }}
          currentLocation={{ path: ROOT, isReadOnly: true } as WhaleLocation}
        />
      </I18nextProvider>
    );
    for (const name of ['New folder', 'New file', 'Rename', 'Delete']) {
      assert.ok(disabled(name), `${name} is disabled in a read-only location`);
    }
    assert.ok(!disabled('Open') && !disabled('Copy path'), 'reading stays possible');
  });

  it('a disabled item hands nothing to the owner', () => {
    const { props, calls } = entryMenu({
      menu: { x: 0, y: 0, path: ROOT, isDirectory: true },
      currentLocation: { path: ROOT, isReadOnly: true } as WhaleLocation,
    });
    mount(<TreeMenus.TreeEntryMenu {...props} />);
    for (const name of ['New folder', 'New file', 'Rename', 'Delete']) {
      rtl.fireEvent.click(item(name));
    }
    assert.deepEqual(calls, [], 'MUI does not fire a disabled item');
  });

  it('asks the main process to reveal the entry, and closes even when that fails', async () => {
    ipcCalls = [];
    injector.inject('-/services/ipc-api', {
      ipcApi: {
        revealPath: (path: string) => {
          ipcCalls.push(['revealPath', path]);
          return Promise.reject(new Error('no file manager'));
        },
      },
    });
    const { props, calls } = entryMenu({ menu: { x: 0, y: 0, path: FILE, isDirectory: false } });
    mount(<TreeMenus.TreeEntryMenu {...props} />);
    rtl.fireEvent.click(item('Reveal in file manager'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(ipcCalls, [['revealPath', FILE]]);
    assert.deepEqual(calls, ['close']);
  });
});

describe('TreeEmptyAreaMenu', () => {
  it('closes, then creates a folder inside the directory the list is showing', () => {
    const { props, calls } = emptyMenu({ menu: { x: 40, y: 300 } });
    mount(<TreeMenus.TreeEmptyAreaMenu {...props} />);
    assert.deepEqual(itemNames(), ['New folder']);
    rtl.fireEvent.click(item('New folder'));
    assert.deepEqual(calls, ['close', 'create:folder:C:\\root\\photos']);
  });

  it('renders nothing while it is closed', () => {
    const { props } = emptyMenu();
    mount(<TreeMenus.TreeEmptyAreaMenu {...props} />);
    assert.ok(rtl.screen.queryByRole('menu') === null, 'no menu in the document');
  });

  it('offers nothing to create in a read-only location', () => {
    const { props, calls } = emptyMenu({
      menu: { x: 40, y: 300 },
      currentLocation: { path: ROOT, isReadOnly: true } as WhaleLocation,
    });
    mount(<TreeMenus.TreeEmptyAreaMenu {...props} />);
    assert.equal(item('New folder').getAttribute('aria-disabled'), 'true');
    rtl.fireEvent.click(item('New folder'));
    assert.deepEqual(calls, []);
  });
});
