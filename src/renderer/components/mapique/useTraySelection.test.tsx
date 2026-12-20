/**
 * Co-located tests for the tray selection model extracted from
 * `MapiqueView.tsx` into `mapique/useTraySelection.ts` (docs/19 P3-30):
 * plain / ctrl / shift clicks, the select-all tri-state, and what a filter,
 * query or listing change does to the selection.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useEffect, useRef, useState } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import type { TrayFilter } from './constants';
import { useTraySelection, type TraySelection } from './useTraySelection';

type TestingLibrary = typeof import('@testing-library/react');

let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

function entry(name: string): DirEntry {
  return {
    name,
    path: `/root/${name}`,
    isFile: true,
    isDirectory: false,
    size: 0,
    modified: '1970-01-01T00:00:00.000Z',
    extension: name.slice(name.lastIndexOf('.') + 1),
  };
}

const A = entry('a.jpg');
const B = entry('b.jpg');
const C = entry('c.jpg');
const D = entry('d.jpg');
const TRAY = [A, B, C, D];

interface Snapshot extends TraySelection {
  activeEntry: DirEntry | null;
}
interface Seen {
  current: Snapshot | null;
}
interface HarnessProps {
  seen: Seen;
  tray: DirEntry[];
  entries: DirEntry[];
  trayFilter: TrayFilter;
  nameQuery: string;
}

function Harness({ seen, tray, entries, trayFilter, nameQuery }: HarnessProps) {
  // The view keeps this ref on the current tray; an effect keeps the write
  // out of the render phase.
  const trayRef = useRef<DirEntry[]>(tray);
  useEffect(() => {
    trayRef.current = tray;
  });
  const [activeEntry, setActiveEntry] = useState<DirEntry | null>(null);
  const selection = useTraySelection({
    visibleTrayEntries: tray,
    visibleTrayEntriesRef: trayRef,
    trayFilter,
    nameQuery,
    entries,
    activeEntry,
    setActiveEntry,
  });
  seen.current = { ...selection, activeEntry };
  return null;
}

function mount(initial: Partial<Omit<HarnessProps, 'seen'>> = {}) {
  const seen: Seen = { current: null };
  const props: HarnessProps = {
    seen,
    tray: TRAY,
    entries: TRAY,
    trayFilter: 'all',
    nameQuery: '',
    ...initial,
  };
  const view = render(<Harness {...props} />);
  const current = (): Snapshot => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  return {
    current,
    set(patch: Partial<Omit<HarnessProps, 'seen'>>) {
      Object.assign(props, patch);
      view.rerender(<Harness {...props} />);
    },
    click(index: number, mods: { shift?: boolean; ctrl?: boolean } = {}) {
      act(() => current().selectRow(index, { shift: mods.shift ?? false, ctrl: mods.ctrl ?? false }));
    },
    toggleAll() {
      act(() => current().toggleSelectAll());
    },
  };
}

const paths = (selection: Set<string>) => [...selection].sort();

describe('useTraySelection', () => {
  before(async () => {
    cleanupDom = globalJsdom();
    ({ act, cleanup, render } = await import('@testing-library/react'));
  });
  afterEach(() => cleanup());
  after(() => cleanupDom?.());

  it('a plain click replaces the selection and activates the row', () => {
    const view = mount();
    assert.deepEqual(paths(view.current().selected), []);
    view.click(1);
    assert.deepEqual(paths(view.current().selected), [B.path]);
    view.click(2);
    assert.deepEqual(paths(view.current().selected), [C.path]);
    assert.equal(view.current().activeEntry, C);
  });

  it('ctrl toggles one row and keeps the others', () => {
    const view = mount();
    view.click(0);
    view.click(2, { ctrl: true });
    assert.deepEqual(paths(view.current().selected), [A.path, C.path]);
    view.click(2, { ctrl: true });
    assert.deepEqual(paths(view.current().selected), [A.path]);
    assert.equal(view.current().activeEntry, C);
  });

  it('shift extends a range from the anchor row', () => {
    const view = mount();
    view.click(0);
    view.click(2, { shift: true });
    assert.deepEqual(paths(view.current().selected), [A.path, B.path, C.path]);
    view.click(3, { shift: true });
    assert.deepEqual(paths(view.current().selected), [A.path, B.path, C.path, D.path]);
  });

  it('keeps the range on the anchor path after the tray reorders', () => {
    const view = mount();
    view.click(0);
    view.set({ tray: [C, B, A, D] });
    view.click(0, { shift: true });
    assert.deepEqual(paths(view.current().selected), [A.path, B.path, C.path]);
  });

  it('treats a shift-click as a plain click once the anchor row left the tray', () => {
    const view = mount();
    view.click(3);
    view.set({ tray: [A, B, C] });
    view.click(1, { shift: true });
    assert.deepEqual(paths(view.current().selected), [B.path]);
  });

  it('ignores an index that is not in the tray', () => {
    const view = mount();
    view.click(0);
    view.click(9);
    assert.deepEqual(paths(view.current().selected), [A.path]);
    assert.equal(view.current().activeEntry, A);
  });

  it('reports the tri-state select-all', () => {
    const view = mount();
    assert.equal(view.current().selectAllState, 'unchecked');
    view.click(0);
    assert.equal(view.current().selectAllState, 'indeterminate');
    view.toggleAll();
    assert.deepEqual(paths(view.current().selected), [A.path, B.path, C.path, D.path]);
    assert.equal(view.current().selectAllState, 'checked');
    view.toggleAll();
    assert.deepEqual(paths(view.current().selected), []);
    assert.equal(view.current().selectAllState, 'unchecked');
  });

  it('keeps selections outside the tray when unchecking, and reports them as indeterminate', () => {
    const view = mount();
    act(() => view.current().setSelected(new Set([A.path, '/root/gone.jpg'])));
    assert.equal(view.current().selectAllState, 'indeterminate');
    view.toggleAll();
    assert.deepEqual(paths(view.current().selected), [A.path, B.path, C.path, D.path, '/root/gone.jpg']);
    assert.equal(view.current().selectAllState, 'checked');
    view.toggleAll();
    assert.deepEqual(paths(view.current().selected), ['/root/gone.jpg']);
    assert.equal(view.current().selectAllState, 'indeterminate');
  });

  it('calls it unchecked when the tray is empty', () => {
    const view = mount({ tray: [] });
    act(() => view.current().setSelected(new Set([A.path])));
    assert.equal(view.current().selectAllState, 'unchecked');
  });

  it('clears the selection and the anchor when the filter or the query changes', () => {
    const byFilter = mount();
    byFilter.click(0);
    byFilter.click(2, { shift: true });
    byFilter.set({ trayFilter: 'located' });
    assert.deepEqual(paths(byFilter.current().selected), []);
    byFilter.click(1, { shift: true });
    assert.deepEqual(paths(byFilter.current().selected), [B.path]);

    const byQuery = mount();
    byQuery.click(0);
    byQuery.click(3, { shift: true });
    byQuery.set({ nameQuery: 'report' });
    assert.deepEqual(paths(byQuery.current().selected), []);
  });

  it('drops the selected paths and the active entry that left the listing', () => {
    const view = mount();
    view.click(0);
    view.click(3, { ctrl: true });
    assert.deepEqual(paths(view.current().selected), [A.path, D.path]);
    view.set({ tray: [A, B, C], entries: [A, B, C] });
    assert.deepEqual(paths(view.current().selected), [A.path]);
    assert.equal(view.current().activeEntry, null);
  });
});
