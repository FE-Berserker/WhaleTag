/**
 * `useExtensionBoot` on its own, on mocked timers: the watchdog turns a silent
 * boot into a retry-able failure at 12 s — armed once per attempt, not again
 * on every render — a `ready` disarms it, and a retry forgets the failed
 * attempt (document revision, self-write snapshot) and re-arms it.
 */
import globalJsdom from 'global-jsdom';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { MutableRefObject } from 'react';

type TestingLibrary = typeof import('@testing-library/react');
type BootModule = typeof import('./useExtensionBoot');

let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];
let useExtensionBoot: BootModule['useExtensionBoot'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, renderHook } = await import('@testing-library/react'));
  ({ useExtensionBoot } = await import('./useExtensionBoot'));
});

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] });
});

afterEach(() => {
  mock.timers.reset();
  cleanup();
});

after(() => cleanupDom?.());

function mount() {
  // Both refs belong to the host; the hook only resets them on a retry.
  const latestRevisionRef: MutableRefObject<number | undefined> = {
    current: 3,
  };
  const lastWrittenContentRef: MutableRefObject<string | null> = {
    current: 'snapshot',
  };
  const view = renderHook(() =>
    useExtensionBoot({ latestRevisionRef, lastWrittenContentRef })
  );
  return { view, latestRevisionRef, lastWrittenContentRef };
}

type Mounted = ReturnType<typeof mount>;

/** Advance the mocked clock; whatever the timer does happens inside `act`. */
function tick(ms: number): void {
  act(() => {
    mock.timers.tick(ms);
  });
}

function bootState(mounted: Mounted) {
  const { ready, loadFailed, retryKey } = mounted.view.result.current;
  return { ready, loadFailed, retryKey };
}

describe('useExtensionBoot', () => {
  it('turns a silent boot into a retry-able failure after 12 s', () => {
    const mounted = mount();
    assert.deepEqual(bootState(mounted), { ready: false, loadFailed: false, retryKey: 0 });

    tick(11_999);
    assert.equal(mounted.view.result.current.loadFailed, false, 'one more second to go');

    tick(1);
    assert.equal(mounted.view.result.current.loadFailed, true);
    assert.equal(mounted.view.result.current.retryKey, 0, 'only a retry remounts the frame');
  });

  it('arms the watchdog once per attempt, not again on every render', () => {
    const mounted = mount();

    tick(6_000);
    mounted.view.rerender();
    tick(6_000);

    // Re-arming on the re-render would have pushed the deadline to 18 s.
    assert.equal(mounted.view.result.current.loadFailed, true);
    assert.equal(mounted.latestRevisionRef.current, 3, 'a timeout does not touch the refs');
    assert.equal(mounted.lastWrittenContentRef.current, 'snapshot');
  });

  it('disarms the watchdog once the frame posted ready', () => {
    const mounted = mount();

    tick(5_000);
    act(() => {
      mounted.view.result.current.setReady(true);
    });
    tick(60_000);

    assert.deepEqual(bootState(mounted), { ready: true, loadFailed: false, retryKey: 0 });
  });

  it('retry forgets the failed attempt and re-arms the watchdog', () => {
    const mounted = mount();
    tick(12_000);
    assert.equal(mounted.view.result.current.loadFailed, true);

    act(() => {
      mounted.view.result.current.retryExtensionLoad();
    });

    assert.equal(mounted.latestRevisionRef.current, undefined);
    assert.equal(mounted.lastWrittenContentRef.current, null);
    assert.deepEqual(bootState(mounted), {
      ready: false,
      loadFailed: false,
      retryKey: 1,
    });

    tick(11_999);
    assert.equal(mounted.view.result.current.loadFailed, false);
    tick(1);
    assert.equal(mounted.view.result.current.loadFailed, true, 'the new attempt gets its own watchdog');
  });
});
