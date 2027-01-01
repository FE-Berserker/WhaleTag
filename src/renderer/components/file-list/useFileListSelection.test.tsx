/**
 * Co-located tests for the selection/keyboard-focus block extracted from
 * `FileList.tsx` into `file-list/useFileListSelection.ts` (P2 FileList split).
 *
 * The hook owns a mutated-in-place Set plus a revision tick, so these tests
 * assert the user-visible contract instead of internals: which paths end up
 * selected after a gesture, what the tri-state select-all reports, and that a
 * directory change drops the previous folder's selection. Uses the
 * `useStableBag.test.tsx` Probe pattern (no `renderHook` needed).
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { memo } from 'react';
import { t } from 'i18next';
type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];

import type { DirEntry } from '../../../shared/ipc-types';
import { useFileListCellData } from './useFileListCellData';
import { useVisibleEntries } from './useVisibleEntries';
import {
  useCellSelected,
  useFileListSelection,
  type FileListSelection,
} from './useFileListSelection';

let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

function entry(name: string): DirEntry {
  return {
    name,
    path: `/root/${name}`,
    isFile: true,
    isDirectory: false,
    size: 0,
    modified: '1970-01-01T00:00:00.000Z',
    extension: '',
  };
}

const A = entry('a.txt');
const B = entry('b.txt');
const C = entry('c.txt');

interface ProbeProps {
  visible: DirEntry[];
  directory?: string;
  ensureTrayVisible?: () => void;
  seen: { current: FileListSelection | null };
}

function Probe({
  visible,
  directory = '/root',
  ensureTrayVisible = () => undefined,
  seen,
}: ProbeProps) {
  seen.current = useFileListSelection({
    visible,
    currentDirectoryPath: directory,
    ensureTrayVisible,
  });
  return null;
}

function mount(visible: DirEntry[] = [A, B, C]) {
  const seen = { current: null as FileListSelection | null };
  const view = render(<Probe visible={visible} seen={seen} />);
  const selection = () => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  return { view, seen, selection };
}

function selectedNames(selection: () => FileListSelection): string[] {
  return selection().selectedEntries.map((e) => e.name);
}

describe('useFileListSelection — gestures', () => {
  it('resolves a sparse selection in display order without scanning unrelated paths', () => {
    const visible = Array.from({ length: 1000 }, (_, i) => entry(i + '.txt'));
    const index = new Map(visible.map((item, i) => [item.path, i]));
    const entryIndex = (path: string) => index.get(path) ?? -1;
    let reads = 0;
    const unrelated = visible[200];
    visible[200] = { ...unrelated, get path() { reads++; return unrelated.path; } };
    let selection!: FileListSelection;
    function Scope() {
      selection = useFileListSelection({
        visible, entryIndex, currentDirectoryPath: '/root', ensureTrayVisible: () => undefined,
      });
      return null;
    }
    render(<Scope />);
    act(() => selection.setSelected(() => new Set([visible[950].path, '/hidden', visible[2].path])));
    assert.deepEqual(selection.selectedEntries, [visible[2], visible[950]]);
    assert.equal(selection.selectAllState, 'indeterminate');
    assert.equal(reads, 0);
    act(() => selection.selectAll());
    assert.equal(selection.selectedEntries.length, visible.length);
    assert.equal(selection.selectAllState, 'checked');
  });

  it('only redraws changed virtual cells and follows range, all, replace and clear', () => {
    const visible = [A, B, C];
    const entryIndex = (path: string) => visible.findIndex((e) => e.path === path);
    const draws = [0, 0, 0, 0];
    let current!: FileListSelection;
    const Cell = memo(function Cell({ i, isSelected, subscribeSelection }: {
      i: number;
    } & Pick<FileListSelection, 'isSelected' | 'subscribeSelection'>) {
      const selected = useCellSelected(visible[i], isSelected, subscribeSelection);
      draws[i] += 1;
      return <span>{Number(selected)}</span>;
    });
    function Rows() {
      current = useFileListSelection({
        visible, entryIndex, virtualized: true, currentDirectoryPath: '/', ensureTrayVisible: () => undefined,
      });
      return <>{draws.map((_, i) => (
        <Cell key={i} i={i} isSelected={current.isSelected} subscribeSelection={current.subscribeSelection} />
      ))}</>;
    }
    const view = render(<Rows />);
    act(() => current.selectRow(1, { shift: false, toggle: false }));
    assert.deepEqual(draws, [1, 2, 1, 1]);
    act(() => current.selectRow(0, { shift: false, toggle: false }));
    assert.deepEqual(draws, [2, 3, 1, 1]);
    act(() => current.selectRow(1, { shift: true, toggle: false }));
    assert.equal(view.container.textContent, '1100');
    act(() => current.toggleSelectAll());
    assert.equal(view.container.textContent, '1110');
    act(() => current.setSelected(() => new Set([C.path])));
    assert.equal(view.container.textContent, '0010');
    act(() => current.clearSelection());
    assert.equal(view.container.textContent, '0000');
    assert.equal(draws[3], 1, 'the empty trailing grid cell never changed');
  });

  it('plain click single-selects the row and reveals the tray', () => {
    let trayRequests = 0;
    const seen = { current: null as FileListSelection | null };
    render(
      <Probe
        visible={[A, B, C]}
        seen={seen}
        ensureTrayVisible={() => {
          trayRequests += 1;
        }}
      />
    );
    act(() => seen.current!.selectRow(1, { shift: false, toggle: false }));

    assert.deepEqual(selectedNames(() => seen.current!), ['b.txt']);
    assert.equal(trayRequests, 1);
    assert.equal(seen.current!.focusIndex, 1, 'click moves the keyboard cursor');
    assert.equal(seen.current!.selectAllState, 'indeterminate');
  });

  it('ctrl/cmd click toggles a row on and off', () => {
    const { seen, selection } = mount();
    act(() => selection().selectRow(1, { shift: false, toggle: false }));
    act(() => selection().selectRow(2, { shift: false, toggle: true }));
    assert.deepEqual(selectedNames(selection), ['b.txt', 'c.txt']);

    act(() => selection().selectRow(2, { shift: false, toggle: true }));
    assert.deepEqual(selectedNames(selection), ['b.txt']);
    assert.equal(seen.current!.selectAllState, 'indeterminate');
  });

  it('shift-click extends the inclusive range from the anchor', () => {
    const { selection } = mount();
    act(() => selection().selectRow(2, { shift: false, toggle: false }));
    act(() => selection().selectRow(0, { shift: true, toggle: false }));

    assert.deepEqual(selectedNames(selection), ['a.txt', 'b.txt', 'c.txt']);
    assert.equal(selection().selectAllState, 'checked');

    // A follow-up shift-click re-extends from the same anchor (row 2).
    act(() => selection().selectRow(1, { shift: true, toggle: false }));
    assert.deepEqual(selectedNames(selection), ['a.txt', 'b.txt', 'c.txt']);
  });

  it('ignores out-of-range indices', () => {
    const { selection } = mount();
    act(() => selection().selectRow(99, { shift: false, toggle: false }));

    assert.deepEqual(selectedNames(selection), []);
    assert.equal(selection().focusIndex, null);
  });

  it('Escape-style clearSelection empties the set and the anchor', () => {
    const { selection } = mount();
    act(() => selection().selectRow(0, { shift: false, toggle: false }));
    act(() => selection().clearSelection());

    assert.deepEqual(selectedNames(selection), []);
    assert.equal(selection().selectAllState, 'unchecked');
    // The anchor was dropped, so a later shift-click cannot resurrect a range.
    act(() => selection().selectRow(1, { shift: true, toggle: false }));
    assert.deepEqual(selectedNames(selection), ['b.txt']);
  });

  it('shift-range follows the anchor PATH across a filter change (the anchor moves index)', () => {
    const { view, seen, selection } = mount();
    act(() => selection().selectRow(2, { shift: false, toggle: false })); // C at index 2
    assert.deepEqual(selectedNames(selection), ['c.txt']);

    // B is filtered out: C now sits at index 1. A shift-click on A (index 0)
    // must extend from C's NEW position, not from stale index 2 (B).
    view.rerender(<Probe visible={[A, C]} seen={seen} />);
    act(() => seen.current!.selectRow(0, { shift: true, toggle: false }));

    assert.deepEqual(selectedNames(() => seen.current!), ['a.txt', 'c.txt']);
  });

  it('shift-click with a stale anchor (no longer visible) degrades to a plain click', () => {
    const { view, seen, selection } = mount();
    act(() => selection().selectRow(2, { shift: false, toggle: false })); // C

    // C itself is filtered out — the stored index 2 is past the end of the
    // new list. Previously the range loop threw (visible[2] undefined) before
    // bumpSelection, leaving a half-applied selection in the Set.
    view.rerender(<Probe visible={[A, B]} seen={seen} />);
    assert.doesNotThrow(() => {
      act(() => seen.current!.selectRow(1, { shift: true, toggle: false }));
    });

    assert.deepEqual(selectedNames(() => seen.current!), ['b.txt']);
    assert.equal(seen.current!.selectedPathsRef.current.has(C.path), false);
    assert.equal(seen.current!.focusIndex, 1);
  });
});

describe('gallery selection in the file list', () => {
  const first = entry('01.png');
  const text = entry('02.txt');
  const last = entry('03.png');
  const clip = entry('04.mp4');
  const entries = [first, text, last, clip];
  const tagsByName = new Map([[first.path, ['red']], [text.path, ['red']], [clip.path, ['red']]]);
  const plain = { shift: false, toggle: false };
  const shift = { shift: true, toggle: false };
  const toggle = { shift: false, toggle: true };
  function mountScope(gallery = true) {
    let selection!: FileListSelection;
    let scope!: ReturnType<typeof useVisibleEntries>;
    function Scope(props: { gallery: boolean; entries: DirEntry[]; activeTag?: string }) {
      scope = useVisibleEntries({ ...props, tagsByName, activeTag: props.activeTag ?? null });
      selection = useFileListSelection({
        visible: scope.visible, entryIndex: scope.entryIndex,
        currentDirectoryPath: '/root', ensureTrayVisible: () => undefined,
      });
      return null;
    }
    const view = render(<Scope entries={entries} gallery={gallery} />);
    return {
      show: (media: boolean, items = entries, tag?: string) =>
        view.rerender(<Scope entries={items} gallery={media} activeTag={tag} />),
      click: (item: DirEntry, mods = plain) =>
        act(() => selection.selectRow(scope.entryIndex(item.path), mods)),
      current: () => selection,
      scope: () => scope,
    };
  }

  it('uses the media order in both directions, including offscreen media', () => {
    const { click, current, scope, show } = mountScope();
    click(first);
    click(last, shift);
    assert.deepEqual(current().selectedEntries, [first, last]);
    assert.equal(scope().resolveEntry(text.path), undefined);
    assert.equal(current().selectedPathsRef.current.has(text.path), false);
    click(clip);
    click(first, shift);
    assert.deepEqual(current().selectedEntries, [first, last, clip]);
    const many = Array.from({ length: 250 }, (_, i) => entry(`image${i}.jpg`));
    show(true, [first, ...many, text, last]);
    click(last);
    click(first, shift);
    assert.deepEqual(current().selectedEntries, [first, ...many, last]);
    assert.equal(current().selectAllState, 'checked');
  });

  it('keeps hidden paths separate when switching views, toggling and selecting all', () => {
    const { click, current, show } = mountScope(false);
    click(text);
    show(true);
    assert.deepEqual(current().selectedEntries, []);
    assert.equal(current().focusIndex, null);
    assert.equal(current().selectedPathsRef.current.size, 1);
    click(last, toggle);
    assert.deepEqual(current().selectedEntries, [last]);
    act(() => current().selectAll());
    act(() => current().selectAll());
    assert.deepEqual(current().selectedEntries, [first, last, clip]);
    assert.equal(current().selectedPathsRef.current.size, 4);
    show(false);
    assert.deepEqual(current().selectedEntries, entries);
    assert.equal(current().focusIndex, 2, 'the cursor follows the same file back to the list');
  });

  it('resolves the anchor by path after sorting, then drops a filtered anchor', () => {
    const { click, current, show, scope } = mountScope();
    click(last);
    show(true, [clip, first, text, last]);
    click(first, shift);
    assert.deepEqual(current().selectedEntries, [first, last]);
    show(true, entries, 'red');
    assert.deepEqual(scope().visible, [first, clip]);
    click(clip, shift);
    assert.deepEqual(current().selectedEntries, [clip]);
    assert.equal(current().selectedPathsRef.current.size, 1);
  });
});

describe('useFileListSelection — select all', () => {
  it('fills every visible row, then clears on the second toggle', () => {
    const { selection } = mount();
    act(() => selection().toggleSelectAll());
    assert.deepEqual(selectedNames(selection), ['a.txt', 'b.txt', 'c.txt']);
    assert.equal(selection().selectAllState, 'checked');

    act(() => selection().toggleSelectAll());
    assert.deepEqual(selectedNames(selection), []);
    assert.equal(selection().selectAllState, 'unchecked');
  });

  it('keeps out-of-filter selections when filling the visible set', () => {
    const { view, seen, selection } = mount([A, B]);
    act(() => selection().selectRow(0, { shift: false, toggle: false }));

    // Filter C out of the list; the reference path stays selected.
    view.rerender(<Probe visible={[B]} seen={seen} />);
    act(() => seen.current!.toggleSelectAll());

    assert.deepEqual(selectedNames(() => seen.current!), ['b.txt']);
    assert.equal(seen.current!.selectedPathsRef.current.has(C.path), false);
    assert.equal(seen.current!.selectedPathsRef.current.has(A.path), true);
    assert.equal(
      seen.current!.selectAllState,
      'checked',
      'select-all state only counts the visible list'
    );
  });
});

describe('useFileListSelection — lifecycle', () => {
  it('keeps cell actions stable while copying and dropping against the latest selection', () => {
    const visible = [A, B, C];
    const noop = () => undefined;
    const done = async () => undefined;
    const base = {
      visible, t, onOpen: noop, activeTag: null, groups: [], tagColors: {}, readOnly: false,
      knowledgeGraph: undefined, thumbCache: new Map(), tagsByName: new Map(), descByName: new Map(),
      tagActions: {
        handleSetEntryDateTag: noop, handleRemoveEntryDateTag: noop, handleSetEntryDateTags: noop,
        handleRemoveEntryDateTags: noop, handleMoveToColumn: noop, handleAddTag: noop, handleRemoveTag: noop,
      },
      cellActions: { onClickTag: noop, onTagContextMenu: noop, onContextEntry: noop },
      inlineRename: {
        inlineRenameEntry: null, startInlineRename: noop, cancelInlineRename: noop, commitInlineRename: done,
      },
      lookups: {},
    };
    const columnWidths = { name: 200, size: 60, modified: 90 };
    const hiddenColumns: string[] = [];
    const calls: string[][] = [];
    let selection!: FileListSelection;
    let data!: ReturnType<typeof useFileListCellData>;
    function Rows() {
      selection = useFileListSelection({
        visible, virtualized: true, currentDirectoryPath: '/', ensureTrayVisible: noop,
      });
      const snapshot = selection.selectedEntries;
      const record = () => { calls.push(snapshot.map((e) => e.name)); };
      data = useFileListCellData({
        ...base,
        layout: {
          columnWidths, hiddenColumns, listZebra: false, listDateFormat: 'absolute',
          focusStore: selection.focusStore,
        },
        selection: {
          isSelected: selection.isSelected, subscribeSelection: selection.subscribeSelection,
          onSelectRow: selection.selectRow, selectedPaths: selection.selectedPathsRef.current,
        },
        setters: { onCopy: record, onRename: noop },
        commands: {
          handleMove: done, handleDelete: done, handleDropFiles: done, handleDropTag: async () => record(),
        },
      });
      return null;
    }
    render(<Rows />);
    const original = data;
    act(() => selection.selectRow(0, { shift: false, toggle: false }));
    original.onCopy(A);
    act(() => selection.selectRow(2, { shift: false, toggle: true }));
    original.onCopy(C);
    original.onDropTag(A, 'work');
    assert.ok(original === data);
    assert.deepEqual(calls, [['a.txt'], ['a.txt', 'c.txt'], ['a.txt', 'c.txt']]);
  });

  it('drops the selection when the directory changes', () => {
    const { view, seen, selection } = mount();
    act(() => selection().selectRow(1, { shift: false, toggle: false }));
    assert.deepEqual(selectedNames(selection), ['b.txt']);

    view.rerender(<Probe visible={[A, B, C]} directory="/other" seen={seen} />);
    assert.deepEqual(selectedNames(() => seen.current!), []);
  });

  it('setSelected aliases an unchanged Set and replaces a new one', () => {
    const { selection } = mount();
    const initial = selection().selectedPathsRef.current;

    act(() => selection().setSelected((prev) => prev));
    assert.equal(
      selection().selectedPathsRef.current,
      initial,
      'no-op updater must not allocate a new Set'
    );

    act(() =>
      selection().setSelected((prev) => {
        const next = new Set(prev);
        next.add(B.path);
        return next;
      })
    );
    assert.notEqual(selection().selectedPathsRef.current, initial);
    assert.deepEqual(selectedNames(selection), ['b.txt']);
  });
});
