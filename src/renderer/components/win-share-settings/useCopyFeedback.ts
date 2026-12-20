import { useEffect, useRef, useState } from 'react';

/** How long a copied value stays marked as copied. */
const COPY_FEEDBACK_MS = 1500;
/** Test-only override of the copy feedback timer; callers own restoring it. */
let copyFeedbackMs = COPY_FEEDBACK_MS;

/** Test hook: shorten the copy feedback timer. */
export function _setCopyFeedbackMsForTest(ms: number): void {
  copyFeedbackMs = ms;
}

/**
 * Marks the last copied thing (`address:<key>` or `user:<key>`) for a
 * moment, for the tooltip feedback of the copy buttons. One timer per key,
 * so ending one feedback does not end another's; all of them end when the
 * pane that copies goes away.
 */
export function useCopyFeedback(): { copied: string | null; flashCopied: (key: string) => void } {
  const [copied, setCopied] = useState<string | null>(null);
  /** One timer per copied thing, so ending one feedback does not end another's. */
  const timers = useRef(new Map<string, number>());

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) window.clearTimeout(timer);
      pending.clear();
    };
  }, []);

  /** Shows "copied" for a moment; a feedback of another key keeps its own timer. */
  const flashCopied = (key: string): void => {
    setCopied(key);
    const pending = timers.current;
    window.clearTimeout(pending.get(key));
    pending.set(
      key,
      window.setTimeout(() => {
        pending.delete(key);
        setCopied((current) => (current === key ? null : current));
      }, copyFeedbackMs)
    );
  };

  return { copied, flashCopied };
}
