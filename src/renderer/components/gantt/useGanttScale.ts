/**
 * Zoom, quick-range preset and the visible time scale of the Gantt
 * timeline, plus the scroll-to-Today helper the toolbar button and the
 * `T` shortcut share.
 *
 * Moved verbatim out of `GanttView.tsx` (docs/19 P3-28). `scheduleScale`
 * is the pure part: a selected preset drives the span
 * (`ganttRangeToBounds`) while zoom keeps controlling px-per-day;
 * otherwise the span is the natural schedule range (min start → max end),
 * or a single day around today when nothing is scheduled.
 */
import { useCallback, useMemo, type RefObject } from 'react';

import {
  PX_PER_DAY,
  dayKeyDiff,
  scaleForRange,
  todayKey,
  type GanttChartRow,
  type GanttScale,
  type GanttZoom,
} from '../../domain/gantt';
import { useGanttZoom } from './useGanttZoom';
import {
  ganttRangeToBounds,
  useGanttRange,
  type GanttRangePreset,
} from './useGanttRange';

// Default zoom for the toolbar; the localStorage-persisted value from
// `useGanttZoom` overrides on mount.
const DEFAULT_ZOOM: GanttZoom = 'day';

export interface UseGanttScaleResult {
  zoom: GanttZoom;
  setZoom: (next: GanttZoom) => void;
  range: GanttRangePreset | null;
  setRange: (next: GanttRangePreset | null) => void;
  pxPerDay: number;
  scale: GanttScale;
}

/**
 * Visible time range. When a quick-range preset is selected it drives
 * the span (start/end) while zoom controls px-per-day. Otherwise fall
 * back to the natural schedule range padded around today.
 */
export function scheduleScale(
  zoom: GanttZoom,
  range: GanttRangePreset | null,
  scheduled: readonly GanttChartRow[]
): GanttScale {
  if (range) {
    const { startKey, endKey } = ganttRangeToBounds(range);
    return scaleForRange(zoom, startKey, endKey);
  }
  if (scheduled.length === 0) {
    return scaleForRange(zoom, todayKey(), todayKey());
  }
  let lo = scheduled[0].period.startKey;
  let hi = scheduled[0].period.endKey;
  for (const r of scheduled) {
    if (r.period.startKey < lo) lo = r.period.startKey;
    if (r.period.endKey > hi) hi = r.period.endKey;
  }
  return scaleForRange(zoom, lo, hi);
}

export function useGanttScale(
  scheduled: readonly GanttChartRow[]
): UseGanttScaleResult {
  const [zoom, setZoom] = useGanttZoom(DEFAULT_ZOOM);
  const { range, setRange } = useGanttRange();
  const pxPerDay = PX_PER_DAY[zoom];

  const scale = useMemo(
    () => scheduleScale(zoom, range, scheduled),
    [scheduled, zoom, range]
  );

  return { zoom, setZoom, range, setRange, pxPerDay, scale };
}

/**
 * Scrolls the timeline so today lands in the middle of the viewport.
 * The today-line px offset lives in the timeline; here we just scroll so
 * it lands in the middle. Pure math via the shared helper.
 */
export function useScrollToToday(
  scale: GanttScale,
  pxPerDay: number,
  scrollerRef: RefObject<HTMLDivElement | null>
): () => void {
  return useCallback(() => {
    const sc = scrollerRef.current;
    if (!sc) return;
    // Center today in the viewport. The today-line px offset lives in the
    // timeline; here we just scroll so it lands in the middle. Pure math
    // via the shared helper.
    const offsetDays = dayKeyDiff(scale.startKey, todayKey());
    const targetLeft = offsetDays * pxPerDay - sc.clientWidth / 2;
    sc.scrollTo({
      left: Math.max(0, targetLeft),
      behavior: 'smooth',
    });
  }, [scale.startKey, pxPerDay, scrollerRef]);
}
