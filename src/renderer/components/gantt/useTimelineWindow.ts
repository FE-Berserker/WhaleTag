import { useEffect, useMemo, useState } from 'react';

import {
  DEFAULT_VIEWPORT_HEIGHT,
  ROW_HEIGHT,
  ROW_OVERSCAN,
  computeRenderRange,
} from './timelineLayout';

interface TimelineWindowOptions<T> {
  /** The forwarded scroller ref; the hook listens to its scroll events. */
  scrollerRef: { current: HTMLDivElement | null };
  /** The flattened rows (lanes already applied). */
  rows: T[];
  /** Rows rendered below the data that do not come from `rows` (the
   *  hidden-lane placeholder). They count towards the window so the
   *  placeholder can be scrolled into view. */
  extraRows: number;
}

/** Vertical windowing of the timeline: tracks the scroller's scroll
 *  position (re-rendering only when a new row enters the viewport) and
 *  returns the inclusive-exclusive render range plus the rows in it. */
export function useTimelineWindow<T>({
  scrollerRef,
  rows,
  extraRows,
}: TimelineWindowOptions<T>) {
  // ── Vertical windowing ────────────────────────────────────────────
  // Only the rows currently in view (plus a small overscan) get
  // mounted. Without this, a directory with thousands of scheduled
  // entries would render thousands of <ThumbIcon> IO subscriptions,
  // <EntryTagChips> trees, and <GanttBar> handlers on first paint —
  // a real "1000+ files" directory would jank during scroll and
  // hitch initial mount. The inner content's `minHeight` still
  // reflects the full row count so the scroller's vertical scroll
  // bar is accurate; only the rendered subset is sliced.
  //
  // We coalesce setState to "only re-render when a new row enters or
  // leaves the viewport" so high-frequency scroll events don't
  // thrash React. `computeRenderRange` is exported so unit tests can
  // verify the math directly without standing up the full DOM +
  // jsdom + react-dnd pipeline.
  const [scrollTop, setScrollTop] = useState(0);
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return undefined;
    const onScroll = () => {
      const next = el.scrollTop;
      setScrollTop((prev) => {
        const prevRow = Math.floor(prev / ROW_HEIGHT);
        const nextRow = Math.floor(next / ROW_HEIGHT);
        // Same first-visible row → no re-render needed. Different row
        // boundary → re-render so the visible slice updates.
        return prevRow === nextRow ? prev : next;
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [scrollerRef]);

  // Slice of `rows` that's actually rendered (the windowing math counts
  // the rows plus the extra rows, not the owner's source list).
  const renderRangeV2 = useMemo(() => {
    const viewportHeight =
      scrollerRef.current?.clientHeight ?? DEFAULT_VIEWPORT_HEIGHT;
    const totalRows = rows.length + extraRows;
    return computeRenderRange(
      scrollTop,
      viewportHeight,
      totalRows,
      ROW_HEIGHT,
      ROW_OVERSCAN
    );
  }, [scrollTop, rows.length, extraRows, scrollerRef]);
  const visibleScheduled = useMemo(
    () =>
      rows.slice(
        renderRangeV2.firstRow,
        Math.max(renderRangeV2.firstRow + 1, renderRangeV2.lastRow)
      ),
    [rows, renderRangeV2]
  );
  return { renderRangeV2, visibleScheduled };
}
