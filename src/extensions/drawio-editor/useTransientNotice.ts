import { useCallback, useEffect, useRef, useState } from 'react';

/** How long a notice stays up when nobody dismisses it. */
export const NOTICE_MS = 6000;

export interface TransientNotice {
  /** A new number for every notice, so the same text shown twice is still a new notice. */
  id: number;
  text: string;
}

/**
 * A message shown inside the extension iframe for a while and then taken
 * down on its own; a click, a newer notice or the iframe going away ends it
 * sooner (docs/10 §10).
 *
 * The extension iframe has no channel to the host's notice system, and a
 * blocking `alert()` would freeze the whole editor — including the host's
 * keyboard handling — until somebody answers a dialog that a background
 * window may not even bring forward. The notice is plain DOM in this
 * document: it covers no input of its own and leaves the editor usable.
 */
export function useTransientNotice(durationMs: number = NOTICE_MS) {
  const [notice, setNotice] = useState<TransientNotice | null>(null);
  const timerRef = useRef<number | null>(null);
  const nextIdRef = useRef(0);

  const dismiss = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setNotice(null);
  }, []);

  const show = useCallback(
    (text: string) => {
      nextIdRef.current += 1;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      setNotice({ id: nextIdRef.current, text });
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setNotice(null);
      }, durationMs);
    },
    [durationMs]
  );

  // The iframe can be closed while a notice is up: its timer must not fire
  // into an unmounted tree.
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    []
  );

  return { notice, show, dismiss };
}
