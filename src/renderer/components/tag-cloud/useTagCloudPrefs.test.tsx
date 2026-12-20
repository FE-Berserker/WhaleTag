import globalJsdom from 'global-jsdom';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useTagCloudPrefs } from './useTagCloudPrefs';

type TestingLibrary = typeof import('@testing-library/react');
let renderHook: TestingLibrary['renderHook'];
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ renderHook, act, cleanup } = await import('@testing-library/react'));
});
afterEach(() => cleanup());
// Every test starts with nothing stored: a view unmounted writes the preferences of its location at once.
beforeEach(() => localStorage.clear());
after(() => cleanupDom?.());

const KEY = 'whale.tagCloud.';
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const read = (id: string) => JSON.parse(localStorage.getItem(KEY + id) ?? 'null') as Record<string, unknown> | null;

function mount(id: string | undefined) {
  return renderHook((props: { id: string | undefined }) => useTagCloudPrefs(props.id), {
    initialProps: { id },
  });
}

describe('useTagCloudPrefs', () => {
  it('starts from the defaults when the location has no stored preferences', () => {
    const { result } = mount('loc-1');
    assert.deepEqual(result.current.shown, ['rating']);
    assert.equal(result.current.shape, 'circle');
    assert.equal(result.current.maxWordsIdx, 2);
    assert.equal(result.current.layoutAnimation, true);
    assert.equal(result.current.view, 'cloud');
  });

  it('restores what the location stored', () => {
    localStorage.setItem(
      KEY + 'loc-1',
      JSON.stringify({ shown: ['rating', 'geo'], shape: 'star', maxWordsIdx: 0, layoutAnimation: false, view: 'matrix' })
    );
    const { result } = mount('loc-1');
    assert.deepEqual(result.current.shown, ['rating', 'geo']);
    assert.equal(result.current.shape, 'star');
    assert.equal(result.current.maxWordsIdx, 0);
    assert.equal(result.current.layoutAnimation, false);
    assert.equal(result.current.view, 'matrix');
  });

  it('keeps the defaults where a stored value is corrupt or out of range, and accepts an empty selection', () => {
    localStorage.setItem(
      KEY + 'loc-1',
      JSON.stringify({ shown: ['geo', 'since-removed', 3], shape: 'hexagon', maxWordsIdx: 99, layoutAnimation: 'yes', view: 'table' })
    );
    const { result } = mount('loc-1');
    assert.deepEqual(result.current.shown, ['geo']);
    assert.equal(result.current.shape, 'circle');
    assert.equal(result.current.maxWordsIdx, 2);
    assert.equal(result.current.layoutAnimation, true);
    assert.equal(result.current.view, 'cloud');
  });

  it('keeps an empty selection, which is a choice and not a corrupt value', () => {
    localStorage.setItem(KEY + 'loc-1', JSON.stringify({ shown: [] }));
    const { result } = mount('loc-1');
    assert.deepEqual(result.current.shown, []);
  });

  it('writes a change 200 ms after it, once the toggling has settled', async () => {
    const { result } = mount('loc-1');
    act(() => result.current.setView('matrix'));
    assert.equal(localStorage.getItem(KEY + 'loc-1'), null);
    await act(async () => {
      await sleep(260);
    });
    assert.equal(read('loc-1')?.view, 'matrix');
  });

  it('writes at once when the view unmounts inside the debounce window', async () => {
    const { result, unmount } = mount('loc-1');
    act(() => result.current.setShape('square'));
    unmount();
    assert.equal(read('loc-1')?.shape, 'square');
  });

  it('writes the location left at once, and restores what the location come to has stored', async () => {
    localStorage.setItem(KEY + 'loc-2', JSON.stringify({ shape: 'pentagon' }));
    const { result, rerender } = mount('loc-1');
    act(() => result.current.setView('matrix'));
    rerender({ id: 'loc-2' });
    assert.equal(read('loc-1')?.view, 'matrix');
    assert.equal(result.current.shape, 'pentagon');
    // What the location never stored carries over from the location before, as it does
    // for a location that has nothing stored at all.
    assert.equal(result.current.view, 'matrix');
  });

  it('reads and writes nothing without a location', async () => {
    localStorage.setItem(KEY + 'loc-1', JSON.stringify({ shape: 'star' }));
    const { result, unmount } = mount(undefined);
    act(() => result.current.setView('matrix'));
    await act(async () => {
      await sleep(260);
    });
    unmount();
    assert.equal(localStorage.length, 1);
    assert.equal(read('loc-1')?.shape, 'star');
  });
});
