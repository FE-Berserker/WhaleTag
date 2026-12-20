/**
 * Co-located tests for the `settings.*` reads of the file list, extracted
 * from `FileList.tsx` into `file-list/useFileListSettings.ts` (P2 FileList
 * split), against the real settings reducer: the persisted defaults, the
 * values an older persisted store does not carry yet, and the callbacks that
 * write the appearance preferences back.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { combineReducers, createStore } from 'redux';
import { Provider } from 'react-redux';
import type { TFunction } from 'i18next';

import settingsReducer, {
  initialState,
  type SettingsState,
} from '-/reducers/settings';
import { DEFAULT_KEYBINDINGS } from '../../domain/keybindings';
import {
  useFileListSettings,
  type FileListSettings,
} from './useFileListSettings';

type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

// The hook only needs a translator that echoes the key.
const t = ((key: string) => key) as unknown as TFunction;

function Probe({ seen }: { seen: { current: FileListSettings | null } }) {
  seen.current = useFileListSettings(t);
  return null;
}

function mount(overrides: Partial<SettingsState> = {}) {
  const store = createStore(combineReducers({ settings: settingsReducer }), {
    settings: { ...initialState, ...overrides },
  });
  const seen = { current: null as FileListSettings | null };
  render(
    <Provider store={store}>
      <Probe seen={seen} />
    </Provider>
  );
  const current = () => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  return { store, current };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('useFileListSettings', () => {
  it('reads the persisted defaults', () => {
    const { current } = mount();
    const settings = current();
    assert.equal(settings.deleteToTrash, initialState.deleteToTrash);
    assert.equal(settings.mapProvider, initialState.mapProvider);
    assert.equal(settings.trayVisible, initialState.trayVisible);
    assert.equal(settings.trayWidth, initialState.trayWidth);
    assert.equal(settings.listRowDensity, 'normal');
    assert.equal(settings.rowHeight, 56);
    assert.equal(settings.listZebra, initialState.listZebra);
    assert.equal(settings.listDateFormat, initialState.listDateFormat);
    assert.equal(settings.galleryShowTags, initialState.galleryShowTags);
    assert.deepEqual(settings.keybindings, DEFAULT_KEYBINDINGS);
    assert.deepEqual(settings.columnLabels, {
      name: 'name',
      tags: 'tags',
      size: 'size',
      modified: 'modified',
    });
  });

  it('maps the row-density preset to a row height', () => {
    assert.equal(mount({ listRowDensity: 'compact' }).current().rowHeight, 32);
    assert.equal(mount({ listRowDensity: 'normal' }).current().rowHeight, 56);
    assert.equal(
      mount({ listRowDensity: 'comfortable' }).current().rowHeight,
      72
    );
  });

  it('fills the column defaults an older persisted store does not carry', () => {
    const { current } = mount({
      listColumnWidths: { name: 300 },
      listHiddenColumns: ['size'],
    });
    assert.deepEqual(current().columnWidths, { name: 300, size: 64, modified: 96 });
    assert.deepEqual(current().hiddenColumns, ['size']);
    assert.deepEqual(mount().current().columnWidths, {
      name: 240,
      size: 64,
      modified: 96,
    });
  });

  it('lays the persisted bindings over the defaults', () => {
    const { current } = mount({ keybindings: { F2: 'open' } });
    assert.equal(current().keybindings.F2, 'open');
    assert.equal(current().keybindings.ArrowUp, 'navigateUp');
  });

  it('writes the appearance preferences back through the store', () => {
    const { store, current } = mount({
      listZebra: false,
      listDateFormat: 'absolute',
      galleryShowTags: true,
    });
    act(() => current().onToggleListZebra());
    assert.equal(store.getState().settings.listZebra, true);
    act(() => current().onToggleListDateFormat());
    assert.equal(store.getState().settings.listDateFormat, 'relative');
    act(() => current().onToggleGalleryShowTags());
    assert.equal(store.getState().settings.galleryShowTags, false);
    act(() => current().handleChangeListRowDensity('compact'));
    assert.equal(store.getState().settings.listRowDensity, 'compact');
    assert.equal(current().rowHeight, 32);
  });

  it('clamps a committed column width and ignores an unknown column', () => {
    const { store, current } = mount();
    act(() => current().handleColumnWidth('name', 9999));
    act(() => current().handleColumnWidth('size', 1));
    act(() => current().handleColumnWidth('bogus', 10));
    const widths = store.getState().settings.listColumnWidths;
    assert.equal(widths?.name, 600);
    assert.equal(widths?.size, 48);
    assert.ok(widths && !('bogus' in widths), 'an unknown column is dropped');
    assert.deepEqual(current().columnWidths, { name: 600, size: 48, modified: 96 });
  });

  it('shows and hides a column', () => {
    const { store, current } = mount();
    act(() => current().handleToggleColumn('size'));
    assert.deepEqual(store.getState().settings.listHiddenColumns, ['size']);
    assert.deepEqual(current().hiddenColumns, ['size']);
    act(() => current().handleToggleColumn('size'));
    assert.deepEqual(store.getState().settings.listHiddenColumns, []);
  });
});
