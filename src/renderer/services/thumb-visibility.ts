/**
 * Visible list/grid rows follow their own scrollport. Other views share
 * one IntersectionObserver.
 *
 * `ThumbIcon` gates its IPC on visibility: an off-screen cell asks for nothing,
 * and a cell that scrolls into view (plus a 200px lookahead, so the visible
 * area fills without a flash) enqueues its load. Every mounted cell used to
 * create its own observer — one per row in the list, per tile in the grid —
 * and tear it down again on unmount, which costs far more than the element it
 * watches. Here all cells share a single observer; a cell only registers its
 * callback and its element.
 */

import { trackThumbnail } from './thumbnail-viewport';

/** How far outside the viewport a cell may be and still count as visible. */
const LOOKAHEAD_MARGIN = '200px';

type VisibilityCallback = (visible: boolean, prefetch?: boolean) => void;

const callbacks = new Map<Element, VisibilityCallback>();
let observer: IntersectionObserver | null = null;

function ensureObserver(): IntersectionObserver {
  if (!observer) {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          callbacks.get(entry.target)?.(entry.isIntersecting);
        }
      },
      { rootMargin: LOOKAHEAD_MARGIN }
    );
  }
  return observer;
}

/**
 * Reports `el`'s visibility to `onVisibility` — `true` when it enters the
 * viewport (with the lookahead margin), `false` when it leaves. The observer
 * always delivers an initial report for a newly watched element, so a cell
 * that is already on screen hears back right away. Returns the detach
 * function, which acts once: a stale detach must not unregister a newer
 * callback the same element has since been given.
 */
export function observeThumbVisibility(
  el: Element,
  onVisibility: VisibilityCallback
): () => void {
  const root = el.closest?.<HTMLElement>('.file-viewport [role="list"], .file-viewport [role="grid"]');
  if (root && typeof ResizeObserver !== 'undefined') return trackThumbnail(root, el, onVisibility);
  callbacks.set(el, onVisibility);
  ensureObserver().observe(el);
  let attached = true;
  return () => {
    if (!attached) return;
    attached = false;
    // Never drop the shared observer: other cells are still using it.
    if (callbacks.get(el) !== onVisibility) return;
    observer?.unobserve(el);
    callbacks.delete(el);
  };
}
