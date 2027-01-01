/**
 * Co-located tests for the visible window extracted from `FileList.tsx` into
 * `file-list/useVisibleEntries.ts` (P2 FileList split): the tag-filtered list
 * and the two O(1) lookups the cells and the perspectives use instead of
 * scanning `visible`. Probe pattern as in `useFileListSelection.test.tsx`.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DirEntry } from '../../../shared/ipc-types';
import {
  useVisibleEntries,
  type VisibleEntries,
} from './useVisibleEntries';

type TestingLibrary = typeof import('@testing-library/react');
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
    extension: '',
  };
}

const A = entry('a.txt');
const B = entry('b.txt');
const C = entry('c.txt');
const ENTRIES = [A, B, C];
// Keyed by path, the way DirectoryContentContext delivers it.
const TAGS: ReadonlyMap<string, readonly string[]> = new Map([
  [A.path, ['red']],
  [B.path, ['blue']],
]);

interface ProbeProps {
  entries: DirEntry[];
  tagsByName: ReadonlyMap<string, readonly string[]>;
  activeTag: string | null;
  seen: { current: VisibleEntries | null };
}

function Probe({ entries, tagsByName, activeTag, seen }: ProbeProps) {
  seen.current = useVisibleEntries({ entries, tagsByName, activeTag });
  return null;
}

function mount(activeTag: string | null = null) {
  const seen = { current: null as VisibleEntries | null };
  const view = render(
    <Probe
      entries={ENTRIES}
      tagsByName={TAGS}
      activeTag={activeTag}
      seen={seen}
    />
  );
  const current = () => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  return { view, seen, current };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, render } = await import('@testing-library/react'));
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('useVisibleEntries', () => {
  it('shares the ordered media playlist with the lightbox across view changes', () => {
    const entries = [entry('01.png'), entry('02.txt'), entry('03.mp4')];
    let value!: VisibleEntries;
    function Scope({ gallery }: { gallery: boolean }) {
      value = useVisibleEntries({ entries, tagsByName: TAGS, activeTag: null, gallery });
      return null;
    }
    const view = render(<Scope gallery={false} />);
    const playlist = value.getMediaEntries();
    assert.deepEqual(playlist, [entries[0], entries[2]]);
    assert.equal(value.visible, entries);
    view.rerender(<Scope gallery />);
    assert.equal(value.visible, playlist);
    assert.equal(value.entryIndex(entries[2].path), 1);
    assert.equal(value.entryIndex(entries[1].path), -1);
  });

  it('defers the media scan until first use and invalidates it after filtering', () => {
    let reads = 0;
    const first = { ...entry('x.jpg'), get name() { reads++; return 'x.jpg'; } };
    const entries = [first, entry('y.png')];
    const tagsByName = new Map([[first.path, ['red']]]);
    let value!: VisibleEntries;
    function Scope({ tag }: { tag: string | null }) {
      value = useVisibleEntries({ entries, tagsByName, activeTag: tag });
      return null;
    }
    const view = render(<Scope tag={null} />);
    assert.equal(reads, 0);
    const list = value.getMediaEntries();
    assert.equal(list.length, 2);
    const afterScan = reads;
    assert.ok(afterScan > 0);
    view.rerender(<Scope tag={null} />);
    assert.equal(value.getMediaEntries(), list);
    view.rerender(<Scope tag="red" />);
    assert.equal(reads, afterScan);
    const filtered = value.getMediaEntries();
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0], first);
  });

  it('shows every entry — the same array — while no filter is active', () => {
    const { current } = mount();
    assert.equal(current().visible, ENTRIES);
  });

  it('keeps only the entries carrying the active tag', () => {
    const { current } = mount('red');
    assert.deepEqual(current().visible, [A]);
  });

  it('resolves a visible path to its entry, and nothing for the rest', () => {
    const all = mount().current();
    assert.equal(all.resolveEntry(B.path), B);
    assert.equal(all.resolveEntry('/root/missing.txt'), undefined);

    const filtered = mount('red').current();
    assert.equal(filtered.resolveEntry(A.path), A);
    assert.equal(filtered.resolveEntry(B.path), undefined);
  });

  it('gives the index inside the filtered list, -1 for anything else', () => {
    const all = mount().current();
    assert.equal(all.entryIndex(A.path), 0);
    assert.equal(all.entryIndex(C.path), 2);

    const filtered = mount('red').current();
    assert.equal(filtered.entryIndex(A.path), 0);
    assert.equal(filtered.entryIndex(B.path), -1);
    assert.equal(filtered.entryIndex('/root/missing.txt'), -1);
  });

  it('keeps the list and both lookups identical across an unrelated re-render', () => {
    const { view, seen, current } = mount();
    const first = current();
    view.rerender(
      <Probe
        entries={ENTRIES}
        tagsByName={TAGS}
        activeTag={null}
        seen={seen}
      />
    );
    assert.equal(current().visible, first.visible);
    assert.equal(current().resolveEntry, first.resolveEntry);
    assert.equal(current().entryIndex, first.entryIndex);

    view.rerender(
      <Probe
        entries={ENTRIES}
        tagsByName={TAGS}
        activeTag="blue"
        seen={seen}
      />
    );
    assert.deepEqual(current().visible, [B]);
    assert.notEqual(current().visible, first.visible);
  });
});
