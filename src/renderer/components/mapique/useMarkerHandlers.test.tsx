/**
 * Co-located tests for the map-plane interactions extracted from
 * `MapiqueView.tsx` into `mapique/useMarkerHandlers.ts` (docs/19 P3-30):
 *
 * - a blank map click moves every selected entry, or the active one when
 *   nothing is selected, through `fromDisplay`; outside edit mode, while
 *   placement is locked, or with no target it does nothing at all;
 * - a marker click selects through the tray index when the row is visible,
 *   and falls back to an out-of-tray selection (the tri-state "select all"
 *   counts those) when a filter hid the row;
 * - a marker dragend writes the dropped coordinates, stamps the guard that
 *   swallows the map click Leaflet fires right after, and keeps reading the
 *   latest `applySetGeo` through a ref so the memo'd markers stay stable.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useRef, useState } from 'react';
import i18next from 'i18next';

import type { DirEntry } from '../../../shared/ipc-types';
import type { GeoEntry } from '../../domain/mapique';
import type { MapiqueNotice } from './constants';
import {
  useMarkerHandlers,
  type MarkerHandlers,
  type MarkerHandlersParams,
} from './useMarkerHandlers';

type TestingLibrary = typeof import('@testing-library/react');
type ReactI18next = typeof import('react-i18next');
let I18nextProvider: ReactI18next['I18nextProvider'];
let initReactI18next: ReactI18next['initReactI18next'];
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

type Mods = { shift: boolean; ctrl: boolean };
type SetCall = [DirEntry, number, number];
type Params = Omit<
  MarkerHandlersParams,
  'trayIndexByPathRef' | 'allTrayEntriesRef' | 'selectAnchorRef' | 'setSelected' | 'setActiveEntry'
>;

const A = '/photos/a.jpg';
const B = '/photos/b.jpg';
const HIDDEN = '/photos/hidden.jpg';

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

const a = entry(A);
const b = entry(B);
const hidden = entry(HIDDEN);
const geo: GeoEntry = { entry: a, lat: 5, lng: 6, source: 'tag' };

/** What the harness component owns in place of `MapiqueView`. */
interface Harness {
  handlers: MarkerHandlers | null;
  selected: Set<string>;
  activeEntry: DirEntry | null;
  selectAnchorRef: { current: string | null } | null;
}

interface ProbeProps {
  harness: Harness;
  trayIndex: Map<string, number>;
  allTrayEntries: DirEntry[];
  initialSelected?: string[];
  params: Params;
}

function Probe({ harness, trayIndex, allTrayEntries, initialSelected, params }: ProbeProps) {
  const [selected, setSelected] = useState(() => new Set(initialSelected));
  const [activeEntry, setActiveEntry] = useState<DirEntry | null>(null);
  const trayIndexByPathRef = useRef(trayIndex);
  const allTrayEntriesRef = useRef(allTrayEntries);
  const selectAnchorRef = useRef<string | null>(null);
  const handlers = useMarkerHandlers({
    ...params,
    trayIndexByPathRef,
    allTrayEntriesRef,
    selectAnchorRef,
    setSelected,
    setActiveEntry,
  });
  harness.handlers = handlers;
  harness.selected = selected;
  harness.activeEntry = activeEntry;
  harness.selectAnchorRef = selectAnchorRef;
  return null;
}

interface Mount {
  current: () => MarkerHandlers;
  harness: Harness;
  rerender: (next: Partial<Params>) => void;
  setCalls: SetCall[];
  rowCalls: Array<[number, Mods]>;
  notices: MapiqueNotice[];
}

interface MountOptions {
  initialSelected?: string[];
  trayIndex?: Map<string, number>;
}

function mount(overrides: Partial<Params> = {}, options: MountOptions = {}): Mount {
  const setCalls: SetCall[] = [];
  const rowCalls: Array<[number, Mods]> = [];
  const notices: MapiqueNotice[] = [];
  const harness: Harness = {
    handlers: null,
    selected: new Set(),
    activeEntry: null,
    selectAnchorRef: null,
  };
  const trayIndex = options.trayIndex ?? new Map([
    [A, 0],
    [B, 1],
  ]);
  const base: Params = {
    applySetGeo: (...args) => {
      setCalls.push(args);
    },
    selectRow: (index, mods) => {
      rowCalls.push([index, mods]);
    },
    // A visible shift, so a test can tell a converted click from a raw one.
    fromDisplay: (lat, lng) => ({ lat: lat + 100, lng: lng + 200 }),
    canEdit: true,
    placeLocked: false,
    activeEntry: null,
    selectedCount: 0,
    selectedEntries: [],
    setNotice: (notice) => {
      if (notice) notices.push(notice);
    },
  };
  const draw = (params: Params, initialSelected?: string[]) => (
    <I18nextProvider i18n={i18next}>
      <Probe
        harness={harness}
        trayIndex={trayIndex}
        allTrayEntries={[a, b, hidden]}
        initialSelected={initialSelected}
        params={params}
      />
    </I18nextProvider>
  );
  const view = render(draw({ ...base, ...overrides }, options.initialSelected));
  return {
    harness,
    current: () => {
      if (!harness.handlers) throw new Error('hook not rendered');
      return harness.handlers;
    },
    rerender: (next) => view.rerender(draw({ ...base, ...overrides, ...next })),
    setCalls,
    rowCalls,
    notices,
  };
}

const plain: Mods = { shift: false, ctrl: false };
const ctrl: Mods = { shift: false, ctrl: true };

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

describe('useMarkerHandlers', () => {
  describe('handleMapClick', () => {
    it('sets the location of every selected entry through fromDisplay', () => {
      const m = mount({ selectedCount: 2, selectedEntries: [a, b] });
      act(() => m.current().handleMapClick(1, 2));
      assert.deepEqual(m.setCalls, [
        [a, 101, 202],
        [b, 101, 202],
      ]);
      assert.deepEqual(m.notices, [{ message: 'Updated 2 files', undoable: true }]);
    });

    it('falls back to the active entry when nothing is selected', () => {
      const m = mount({ activeEntry: hidden });
      act(() => m.current().handleMapClick(1, 2));
      assert.deepEqual(m.setCalls, [[hidden, 101, 202]]);
      assert.deepEqual(m.notices, [{ message: 'Location updated', undoable: true }]);
    });

    it('does nothing when there is neither a selection nor an active entry', () => {
      const m = mount();
      act(() => m.current().handleMapClick(1, 2));
      assert.deepEqual(m.setCalls, []);
      assert.deepEqual(m.notices, []);
    });

    it('does nothing outside edit mode or while placement is locked', () => {
      const locked = mount({ canEdit: false, activeEntry: a });
      act(() => locked.current().handleMapClick(1, 2));
      const placing = mount({ placeLocked: true, activeEntry: a });
      act(() => placing.current().handleMapClick(1, 2));
      assert.deepEqual(locked.setCalls, []);
      assert.deepEqual(locked.notices, []);
      assert.deepEqual(placing.setCalls, []);
      assert.deepEqual(placing.notices, []);
    });
  });

  describe('handleMarkerClick', () => {
    it('routes a visible tray row through selectRow and leaves the selection alone', () => {
      const m = mount({}, { initialSelected: [B] });
      act(() => m.current().handleMarkerClick(A, ctrl));
      assert.deepEqual(m.rowCalls, [[0, ctrl]]);
      assert.deepEqual([...m.harness.selected], [B]);
      assert.equal(m.harness.activeEntry, null);
      assert.equal(m.harness.selectAnchorRef?.current ?? null, null);
    });

    it('selects a marker whose row the tray filter hid', () => {
      const m = mount({}, { initialSelected: [A, B] });
      act(() => m.current().handleMarkerClick(HIDDEN, plain));
      assert.deepEqual(m.rowCalls, []);
      assert.deepEqual([...m.harness.selected], [HIDDEN]);
      assert.equal(m.harness.selectAnchorRef?.current, HIDDEN);
      assert.deepEqual(m.harness.activeEntry, hidden);
    });

    it('toggles a hidden marker with ctrl', () => {
      const m = mount({}, { initialSelected: [A] });
      act(() => m.current().handleMarkerClick(HIDDEN, ctrl));
      assert.deepEqual([...m.harness.selected].sort(), [A, HIDDEN].sort());
      act(() => m.current().handleMarkerClick(HIDDEN, ctrl));
      assert.deepEqual([...m.harness.selected], [A]);
      assert.equal(m.harness.selectAnchorRef?.current, HIDDEN);
    });

    it('keeps the other selected rows when ctrl is held, drops them otherwise', () => {
      const withCtrl = mount({}, { initialSelected: [A] });
      act(() => withCtrl.current().handleMarkerClick(HIDDEN, ctrl));
      assert.deepEqual([...withCtrl.harness.selected].sort(), [A, HIDDEN].sort());
      const plainClick = mount({}, { initialSelected: [A] });
      act(() => plainClick.current().handleMarkerClick(HIDDEN, plain));
      assert.deepEqual([...plainClick.harness.selected], [HIDDEN]);
    });

    it('drops a marker click for a path outside the tray data', () => {
      const m = mount({}, { initialSelected: [A] });
      act(() => m.current().handleMarkerClick('/photos/gone.jpg', plain));
      assert.deepEqual(m.rowCalls, []);
      assert.deepEqual([...m.harness.selected], [A]);
      assert.equal(m.harness.activeEntry, null);
    });
  });

  describe('handleMarkerDragEnd', () => {
    it('writes the dropped coordinates and stamps the click guard', () => {
      const m = mount();
      assert.equal(m.current().lastDragEndAtRef.current, 0);
      const before = Date.now();
      act(() => m.current().handleMarkerDragEnd(geo, 1, 2));
      const stamped = m.current().lastDragEndAtRef.current;
      assert.ok(stamped >= before && stamped <= Date.now(), 'dragend timestamp is now');
      assert.deepEqual(m.setCalls, [[a, 101, 202]]);
      assert.deepEqual(m.notices, [{ message: 'Location updated', undoable: true }]);
    });

    it('keeps the marker handlers stable and reads applySetGeo through a ref', () => {
      const m = mount();
      const clickBefore = m.current().handleMarkerClick;
      const dragBefore = m.current().handleMarkerDragEnd;
      const replacement: SetCall[] = [];
      m.rerender({
        applySetGeo: (...args) => {
          replacement.push(args);
        },
        canEdit: false,
        selectedCount: 1,
        selectedEntries: [b],
      });
      assert.equal(m.current().handleMarkerClick, clickBefore);
      assert.equal(m.current().handleMarkerDragEnd, dragBefore);
      act(() => m.current().handleMarkerDragEnd(geo, 1, 2));
      assert.deepEqual(replacement, [[a, 101, 202]]);
      assert.deepEqual(m.setCalls, [], 'the stale callback is not called');
    });
  });
});
