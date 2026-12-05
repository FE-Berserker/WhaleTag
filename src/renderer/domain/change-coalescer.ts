/**
 * Change coalescer — a trailing debounce with a max-wait cap.
 *
 * A pure trailing debounce (timer reset on every event) never fires while
 * events keep arriving faster than the delay: under sustained churn (a
 * download in progress, `npm install`, a git clone in another window) the UI
 * would starve and only catch up once the burst ends. This coalescer arms
 * TWO timers per burst instead:
 *
 *  - a debounce timer, re-armed on every `push()` — fires `debounceMs` after
 *    the LAST push, i.e. as soon as the burst ends;
 *  - a max-wait timer, armed once at the FIRST push of a burst — fires
 *    `maxWaitMs` later even if pushes keep coming.
 *
 * Whichever fires first cancels the other and calls `flush()` exactly once,
 * so a burst costs one flush and no burst is delayed by more than
 * `maxWaitMs`.
 *
 * The module has no clock of its own: the timer functions are injectable
 * (defaulting to the global `setTimeout` / `clearTimeout`), which is what
 * lets the tests drive a hand-rolled scheduler instead of real time.
 */

/** Timer handle type of the global timers (`number` in a browser / renderer). */
export type GlobalTimerHandle = ReturnType<typeof setTimeout>;

export interface ChangeCoalescerOptions<T = GlobalTimerHandle> {
  /** Quiet period required after the last change before the flush runs. */
  debounceMs: number;
  /**
   * Upper bound on how long a burst may delay the flush. `<= 0` disables the
   * cap (plain trailing debounce).
   */
  maxWaitMs: number;
  setTimer?: (fn: () => void, ms: number) => T;
  clearTimer?: (handle: T) => void;
}

export interface ChangeCoalescer {
  /** Records a change and (re)arms the timers. */
  push(): void;
  /** Drops a pending flush. Idempotent. */
  cancel(): void;
  /** True while a flush is scheduled and has not been delivered yet. */
  readonly pending: boolean;
}

export function createChangeCoalescer<T = GlobalTimerHandle>(
  flush: () => void,
  options: ChangeCoalescerOptions<T>
): ChangeCoalescer {
  const { debounceMs, maxWaitMs } = options;
  const setTimer: (fn: () => void, ms: number) => T =
    options.setTimer ?? ((fn, ms) => setTimeout(fn, ms) as unknown as T);
  const clearTimer: (handle: T) => void =
    options.clearTimer ?? ((handle) => clearTimeout(handle as unknown as GlobalTimerHandle));

  let debounceTimer: T | null = null;
  let maxWaitTimer: T | null = null;
  // Identity of the burst the armed timers belong to. Every timer callback
  // carries the id that was current when it was armed, and the id is bumped
  // the moment a burst ends (flushed or cancelled). A callback the runtime
  // had already queued when its burst ended therefore sees a stale id and
  // does nothing. Without the check such a callback would retire the timers
  // of the NEXT burst — one pushed between the flush and the stale callback
  // — and flush it at once. The two timers come due close together whenever
  // a burst ends near its cap, so the ordering is a real one.
  let burst = 0;

  const fire = (owner: number): void => {
    if (owner !== burst) return;
    const debounce = debounceTimer;
    const maxWait = maxWaitTimer;
    debounceTimer = null;
    maxWaitTimer = null;
    // Nothing armed: the burst was already retired.
    if (debounce === null && maxWait === null) return;
    // Retire the timer that did not win (clearing the one currently firing is
    // a no-op) so nothing is left armed after a flush.
    if (debounce !== null) clearTimer(debounce);
    if (maxWait !== null) clearTimer(maxWait);
    // The burst is over before `flush()` runs: a `push()` made from inside
    // the callback starts a new burst instead of joining one that is ending.
    burst += 1;
    flush();
  };

  return {
    push() {
      // Both timers are stamped with the burst they are armed for. (An
      // arrow that read `burst` when it ran would always see the current
      // one and the stale check in `fire` would never trip.)
      const owner = burst;
      if (debounceTimer !== null) clearTimer(debounceTimer);
      debounceTimer = setTimer(() => fire(owner), debounceMs);
      if (maxWaitMs > 0 && maxWaitTimer === null) {
        maxWaitTimer = setTimer(() => fire(owner), maxWaitMs);
      }
    },
    cancel() {
      if (debounceTimer !== null) {
        clearTimer(debounceTimer);
        debounceTimer = null;
      }
      if (maxWaitTimer !== null) {
        clearTimer(maxWaitTimer);
        maxWaitTimer = null;
      }
      burst += 1;
    },
    get pending() {
      return debounceTimer !== null;
    },
  };
}
