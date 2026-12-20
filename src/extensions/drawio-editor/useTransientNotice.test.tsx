import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useTransientNotice } from './useTransientNotice';

/**
 * The timers of `window` under this harness: the code under test schedules
 * on `window.setTimeout` (the extension convention), which is jsdom's own
 * and not the one `mock.timers` replaces.
 */
function installFakeTimers() {
  const pending = new Map<number, { at: number; fn: () => void }>();
  const original = {
    set: window.setTimeout,
    clear: window.clearTimeout,
  };
  let now = 0;
  let nextId = 0;
  window.setTimeout = ((fn: () => void, ms?: number) => {
    nextId += 1;
    pending.set(nextId, { at: now + (ms ?? 0), fn });
    return nextId;
  }) as unknown as typeof window.setTimeout;
  window.clearTimeout = ((id?: number) => {
    if (id !== undefined) pending.delete(id);
  }) as unknown as typeof window.clearTimeout;
  return {
    advance(ms: number) {
      now += ms;
      const due = [...pending].sort((a, b) => a[1].at - b[1].at);
      for (const [id, timer] of due) {
        if (timer.at <= now && pending.delete(id)) {
          act(() => {
            timer.fn();
          });
        }
      }
    },
    pendingCount: () => pending.size,
    restore() {
      window.setTimeout = original.set;
      window.clearTimeout = original.clear;
    },
  };
}

function Probe({ duration }: { duration: number }) {
  const { notice, show, dismiss } = useTransientNotice(duration);
  return (
    <div>
      <button type="button" onClick={() => show('first')}>
        show-first
      </button>
      <button type="button" onClick={() => show('second')}>
        show-second
      </button>
      <button type="button" onClick={dismiss}>
        dismiss
      </button>
      {notice && <span data-testid="notice">{notice.text}</span>}
    </div>
  );
}

describe('useTransientNotice', () => {
  let jsdomCleanup: (() => void) | null = null;

  before(() => {
    jsdomCleanup = globalJsdom() as unknown as () => void;
  });

  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
  });

  after(() => {
    jsdomCleanup?.();
  });

  it('shows a notice and takes it down by itself once its time is up', () => {
    const timers = installFakeTimers();
    try {
      const view = render(<Probe duration={5000} />);
      assert.equal(view.queryByTestId('notice'), null);

      fireEvent.click(view.getByText('show-first'));
      assert.equal(view.getByTestId('notice').textContent, 'first');
      assert.equal(timers.pendingCount(), 1, 'one auto-dismiss timer is armed');

      timers.advance(4999);
      assert.ok(view.queryByTestId('notice'), 'not removed a moment too early');

      timers.advance(1);
      assert.equal(view.queryByTestId('notice'), null, 'removed when its time is up');
      assert.equal(timers.pendingCount(), 0, 'the spent timer is gone');
    } finally {
      timers.restore();
    }
  });

  it('lets a newer notice replace the current one and starts its time afresh', () => {
    const timers = installFakeTimers();
    try {
      const view = render(<Probe duration={5000} />);

      fireEvent.click(view.getByText('show-first'));
      timers.advance(4000);
      fireEvent.click(view.getByText('show-second'));
      assert.equal(view.getByTestId('notice').textContent, 'second');
      assert.equal(timers.pendingCount(), 1, "the first notice's timer is cancelled");

      // 4000 + 4000 = 8000 since the first notice: past its own time, but
      // the second notice has only been up for 4000.
      timers.advance(4000);
      assert.equal(
        view.getByTestId('notice').textContent,
        'second',
        'the second notice keeps its full time'
      );

      timers.advance(1000);
      assert.equal(view.queryByTestId('notice'), null);
    } finally {
      timers.restore();
    }
  });

  it('dismisses at once on request and leaves no timer behind', () => {
    const timers = installFakeTimers();
    try {
      const view = render(<Probe duration={5000} />);

      fireEvent.click(view.getByText('show-first'));
      fireEvent.click(view.getByText('dismiss'));
      assert.equal(view.queryByTestId('notice'), null);
      assert.equal(timers.pendingCount(), 0);

      // A cancelled timer must not take down a notice shown later.
      fireEvent.click(view.getByText('show-second'));
      timers.advance(10_000);
      assert.equal(view.queryByTestId('notice'), null, 'the later notice still expires');
    } finally {
      timers.restore();
    }
  });

  it('cancels the pending timer when its component goes away', () => {
    const timers = installFakeTimers();
    try {
      const view = render(<Probe duration={5000} />);
      fireEvent.click(view.getByText('show-first'));
      assert.equal(timers.pendingCount(), 1);

      view.unmount();
      assert.equal(timers.pendingCount(), 0, 'nothing is left to fire into the unmounted tree');
    } finally {
      timers.restore();
    }
  });
});
