/**
 * Co-located tests for the geo undo stack and the bulk set / clear extracted
 * from `MapiqueView.tsx` into `mapique/useGeoUndo.ts` (docs/19 P3-30):
 *
 * - every mutation records the previous coordinates before the parent's
 *   callback runs, and one `undo()` restores exactly that snapshot — or
 *   clears the entry when it had no coordinates;
 * - the stack is emptied on directory change, and only then: `undoStack` is
 *   re-memoised whenever its length changes, so an effect that depends on the
 *   object would wipe the stack right after every push (Undo did nothing);
 * - the bulk handlers pass the map-plane click through `fromDisplay`, skip
 *   everything outside edit mode or with nothing selected, and word the
 *   notice by the number of changed entries.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import i18next from 'i18next';

import type { DirEntry } from '../../../shared/ipc-types';
import type { MapiqueNotice } from './constants';
import { useGeoUndo, type GeoUndo, type GeoUndoParams } from './useGeoUndo';

type TestingLibrary = typeof import('@testing-library/react');
type ReactI18next = typeof import('react-i18next');
let I18nextProvider: ReactI18next['I18nextProvider'];
let initReactI18next: ReactI18next['initReactI18next'];
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

type SetCall = [DirEntry, number, number];

function entry(path: string): DirEntry {
  return {
    name: path.slice(path.lastIndexOf('/') + 1),
    path,
    isDirectory: false,
    isFile: true,
    size: 1,
    modified: '2026-01-01T00:00:00.000Z',
    extension: 'jpg',
  };
}

interface ProbeProps extends GeoUndoParams {
  seen: { geo: GeoUndo | null };
}

function Probe({ seen, ...params }: ProbeProps) {
  seen.geo = useGeoUndo(params);
  return null;
}

interface Mount {
  current: () => GeoUndo;
  rerender: (next: Partial<GeoUndoParams>) => void;
  setCalls: SetCall[];
  clearCalls: DirEntry[];
  notices: Array<MapiqueNotice | null>;
}

function mount(overrides: Partial<GeoUndoParams> = {}): Mount {
  const setCalls: SetCall[] = [];
  const clearCalls: DirEntry[] = [];
  const notices: Array<MapiqueNotice | null> = [];
  const seen: { geo: GeoUndo | null } = { geo: null };
  const base: GeoUndoParams = {
    geoByName: new Map(),
    onSetGeo: (...args) => {
      setCalls.push(args);
    },
    onClearGeo: (target) => {
      clearCalls.push(target);
    },
    currentDirectoryPath: '/photos',
    setNotice: (notice) => {
      notices.push(notice);
    },
    canEdit: true,
    selectedCount: 0,
    selectedEntries: [],
    // A visible shift, so a test can tell a converted click from a raw one.
    fromDisplay: (lat, lng) => ({ lat: lat + 100, lng: lng + 200 }),
  };
  const draw = (params: GeoUndoParams) => (
    <I18nextProvider i18n={i18next}>
      <Probe seen={seen} {...params} />
    </I18nextProvider>
  );
  const view = render(draw({ ...base, ...overrides }));
  return {
    current: () => {
      if (!seen.geo) throw new Error('hook not rendered');
      return seen.geo;
    },
    rerender: (next) => view.rerender(draw({ ...base, ...overrides, ...next })),
    setCalls,
    clearCalls,
    notices,
  };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ I18nextProvider, initReactI18next } = await import('react-i18next'));
  ({ act, cleanup, render } = await import('@testing-library/react'));
  await i18next.use(initReactI18next).init({
    resources: {
      en: {
        common: {
          mapiqueGeoUpdated: 'Location updated',
          mapiqueGeoUpdatedMulti: 'Updated {{count}} files',
        },
      },
    },
    lng: 'en',
    fallbackLng: 'en',
    defaultNS: 'common',
    ns: ['common'],
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
  });
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('useGeoUndo', () => {
  it('forwards the mutation and restores the previous coordinates on undo', () => {
    const a = entry('/photos/a.jpg');
    const m = mount({ geoByName: new Map([[a.path, { lat: 1, lng: 2 }]]) });
    act(() => m.current().applySetGeo(a, 9, 9));
    assert.deepEqual(m.setCalls, [[a, 9, 9]]);
    assert.equal(m.current().undoStack.canUndo, true);
    act(() => m.current().handleUndo());
    assert.deepEqual(m.setCalls, [
      [a, 9, 9],
      [a, 1, 2],
    ]);
    assert.deepEqual(m.clearCalls, []);
    assert.deepEqual(m.notices, [null]);
    assert.equal(m.current().undoStack.canUndo, false);
  });

  it('undoes the first location of an entry by clearing it', () => {
    const a = entry('/photos/a.jpg');
    const m = mount({ geoByName: new Map([[a.path, null]]) });
    act(() => m.current().applySetGeo(a, 9, 9));
    act(() => m.current().handleUndo());
    assert.deepEqual(m.clearCalls, [a]);
    assert.deepEqual(m.setCalls, [[a, 9, 9]]);
  });

  it('restores the coordinates a clear removed', () => {
    const a = entry('/photos/a.jpg');
    const m = mount({ geoByName: new Map([[a.path, { lat: 3, lng: 4 }]]) });
    act(() => m.current().applyClearGeo(a));
    act(() => m.current().handleUndo());
    assert.deepEqual(m.clearCalls, [a]);
    assert.deepEqual(m.setCalls, [[a, 3, 4]]);
  });

  it('does nothing on an empty stack', () => {
    const m = mount();
    act(() => m.current().handleUndo());
    assert.deepEqual(m.setCalls, []);
    assert.deepEqual(m.clearCalls, []);
    assert.deepEqual(m.notices, []);
  });

  it('undoes in reverse order', () => {
    const a = entry('/photos/a.jpg');
    const b = entry('/photos/b.jpg');
    const m = mount({ geoByName: new Map([[a.path, { lat: 1, lng: 2 }]]) });
    act(() => m.current().applySetGeo(a, 9, 9));
    act(() => m.current().applySetGeo(b, 8, 8));
    act(() => m.current().handleUndo());
    assert.deepEqual(m.clearCalls, [b]);
    act(() => m.current().handleUndo());
    assert.deepEqual(m.setCalls, [
      [a, 9, 9],
      [b, 8, 8],
      [a, 1, 2],
    ]);
    assert.equal(m.current().undoStack.canUndo, false);
  });

  it('keeps the stack across a rerender in the same directory', () => {
    const a = entry('/photos/a.jpg');
    const m = mount();
    act(() => m.current().applySetGeo(a, 9, 9));
    m.rerender({ canEdit: false });
    assert.equal(m.current().undoStack.canUndo, true);
    act(() => m.current().handleUndo());
    assert.deepEqual(m.clearCalls, [a]);
  });

  it('empties the stack when the directory changes', () => {
    const a = entry('/photos/a.jpg');
    const m = mount();
    act(() => m.current().applySetGeo(a, 9, 9));
    assert.equal(m.current().undoStack.canUndo, true);
    m.rerender({ currentDirectoryPath: '/other' });
    assert.equal(m.current().undoStack.canUndo, false);
    act(() => m.current().handleUndo());
    assert.deepEqual(m.setCalls, [[a, 9, 9]]);
    assert.deepEqual(m.clearCalls, []);
    assert.deepEqual(m.notices, []);
  });

  it('sets every selected entry through fromDisplay', () => {
    const a = entry('/photos/a.jpg');
    const b = entry('/photos/b.jpg');
    const c = entry('/photos/c.jpg');
    const m = mount({ selectedCount: 3, selectedEntries: [a, b, c] });
    act(() => m.current().handleSetLocationForSelection(1, 2));
    assert.deepEqual(m.setCalls, [
      [a, 101, 202],
      [b, 101, 202],
      [c, 101, 202],
    ]);
    assert.deepEqual(m.notices, [{ message: 'Updated 3 files', undoable: true }]);
    // Three mutations, three undo steps.
    act(() => m.current().handleUndo());
    act(() => m.current().handleUndo());
    act(() => m.current().handleUndo());
    assert.deepEqual(m.notices, [
      { message: 'Updated 3 files', undoable: true },
      null,
      null,
      null,
    ]);
    assert.equal(m.current().undoStack.canUndo, false);
  });

  it('words the notice for a single entry', () => {
    const a = entry('/photos/a.jpg');
    const m = mount({ selectedCount: 1, selectedEntries: [a] });
    act(() => m.current().handleSetLocationForSelection(1, 2));
    assert.deepEqual(m.notices, [{ message: 'Location updated', undoable: true }]);
  });

  it('skips the bulk set outside edit mode or with nothing selected', () => {
    const a = entry('/photos/a.jpg');
    const locked = mount({ canEdit: false, selectedCount: 1, selectedEntries: [a] });
    act(() => locked.current().handleSetLocationForSelection(1, 2));
    const empty = mount({ selectedCount: 0, selectedEntries: [] });
    act(() => empty.current().handleSetLocationForSelection(1, 2));
    assert.deepEqual(locked.setCalls, []);
    assert.deepEqual(locked.notices, []);
    assert.deepEqual(empty.setCalls, []);
    assert.deepEqual(empty.notices, []);
  });

  it('clears every selected entry, unless editing is off', () => {
    const a = entry('/photos/a.jpg');
    const b = entry('/photos/b.jpg');
    const m = mount({ selectedCount: 2, selectedEntries: [a, b] });
    act(() => m.current().handleClearLocationForSelection());
    assert.deepEqual(m.clearCalls, [a, b]);
    assert.deepEqual(m.notices, [{ message: 'Updated 2 files', undoable: true }]);
    const locked = mount({ canEdit: false, selectedCount: 2, selectedEntries: [a, b] });
    act(() => locked.current().handleClearLocationForSelection());
    assert.deepEqual(locked.clearCalls, []);
    assert.deepEqual(locked.notices, []);
  });
});
