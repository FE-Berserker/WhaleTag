import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import globalJsdom from 'global-jsdom';
import type { TFunction } from 'i18next';
import type { DirEntry } from '../../../shared/ipc-types';
import { useFileListSelection } from './useFileListSelection';
import { useSearchResultReveal } from './useSearchResultReveal';

type TestingLibrary = typeof import('@testing-library/react');
let renderHook: TestingLibrary['renderHook'];
let cleanup: TestingLibrary['cleanup'];
let cleanupDom: () => void;
before(async () => {
  cleanupDom = globalJsdom();
  ({ renderHook, cleanup } = await import('@testing-library/react'));
});
afterEach(() => cleanup());
after(() => cleanupDom());

const entry = { path: '/lib/b/note.txt' } as DirEntry;
const entries = [{ path: '/lib/a/note.txt' } as DirEntry, entry];
const entryIndex = (path: string) => entries.findIndex((e) => e.path === path);
const t = ((key: string) => key) as TFunction;

describe('search result reveal', () => {
  it('waits for loading, selects by full path once, and scrolls again on a repeated hit', () => {
    const scrolls: number[] = [];
    const container = document.createElement('div');
    container.tabIndex = -1;
    document.body.appendChild(container);
    const target = { path: entry.path };
    const initialProps = { reveal: target, loading: true };
    const view = renderHook(({ reveal, loading }: typeof initialProps) => {
      const selection = useFileListSelection({
        visible: entries, currentDirectoryPath: '/lib', entryIndex,
        virtualized: true, ensureTrayVisible: () => undefined,
      });
      useSearchResultReveal({
        reveal, loading, error: null, entries, entryIndex, viewMode: 'list', truncated: false,
        focusIndex: selection.focusIndex, selectRow: selection.selectRow,
        scrollToIndex: (i) => scrolls.push(i), containerRef: { current: container },
        showNotice: (text) => assert.fail(text), t,
      });
      return selection;
    }, { initialProps });
    assert.equal(view.result.current.focusIndex, null);
    view.rerender({ reveal: target, loading: false });
    assert.equal(view.result.current.focusIndex, 1);
    assert.deepEqual(view.result.current.selectedEntries, [entry]);
    assert.ok(document.activeElement === container);
    view.rerender(initialProps);
    view.rerender({ reveal: target, loading: false });
    assert.deepEqual(scrolls, []);
    view.rerender({ reveal: { ...target }, loading: false });
    assert.deepEqual(scrolls, [1]);
    container.remove();
  });

  it('explains unavailable results and offers the original path without selecting another row', () => {
    const notices: unknown[] = [];
    const cases = [
      { entries, expected: 'searchHitFiltered' },
      { entries: [], expected: 'searchHitTruncated' },
      { entries: [], expected: 'searchHitMissing' },
      { entries, expected: 'searchHitOtherView' },
    ];
    for (const item of cases) {
      renderHook(() => useSearchResultReveal({
        reveal: { path: entry.path }, loading: false, error: null, entries: item.entries,
        entryIndex: item.expected === 'searchHitOtherView' ? entryIndex : () => -1,
        viewMode: item.expected === 'searchHitOtherView' ? 'calendar' : 'grid',
        truncated: item.expected === 'searchHitTruncated', focusIndex: null,
        selectRow: () => assert.fail('unexpected selection'),
        scrollToIndex: () => assert.fail('unexpected scroll'),
        containerRef: { current: null }, t,
        showNotice: (...args) => notices.push(args),
      }));
      assert.deepEqual(notices.pop(), [item.expected, 'warning', { revealPath: entry.path }]);
    }
  });
});
