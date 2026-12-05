import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createChangeCoalescer } from './change-coalescer';

/**
 * Deterministic scheduler: `advance(ms)` runs every job whose due time is
 * reached, in (due time, insertion) order, moving the clock to each job's
 * due time first — the same observable order as real timers.
 */
interface FakeScheduler {
  setTimer: (fn: () => void, ms: number) => number;
  clearTimer: (handle: number) => void;
  advance: (ms: number) => void;
  readonly scheduled: number;
}

function fakeScheduler(): FakeScheduler {
  interface Job {
    id: number;
    at: number;
    fn: () => void;
  }
  let now = 0;
  let nextId = 1;
  const jobs = new Map<number, Job>();
  return {
    setTimer(fn, ms) {
      const id = nextId++;
      jobs.set(id, { id, at: now + ms, fn });
      return id;
    },
    clearTimer(handle) {
      jobs.delete(handle);
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        const due = [...jobs.values()]
          .filter((j) => j.at <= target)
          .sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!due) break;
        now = due.at;
        jobs.delete(due.id);
        due.fn();
      }
      now = target;
    },
    get scheduled() {
      return jobs.size;
    },
  };
}

describe('createChangeCoalescer', () => {
  const DEBOUNCE = 300;
  const MAX_WAIT = 1000;

  function rig() {
    const clock = fakeScheduler();
    let flushes = 0;
    const coalescer = createChangeCoalescer(
      () => {
        flushes += 1;
      },
      {
        debounceMs: DEBOUNCE,
        maxWaitMs: MAX_WAIT,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
      }
    );
    return { clock, coalescer, flushes: () => flushes };
  }

  it('flushes once, after the quiet period that follows the last change', () => {
    const { clock, coalescer, flushes } = rig();
    coalescer.push();
    clock.advance(100);
    coalescer.push();
    clock.advance(50);
    coalescer.push();

    // 150 ms since the first push, but only 0 ms since the last one.
    clock.advance(DEBOUNCE - 1);
    assert.equal(flushes(), 0);
    assert.equal(coalescer.pending, true);

    clock.advance(1);
    assert.equal(flushes(), 1);
    assert.equal(coalescer.pending, false);
    // Both timers are gone — nothing fires a second time later.
    assert.equal(clock.scheduled, 0);
    clock.advance(MAX_WAIT * 2);
    assert.equal(flushes(), 1);
  });

  it('caps the delay: a burst that never goes quiet still flushes every maxWaitMs', () => {
    const { clock, coalescer, flushes } = rig();
    // A change every 100 ms forever — a pure trailing debounce would never fire.
    for (let t = 0; t < 2000; t += 100) {
      coalescer.push();
      clock.advance(100);
      if (t < 900) assert.equal(flushes(), 0, `no flush before maxWait (t=${t})`);
    }
    // First flush at t = 1000 (first push + maxWait), second at t = 2000.
    assert.equal(flushes(), 2);
    // The debounce timer that lost each race is retired, not left armed.
    assert.equal(clock.scheduled, 0);
  });

  it('arms the max-wait timer per burst: after a flush the next burst gets a fresh cap', () => {
    const { clock, coalescer, flushes } = rig();
    coalescer.push();
    clock.advance(DEBOUNCE); // burst ends the normal way
    assert.equal(flushes(), 1);

    // Second burst, sustained: must flush at 1000 ms after ITS first push,
    // not inherit the already-consumed cap of the first burst.
    coalescer.push();
    for (let t = 0; t < 950; t += 50) {
      clock.advance(50);
      coalescer.push();
    }
    assert.equal(flushes(), 1);
    clock.advance(50);
    assert.equal(flushes(), 2);
  });

  it('cancel() drops the pending flush and leaves no timers behind', () => {
    const { clock, coalescer, flushes } = rig();
    coalescer.push();
    assert.equal(coalescer.pending, true);
    coalescer.cancel();
    assert.equal(coalescer.pending, false);
    assert.equal(clock.scheduled, 0);

    clock.advance(MAX_WAIT * 3);
    assert.equal(flushes(), 0);
    // Idempotent.
    coalescer.cancel();
    assert.equal(clock.scheduled, 0);
  });

  it('ignores a timer callback that was already queued when cancel() ran', () => {
    // Real runtimes can have a timer task queued behind the task that calls
    // cancel(); it must not flush an empty burst.
    const queued: Array<() => void> = [];
    let nextHandle = 0;
    let flushes = 0;
    const coalescer = createChangeCoalescer(
      () => {
        flushes += 1;
      },
      {
        debounceMs: DEBOUNCE,
        maxWaitMs: MAX_WAIT,
        setTimer: (fn) => {
          queued.push(fn);
          return ++nextHandle;
        },
        clearTimer: () => undefined,
      }
    );
    coalescer.push();
    assert.equal(queued.length, 2, 'debounce + max-wait both armed');
    coalescer.cancel();
    for (const fire of queued) fire();
    assert.equal(flushes, 0);
  });

  it('a stale max-wait callback queued behind the debounce flush leaves the next burst alone', () => {
    // A burst that ends near its cap has both timers due almost together.
    // With the debounce winning, the runtime may already hold the max-wait
    // task in its queue; a push landing before that task runs starts the
    // NEXT burst, and the stale task must neither flush it early nor disarm it.
    const queued: Array<() => void> = [];
    let flushes = 0;
    const coalescer = createChangeCoalescer(
      () => {
        flushes += 1;
      },
      {
        debounceMs: DEBOUNCE,
        maxWaitMs: MAX_WAIT,
        setTimer: (fn) => {
          queued.push(fn);
          return queued.length;
        },
        clearTimer: () => undefined,
      }
    );
    coalescer.push();
    const [debounce1, maxWait1] = queued.splice(0);
    debounce1();
    assert.equal(flushes, 1);

    coalescer.push();
    const [debounce2, maxWait2] = queued.splice(0);
    maxWait1();
    assert.equal(flushes, 1, 'the stale callback must not flush the new burst');
    assert.equal(coalescer.pending, true, 'nor retire its timers');

    debounce2();
    assert.equal(flushes, 2, 'the new burst still flushes on its own schedule');
    maxWait2();
    assert.equal(flushes, 2, 'and exactly once');
    assert.equal(coalescer.pending, false);
  });

  it('a push made from inside the flush starts a new burst that still fires', () => {
    const queued: Array<() => void> = [];
    let flushes = 0;
    let rearm = true;
    const coalescer = createChangeCoalescer(
      () => {
        flushes += 1;
        if (rearm) {
          rearm = false;
          coalescer.push();
        }
      },
      {
        debounceMs: DEBOUNCE,
        maxWaitMs: MAX_WAIT,
        setTimer: (fn) => {
          queued.push(fn);
          return queued.length;
        },
        clearTimer: () => undefined,
      }
    );
    coalescer.push();
    const [debounce1, maxWait1] = queued.splice(0);
    debounce1();
    assert.equal(flushes, 1);
    assert.equal(coalescer.pending, true, 'the push made during the flush is armed');

    const [debounce2, maxWait2] = queued.splice(0);
    maxWait1();
    assert.equal(flushes, 1, 'the stale max-wait of the first burst is ignored');
    debounce2();
    assert.equal(flushes, 2);
    maxWait2();
    assert.equal(flushes, 2);
    assert.equal(coalescer.pending, false);
  });

  it('flushes at maxWait when the cap is shorter than the debounce', () => {
    const clock = fakeScheduler();
    let flushes = 0;
    const coalescer = createChangeCoalescer(
      () => {
        flushes += 1;
      },
      { debounceMs: DEBOUNCE, maxWaitMs: 100, setTimer: clock.setTimer, clearTimer: clock.clearTimer }
    );
    coalescer.push();
    clock.advance(100);
    assert.equal(flushes, 1, 'the cap fires first');
    assert.equal(coalescer.pending, false);
    assert.equal(clock.scheduled, 0, 'the debounce timer is retired with it');
    clock.advance(DEBOUNCE * 2);
    assert.equal(flushes, 1);
  });

  it('treats a non-positive debounce as flush-on-next-tick, never synchronously', () => {
    const clock = fakeScheduler();
    let flushes = 0;
    const coalescer = createChangeCoalescer(
      () => {
        flushes += 1;
      },
      { debounceMs: 0, maxWaitMs: 0, setTimer: clock.setTimer, clearTimer: clock.clearTimer }
    );
    coalescer.push();
    coalescer.push();
    assert.equal(flushes, 0, 'push() never flushes inline');
    clock.advance(0);
    assert.equal(flushes, 1, 'two pushes in one tick cost one flush');
    assert.equal(clock.scheduled, 0);
  });

  it('degrades to a plain trailing debounce when maxWaitMs is not positive', () => {
    const clock = fakeScheduler();
    let flushes = 0;
    const coalescer = createChangeCoalescer(
      () => {
        flushes += 1;
      },
      { debounceMs: DEBOUNCE, maxWaitMs: 0, setTimer: clock.setTimer, clearTimer: clock.clearTimer }
    );
    for (let t = 0; t < 2000; t += 100) {
      coalescer.push();
      clock.advance(100);
    }
    assert.equal(flushes, 0, 'never quiet, never flushed');
    clock.advance(DEBOUNCE);
    assert.equal(flushes, 1);
  });
});
