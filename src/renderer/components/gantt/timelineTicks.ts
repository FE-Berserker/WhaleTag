import {
  PX_PER_DAY,
  type GanttScale,
  type GanttZoom,
} from '../../domain/gantt';

import { THUMB_COL_WIDTH } from './timelineLayout';

// Day-key math and the tick markers of the timeline. Pure functions — no
// React, no DOM beyond the scroller rectangle `dayKeyFromClientX` reads.

export interface Tick {
  key: string;
  offsetPx: number;
  label: string;
}

/**
 * Build the tick-marker array for a given scale + zoom. Day-ticks for
 * `day` zoom (every day) and `week` zoom (every 7th day). For
 * `month` zoom — or whenever the range exceeds ~2 years — collapse to
 * month markers so the tick row stays readable.
 */
export function buildTicks(scale: GanttScale, zoom: GanttZoom): Tick[] {
  const px = PX_PER_DAY[zoom];
  const out: Tick[] = [];
  if (scale.totalDays > 730 || zoom === 'month') {
    // Monthly ticks.
    const [yStr, mStr] = scale.startKey.split('-');
    let y = Number(yStr);
    let m = Number(mStr);
    // `while (true) { … if (…) break; }` — the loop is naturally bounded
    // by the scale end; a `for` would need a synthesized `endYear` /
    // `endMonth` here, which is more brittle. (ESLint's `no-constant-condition`
    // lets a literal `while (true)` through on its own since v9.)
    while (true) {
      const key = `${y}-${String(m).padStart(2, '0')}-01`;
      const offsetDays = daysSincePure(scale.startKey, key);
      if (offsetDays >= scale.totalDays) break;
      const monthLabel = `${y}-${String(m).padStart(2, '0')}`;
      out.push({
        key,
        offsetPx: offsetDays * px,
        label: monthLabel,
      });
      m += 1;
      if (m > 12) { m = 1; y += 1; }
    }
    return out;
  }
  // Day ticks (week zoom: every 7th, day zoom: every day).
  const step = zoom === 'week' ? 7 : 1;
  for (let i = 0; i < scale.totalDays; i += step) {
    const key = addDaysKeyPure(scale.startKey, i);
    out.push({ key, offsetPx: i * px, label: formatTickLabel(key, zoom) });
  }
  return out;
}

function formatTickLabel(key: string, zoom: GanttZoom): string {
  if (zoom === 'week') return key.slice(5); // MM-DD
  return key.slice(8); // DD
}

function daysSincePure(anchor: string, target: string): number {
  const a = new Date(`${anchor}T00:00:00Z`).getTime();
  const t = new Date(`${target}T00:00:00Z`).getTime();
  return Math.round((t - a) / 86_400_000);
}

function addDaysKeyPure(key: string, n: number): string {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Convert a viewport-relative pointer X into a YYYY-MM-DD key under the
 * current scale, for use by the drop handler. Returns `null` when the
 * cursor is over the thumb column or past the scale's right edge —
 * callers should treat null as "no valid drop day" and bail.
 *
 * The math:
 *   - `clientX - rect.left` → cursor X within the scroller viewport
 *   - `+ scroller.scrollLeft` → cursor X within the scroller's inner
 *     content (the chart's day-0 anchor sits at THUMB_COL_WIDTH here)
 *   - `- THUMB_COL_WIDTH` → cursor X relative to chart's day 0
 *   - `/ pxPerDay` and `floor` → half-open day index (matches the
 *     same `Math.floor` / `[0, totalDays)` clamp
 *     `dayKeyAtClientX` uses in renderer/domain/gantt.ts)
 *   - clamped to `[0, scale.totalDays - 1]`
 *
 * Exported so unit tests can verify the math without standing up the
 * full DOM + react-dnd HTML5Backend pipeline.
 */
export function dayKeyFromClientX(
  clientX: number,
  scrollerEl: HTMLElement,
  scale: GanttScale,
  pxPerDay: number
): string | null {
  const rect = scrollerEl.getBoundingClientRect();
  const cursorWithinScroller = clientX - rect.left + scrollerEl.scrollLeft;
  const cursorWithinChart = cursorWithinScroller - THUMB_COL_WIDTH;
  if (cursorWithinChart < 0) return null; // over thumb column or before day 0
  const rawDay = Math.floor(cursorWithinChart / pxPerDay);
  if (rawDay < 0 || rawDay >= scale.totalDays) return null; // past right edge
  return addDaysKeyPure(scale.startKey, rawDay);
}
