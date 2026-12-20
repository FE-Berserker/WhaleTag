/**
 * Co-located tests for the right-click-menu state extracted from
 * `GanttView.tsx` into `gantt/useGanttEntryMenu.ts` (docs/19 P3-28): the
 * selection-aware source list, the right-clicked entry's tags, the "a source
 * is filtered out" gate, and the stable opener the memo'd Triage stack
 * relies on (P0-4).
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DirEntry } from '../../../shared/ipc-types';
import type { FileCellData } from '-/components/file-cell';
import {
  menuHasFilteredSource,
  menuSourceEntries,
  useGanttEntryMenu,
  type UseGanttEntryMenuResult,
} from './useGanttEntryMenu';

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
    extension: 'txt',
  };
}
const A = entry('a.txt');
const B = entry('b.txt');
const C = entry('c.txt');

/** Only the fields the hook reads; the rest of the host bag is irrelevant. */
function dataWith(overrides: {
  entries?: DirEntry[];
  tagsByName?: Map<string, string[]>;
  selectedPaths?: Set<string>;
  onMoreFileActions?: (entry: DirEntry, x: number, y: number) => void;
} = {}): FileCellData {
  return {
    entries: [A, B, C],
    tagsByName: new Map(),
    ...overrides,
  } as unknown as FileCellData;
}

const visible = (): boolean => false;

// ─── Pure ─────────────────────────────────────────────────────────────

describe('menuSourceEntries', () => {
  it('acts on the right-clicked entry alone when it is not selected', () => {
    assert.deepEqual(
      menuSourceEntries(A, new Set([B.path]), [A, B, C]),
      [A]
    );
    assert.deepEqual(menuSourceEntries(A, undefined, [A, B, C]), [A]);
  });

  it('widens to the whole selection, in host order, when the entry is selected', () => {
    assert.deepEqual(
      menuSourceEntries(B, new Set([C.path, B.path]), [A, B, C]),
      [B, C]
    );
  });
});

describe('menuHasFilteredSource', () => {
  const tagsByName = new Map([
    [A.path, ['hidden']],
    [B.path, []],
  ]);
  const gate = (tags: readonly string[]): boolean => tags.includes('hidden');

  it('is false when there is nothing to act on', () => {
    assert.equal(menuHasFilteredSource([], tagsByName, gate), false);
  });

  it('is false while every source is visible', () => {
    assert.equal(menuHasFilteredSource([B], tagsByName, gate), false);
  });

  it('is true as soon as one source is filtered out', () => {
    assert.equal(menuHasFilteredSource([B, A], tagsByName, gate), true);
  });
});

// ─── Hook ─────────────────────────────────────────────────────────────

interface Seen {
  current: UseGanttEntryMenuResult | null;
}

function MenuProbe({
  seen,
  data,
  isRowFilteredOut,
}: {
  seen: Seen;
  data: FileCellData;
  isRowFilteredOut: (tags: readonly string[]) => boolean;
}) {
  seen.current = useGanttEntryMenu(data, isRowFilteredOut);
  return null;
}

function mountMenu(
  data: FileCellData,
  isRowFilteredOut: (tags: readonly string[]) => boolean = visible
) {
  const seen: Seen = { current: null };
  const probe = (next: FileCellData) => (
    <MenuProbe
      seen={seen}
      data={next}
      isRowFilteredOut={isRowFilteredOut}
    />
  );
  const view = render(probe(data));
  const current = (): UseGanttEntryMenuResult => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  return { current, rerender: (next: FileCellData) => view.rerender(probe(next)) };
}

describe('useGanttEntryMenu', () => {
  it('starts closed with nothing to act on', () => {
    const { current } = mountMenu(dataWith());
    assert.equal(current().ctx, null);
    assert.deepEqual(current().sources, []);
    assert.deepEqual(current().currentTags, []);
    assert.equal(current().hasFilteredSource, false);
  });

  it('tracks the right-clicked entry, its tags and its position', () => {
    const dataWithTags = dataWith({
      tagsByName: new Map([[A.path, ['in-progress', '20260704-20260706']]]),
    });
    const { current } = mountMenu(dataWithTags);
    act(() => current().openMenu(A, 120, 40));
    assert.deepEqual(current().ctx, { entry: A, x: 120, y: 40 });
    assert.deepEqual(current().sources, [A]);
    assert.deepEqual(current().currentTags, ['in-progress', '20260704-20260706']);
    act(() => current().closeMenu());
    assert.equal(current().ctx, null);
    assert.deepEqual(current().sources, []);
    assert.deepEqual(current().currentTags, []);
  });

  it('acts on the whole selection when the right-clicked card is part of it', () => {
    const { current } = mountMenu(
      dataWith({ selectedPaths: new Set([C.path, A.path]) })
    );
    act(() => current().openMenu(A, 0, 0));
    assert.deepEqual(current().sources, [A, C]);
    // The tags on show are the right-clicked entry's, not the batch's.
    assert.deepEqual(current().currentTags, []);
  });

  it('gates write actions when any source of the batch is filtered out', () => {
    const tagsByName = new Map([
      [A.path, ['hidden']],
      [C.path, []],
    ]);
    const { current } = mountMenu(
      dataWith({
        tagsByName,
        selectedPaths: new Set([A.path, C.path]),
      }),
      (tags) => tags.includes('hidden')
    );
    act(() => current().openMenu(C, 0, 0));
    assert.deepEqual(current().sources, [A, C]);
    assert.equal(current().hasFilteredSource, true);
    act(() => current().openMenu(B, 0, 0));
    assert.deepEqual(current().sources, [B]);
    assert.equal(current().hasFilteredSource, false);
  });

  it('forwards the host menu request with the click position', () => {
    const calls: [DirEntry, number, number][] = [];
    const { current } = mountMenu(
      dataWith({
        onMoreFileActions: (entry, x, y) => calls.push([entry, x, y]),
      })
    );
    act(() => current().onMoreFileActions(B, 15, 25));
    assert.deepEqual(calls, [[B, 15, 25]]);
  });

  it('tolerates a host that offers no file-action menu', () => {
    const { current } = mountMenu(dataWith());
    assert.doesNotThrow(() => current().onMoreFileActions(B, 15, 25));
  });

  it('keeps the opener stable so memoised cards do not re-render (P0-4)', () => {
    const { current, rerender } = mountMenu(dataWith());
    const { openMenu, closeMenu } = current();
    rerender(dataWith({ tagsByName: new Map([[B.path, ['x']]]) }));
    assert.equal(current().openMenu, openMenu);
    assert.equal(current().closeMenu, closeMenu);
  });
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
});
afterEach(() => cleanup());
after(() => cleanupDom?.());
