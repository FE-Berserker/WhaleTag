import { useEffect, useState, type MutableRefObject } from 'react';

/** How long the extension iframe may take to post `ready` before the host
 *  shows a retry-able failure instead of an indefinite spinner. */
const READY_TIMEOUT_MS = 12_000;

/**
 * Boot state of the extension iframe: `ready` once it posted `ready`, the
 * watchdog that turns a silent boot into a retry-able failure, and
 * `retryExtensionLoad`, which remounts the iframe and forgets the document
 * version and self-write snapshot of the failed attempt (both refs live in
 * the host and are shared with the envelope, save and listener hooks).
 */
export function useExtensionBoot({
  latestRevisionRef,
  lastWrittenContentRef,
}: {
  latestRevisionRef: MutableRefObject<number | undefined>;
  lastWrittenContentRef: MutableRefObject<string | null>;
}) {
  const [ready, setReady] = useState(false);
  // Boot watchdog: the iframe must post `ready` within READY_TIMEOUT_MS of
  // mount, else show a retry-able failure instead of a permanent blank area
  // (extension crash / CSP block / protocol error all look identical from
  // the outside). `retryKey` remounts the iframe for a fresh boot.
  const [loadFailed, setLoadFailed] = useState(false);
  const [retryKey, setRetryKey] = useState(0);

  // Boot-watchdog timer: pending until `ready` (or the user retried into a
  // failure); remounting the iframe (retryKey bump) re-arms it.
  useEffect(() => {
    if (ready || loadFailed) return;
    const timer = setTimeout(() => setLoadFailed(true), READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [ready, loadFailed, retryKey]);

  const retryExtensionLoad = () => {
    latestRevisionRef.current = undefined;
    lastWrittenContentRef.current = null;
    setReady(false);
    setLoadFailed(false);
    setRetryKey((k) => k + 1);
  };

  return {
    ready,
    setReady,
    loadFailed,
    setLoadFailed,
    retryKey,
    retryExtensionLoad,
  };
}
