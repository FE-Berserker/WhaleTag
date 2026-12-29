/**
 * Co-located tests for the properties-tray pieces extracted from
 * `FileList.tsx` into `file-list/FileListTray.tsx` (P2 FileList split):
 * which perspectives the tray applies to, the floating button that re-opens
 * a closed tray, and the pass-through to `PropertiesTray` (replaced by a
 * probe at the module boundary) with its close / resize dispatches, against
 * the real settings reducer.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { combineReducers, createStore } from 'redux';
import { Provider } from 'react-redux';
import type { TFunction } from 'i18next';

import settingsReducer, { initialState, setTrayVisible } from '-/reducers/settings';
import type { DirEntry } from '../../../shared/ipc-types';
import type { ViewMode } from '../../../shared/whale-meta';
import { createModuleInjector } from '../../test-support/module-cache';

type TrayModule = typeof import('./FileListTray');

type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);
let FileListTray: TrayModule['default'];
let CompactFileListTray: TrayModule['CompactFileListTray'];
let FileListTrayRevealButton: TrayModule['FileListTrayRevealButton'];
let trayAppliesToView: TrayModule['trayAppliesToView'];

/** What the tray handed to `PropertiesTray` on its last render. */
interface TrayProps {
  entries: DirEntry[];
  thumbCache: Map<string, string>;
  readOnly: boolean;
  width: number;
  maxWidth?: number;
  onClose: () => void;
  onWidthChange: (width: number) => void;
  onOpen: (entry: DirEntry) => void;
  onDelete: (entry: DirEntry) => Promise<void>;
  onError: (message: string) => void;
}
let trayProps: TrayProps | null = null;

function PropertiesTrayProbe(props: TrayProps) {
  trayProps = props;
  return <div data-testid="properties-tray" />;
}

// The components only need a translator that echoes the key.
const t = ((key: string) => key) as unknown as TFunction;

function entry(name: string): DirEntry {
  return {
    name,
    path: `/root/${name}`,
    isFile: true,
    isDirectory: false,
    size: 0,
    modified: '1970-01-01T00:00:00.000Z',
    extension: 'txt',
  };
}
const A = entry('a.txt');
const B = entry('b.txt');

function mountStore(overrides: Partial<typeof initialState> = {}) {
  return createStore(combineReducers({ settings: settingsReducer }), {
    settings: { ...initialState, ...overrides },
  });
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, fireEvent, render, waitFor } = await import(
    '@testing-library/react'
  ));
  inject('-/components/PropertiesTray', {
    __esModule: true,
    default: PropertiesTrayProbe,
  });
  inject('react-i18next', { useTranslation: () => ({ t }) });
  // Load the tray against the probe, even if another test file already
  // required it with the real component.
  delete require_.cache[require_.resolve('./FileListTray')];
  const trayModule = require_('./FileListTray') as TrayModule;
  ({ FileListTrayRevealButton, CompactFileListTray, trayAppliesToView } = trayModule);
  FileListTray = trayModule.default;
});
afterEach(() => {
  cleanup();
  trayProps = null;
});
after(() => {
  restore();
  cleanupDom?.();
});

describe('trayAppliesToView', () => {
  it('covers exactly the perspectives that show file rows', () => {
    const withRows: ViewMode[] = ['list', 'grid', 'gallery'];
    const withoutRows: ViewMode[] = [
      'task',
      'calendar',
      'mapique',
      'folderviz',
      'tagcloud',
      'mindmap',
      'knowledge-graph',
      'workbench',
    ];
    for (const mode of withRows) {
      assert.equal(trayAppliesToView(mode), true, mode);
    }
    for (const mode of withoutRows) {
      assert.equal(trayAppliesToView(mode), false, mode);
    }
  });
});

describe('FileListTrayRevealButton', () => {
  it('re-opens a closed tray', () => {
    const store = mountStore({ trayVisible: false });
    const view = render(
      <Provider store={store}>
        <FileListTrayRevealButton t={t} />
      </Provider>
    );
    fireEvent.click(view.getByRole('button'));
    assert.equal(store.getState().settings.trayVisible, true);
  });
});

describe('FileListTray', () => {
  it('hands the selection to the properties tray and dispatches its close / resize', () => {
    const store = mountStore({ trayVisible: true, trayWidth: 300 });
    const thumbCache = new Map<string, string>();
    const selected = [A, B];
    const opened: DirEntry[] = [];
    const notices: string[] = [];
    const onDelete = async () => undefined;

    const view = render(
      <Provider store={store}>
        <FileListTray
          selectedEntries={selected}
          thumbCache={thumbCache}
          readOnly
          width={300}
          maxWidth={430}
          handleOpen={(openedEntry) => opened.push(openedEntry)}
          onDelete={onDelete}
          showNotice={(text) => notices.push(text)}
        />
      </Provider>
    );
    assert.ok(view.getByTestId('properties-tray'));
    const props = trayProps;
    assert.ok(props, 'PropertiesTray was rendered');
    assert.equal(props.entries, selected);
    assert.equal(props.thumbCache, thumbCache);
    assert.equal(props.readOnly, true);
    assert.equal(props.width, 300);
    assert.equal(props.maxWidth, 430);
    assert.equal(props.onDelete, onDelete);

    act(() => props.onWidthChange(420));
    assert.equal(store.getState().settings.trayWidth, 420);
    act(() => props.onClose());
    assert.equal(store.getState().settings.trayVisible, false);

    props.onOpen(A);
    assert.deepEqual(opened, [A]);
    props.onError('msg');
    assert.deepEqual(notices, ['msg']);
  });
});

describe('CompactFileListTray', () => {
  it('opens on demand and keeps shortcuts and visibility changes local to the drawer', async () => {
    const store = mountStore({ trayVisible: true, trayWidth: 410 });
    const parentKeys: string[] = [];
    const selected = [A, B];
    const view = render(
      <Provider store={store}>
        <div onKeyDown={(event) => parentKeys.push(event.key)}>
          <CompactFileListTray
            selectedEntries={selected}
            thumbCache={new Map()}
            readOnly
            width={410}
            handleOpen={() => undefined}
            onDelete={async () => undefined}
            showNotice={() => undefined}
          />
        </div>
      </Provider>
    );
    assert.ok(view.queryByRole('dialog') === null);
    const reveal = view.getByRole('button', { name: 'showProperties' });
    fireEvent.keyDown(reveal, { key: 'Enter' });
    fireEvent.click(reveal);
    const dialog = await view.findByRole('dialog', { name: 'fileProperties' });
    assert.equal(trayProps?.entries, selected);
    for (const key of ['Delete', 'F2', 'ArrowDown', 'Escape']) {
      fireEvent.keyDown(dialog, { key });
    }
    await waitFor(() => assert.ok(view.queryByTestId('properties-tray') === null));
    assert.deepEqual(parentKeys, []);
    assert.equal(store.getState().settings.trayVisible, true);
    act(() => { store.dispatch(setTrayVisible(false)); });
    fireEvent.click(reveal);
    await view.findByRole('dialog');
    assert.equal(store.getState().settings.trayVisible, false);
    act(() => trayProps?.onClose());
    await waitFor(() => assert.ok(view.queryByTestId('properties-tray') === null));
    assert.equal(store.getState().settings.trayVisible, false);
    assert.equal(store.getState().settings.trayWidth, 410);
  });
});
