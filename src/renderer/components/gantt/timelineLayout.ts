/**
 * Layout constants of the timeline and the vertical render-window math.
 *
 * Pure numbers and functions — no React. The geometry they describe:
 *   - the sticky thumb column is `THUMB_COL_WIDTH` wide and overlays the
 *     leftmost part of the chart, so bar geometry starts at 0 in chart
 *     coordinates;
 *   - the tick row is `TICK_HEIGHT` high; row i sits at
 *     `top = TICK_HEIGHT + i * ROW_HEIGHT` inside the scroller's content.
 */
// 72 px fits two text lines in the thumb column: top line is the entry
// name, bottom line is one row of tag chips (max=2 + `+N`). Math:
// 16 px top padding + 18 px name + 4 px gap + 18 px chip row + 16 px bottom
// padding = 72 px.
export const ROW_HEIGHT = 72;
export const THUMB_COL_WIDTH = 200; // thumb (48) + 16 gap + filename column
export const TICK_HEIGHT = 24;
export const TODAY_LINE_COLOR = 'rgba(239, 68, 68, 0.7)'; // matches barFillColor('urgent-important')

// ─── Vertical windowing ─────────────────────────────────────────────────

/** Fallback viewport height when the scroller hasn't been laid out
 *  yet (e.g., during the very first render before ResizeObserver
 *  fires). 600 px is a reasonable middle-of-the-road default — most
 *  Gantt usage shows 8-10 rows at 72 px each. */
export const DEFAULT_VIEWPORT_HEIGHT = 600;

/** Extra rows to mount above and below the visible viewport. Trades
 *  a bit of extra DOM (at most 2 × ROW_OVERSCAN rows) for
 *  scroll-smoothness — without overscan, scrolling fast would briefly
 *  expose a row "popping in" at the viewport edge. 3 rows on each
 *  side ≈ 216 px ≈ 1 viewport of slack at typical sizes. */
export const ROW_OVERSCAN = 3;

/**
 * Compute the inclusive-exclusive row range to render for a given
 * vertical scroll state. Pure function — exposed for unit tests so
 * the math can be verified without standing up jsdom + react-dnd.
 *
 * Coordinate system: row i sits at `top = TICK_HEIGHT + i * ROW_HEIGHT`
 * within the scroller's inner content. So the scroller's `scrollTop`
 * 0 corresponds to row 0 just below the tick row.
 *
 * @param scrollTop      current scroller.scrollTop
 * @param viewportHeight current scroller.clientHeight
 * @param totalRows      total scheduled rows (so the result never
 *                       exceeds the data)
 * @param rowHeight      constant height of each row in px
 * @param overscan       extra rows above + below the viewport (≥ 0)
 * @returns              `{ firstRow, lastRow }` — lastRow is
 *                       exclusive (use as `slice(firstRow, lastRow)`)
 */
export function computeRenderRange(
  scrollTop: number,
  viewportHeight: number,
  totalRows: number,
  rowHeight: number,
  overscan: number
): { firstRow: number; lastRow: number } {
  if (totalRows <= 0) {
    return { firstRow: 0, lastRow: 0 };
  }
  // First visible row = the first row whose bottom edge is at or below
  // the viewport's top edge. Subtract TICK_HEIGHT because row 0 sits at
  // top=TICK_HEIGHT. Floor + overscan → render slightly above so
  // fast upward scrolls don't flash an empty gap.
  //
  // Clamped to the last row: a scrollTop past the end of the (shorter)
  // list — one render after rows were filtered away, before the browser
  // has clamped the scroller — must not yield an inverted range that
  // slices the list to nothing.
  const firstVisible = Math.min(
    Math.max(totalRows - 1, 0),
    Math.max(0, Math.floor((scrollTop - TICK_HEIGHT) / rowHeight) - overscan)
  );
  // Last visible row = first row whose top edge is below the viewport's
  // bottom edge. ceil + overscan → render slightly below so fast
  // downward scrolls don't flash an empty gap.
  const lastVisibleExclusive = Math.min(
    totalRows,
    Math.ceil((scrollTop + viewportHeight - TICK_HEIGHT) / rowHeight) +
      overscan +
      1
  );
  // Always render at least one row when totalRows > 0 (defensive —
  // a viewport of 0 height would otherwise produce an empty slice
  // which makes the chart look broken).
  const lastRow = Math.max(firstVisible + 1, lastVisibleExclusive);
  return { firstRow: firstVisible, lastRow };
}
