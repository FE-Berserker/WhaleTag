import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];

import { _setCopyFeedbackMsForTest, useCopyFeedback } from './useCopyFeedback';

/** The feedback length the app ships with; restored after the last test. */
const SHIPPED_MS = 1500;
/** Long enough that a slow machine cannot blur the order of two timers. */
const MS = 300;

let cleanupDom: (() => void) | undefined;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Lets a timer fire and what it changes land. */
async function pass(ms: number): Promise<void> {
  await act(async () => {
    await sleep(ms);
  });
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, renderHook } = await import('@testing-library/react'));
  _setCopyFeedbackMsForTest(MS);
});
afterEach(() => cleanup());
after(() => {
  _setCopyFeedbackMsForTest(SHIPPED_MS);
  cleanupDom?.();
});

describe('win-share-settings/useCopyFeedback', () => {
  it('marks the last copied thing, then clears it by itself', async () => {
    const view = renderHook(() => useCopyFeedback());
    assert.equal(view.result.current.copied, null);
    act(() => view.result.current.flashCopied('address:1'));
    assert.equal(view.result.current.copied, 'address:1');
    await pass(MS + 150);
    assert.equal(view.result.current.copied, null);
  });

  it('ends every feedback on its own timer; one ending does not end another', async () => {
    const view = renderHook(() => useCopyFeedback());
    act(() => view.result.current.flashCopied('address:1'));
    await pass(MS / 2);
    act(() => view.result.current.flashCopied('user:2'));
    // The first feedback is over, the second is not.
    await pass(MS / 2 + 100);
    assert.equal(view.result.current.copied, 'user:2');
    await pass(MS);
    assert.equal(view.result.current.copied, null);
  });

  it('starts the timer over when the same thing is copied again', async () => {
    const view = renderHook(() => useCopyFeedback());
    act(() => view.result.current.flashCopied('address:1'));
    await pass(MS / 2);
    act(() => view.result.current.flashCopied('address:1'));
    await pass(MS / 2 + 100);
    assert.equal(view.result.current.copied, 'address:1', 'the first timer no longer ends it');
    await pass(MS);
    assert.equal(view.result.current.copied, null);
  });

  it('forgets its timers when the pane that copies goes away', () => {
    const cleared: unknown[] = [];
    const original = window.clearTimeout;
    window.clearTimeout = ((id?: unknown): void => {
      cleared.push(id);
      (original as (id?: unknown) => void)(id);
    }) as typeof window.clearTimeout;
    try {
      const view = renderHook(() => useCopyFeedback());
      act(() => view.result.current.flashCopied('address:1'));
      act(() => view.result.current.flashCopied('user:2'));
      view.unmount();
      const timers = cleared.filter((id) => typeof id === 'number');
      assert.equal(timers.length, 2, 'one timer was pending per copied thing');
      assert.ok(timers[0] !== timers[1], 'and they were two timers');
    } finally {
      window.clearTimeout = original;
    }
  });
});
