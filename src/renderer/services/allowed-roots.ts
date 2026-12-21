import { ipcApi } from './ipc-api';

/**
 * Tracks the most recent `setAllowedRoots` IPC so callers can await it before
 * issuing write-side IPCs (notably `index:build` / `tagLibrary:read`) that
 * consult `assertWithinAllowedRoot`.
 *
 * Why this exists: React fires child useEffects BEFORE their parents on the
 * first mount, so a child that wants to `buildLocationIndex(root)` at startup
 * will dispatch its IPC before Root's effect has called `setAllowedRoots`.
 * Main's `assertWithinAllowedRoot` is fail-closed — empty allowedRoots means
 * "Refused: no configured locations" — and TaskReminder's deps don't change
 * after the failed first attempt, so the IPC is never retried. Recording the
 * in-flight promise here lets the child `await` the registration that the
 * parent effect already kicked off, with no race and no extra round trip.
 */
let inFlight: Promise<void> | null = null;

/**
 * Register the configured location roots (plus the read-only subset) with the
 * main process and remember the promise. Drop-in replacement for the bare
 * `ipcApi.setAllowedRoots` call from `Root.tsx`.
 *
 * The read-only subset is what makes "read-only" a real boundary: the main
 * process refuses writes inside those roots even when the IPC came from a
 * compromised renderer or an approved MCP tool.
 */
export function setAllowedRootsAndWait(
  roots: string[],
  readOnlyRoots: string[] = []
): Promise<void> {
  inFlight = ipcApi.setAllowedRoots(roots, readOnlyRoots);
  // Swallow unhandled rejection noise if a caller forgets to await — Root.tsx
  // intentionally fires-and-forgets the result. The Promise we hand back still
  // rejects, so any caller that DOES await it (e.g. TaskReminder) sees the
  // real failure.
  inFlight.catch(() => undefined);
  return inFlight;
}

/**
 * Resolve once the most recent `setAllowedRoots` call has completed. Returns
 * an already-resolved promise when no registration is in flight (i.e. nothing
 * has called `setAllowedRootsAndWait` yet — typically only on the very first
 * render before Root's effect runs; callers should guard accordingly).
 *
 * Every call yields one microtask: React fires child effects BEFORE the
 * parent's, so a child would otherwise look up `inFlight` before `Root` has
 * pushed a new location's roots. This matters both on first mount and when a
 * location is added while a previous registration has already resolved. The
 * parent effect runs first (effects of one commit flush synchronously,
 * microtasks drain afterwards), after which the latest `inFlight` is captured.
 */
export async function waitForAllowedRoots(): Promise<void> {
  // A previous registration may already have resolved while the parent is
  // about to register a newly-added location in the same effect flush. Always
  // yield before capturing `inFlight`, so a child never waits for stale roots.
  await Promise.resolve();
  return inFlight ?? Promise.resolve();
}
