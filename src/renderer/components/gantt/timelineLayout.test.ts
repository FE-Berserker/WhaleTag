/**
 * Co-located tests for the layout slice extracted from `GanttTimeline.tsx`
 * (docs/19 P3-36): the geometry constants and the vertical render-window
 * math. `dayKeyFromClientX` and the window's interaction with a real
 * scroller are covered by `GanttView.test.tsx` / `useTimelineWindow.test.tsx`.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_VIEWPORT_HEIGHT,
  ROW_HEIGHT,
  ROW_OVERSCAN,
  THUMB_COL_WIDTH,
  TICK_HEIGHT,
  TODAY_LINE_COLOR,
  computeRenderRange,
} from './timelineLayout';

/** The production configuration: real row height and overscan. */
function window(scrollTop: number, totalRows: number, viewportHeight = 600) {
  return computeRenderRange(
    scrollTop,
    viewportHeight,
    totalRows,
    ROW_HEIGHT,
    ROW_OVERSCAN
  );
}

describe('timeline layout constants', () => {
  it('keeps the geometry the rows, lane headers and ticks are positioned with', () => {
    assert.equal(ROW_HEIGHT, 72);
    assert.equal(THUMB_COL_WIDTH, 200);
    assert.equal(TICK_HEIGHT, 24);
    assert.equal(DEFAULT_VIEWPORT_HEIGHT, 600);
    assert.equal(ROW_OVERSCAN, 3);
    assert.equal(TODAY_LINE_COLOR, 'rgba(239, 68, 68, 0.7)');
  });
});

describe('computeRenderRange', () => {
  it('starts at the first row and covers the viewport plus the overscan', () => {
    // 600 px below the 24 px tick row show rows 0..7; +3 overscan and the
    // one-row guard make the exclusive end 12.
    assert.deepEqual(window(0, 50), { firstRow: 0, lastRow: 12 });
  });

  it('moves both ends with the scroll position', () => {
    // Row 27 is the first one under the top edge at 2000 px, minus 3 overscan;
    // the bottom edge at 2600 px is inside row 35, plus 3 overscan + guard.
    assert.deepEqual(window(2000, 50), { firstRow: 24, lastRow: 40 });
    assert.deepEqual(window(1000, 50), { firstRow: 10, lastRow: 26 });
  });

  it('clamps the window to the data at both ends', () => {
    assert.deepEqual(window(3400, 50), { firstRow: 43, lastRow: 50 });
    // Scrolled past the end (rows were removed under a scrolled viewport):
    // the window narrows to the last row instead of turning inverted.
    assert.deepEqual(window(100_000, 50), { firstRow: 49, lastRow: 50 });
    assert.deepEqual(window(5000, 10), { firstRow: 9, lastRow: 10 });
  });

  it('always yields a non-empty range for a non-empty list', () => {
    // A viewport of 0 height (not laid out yet) without any overscan would
    // compute an empty slice; the one-row guard keeps the chart populated.
    assert.deepEqual(computeRenderRange(0, 0, 50, ROW_HEIGHT, 0), { firstRow: 0, lastRow: 1 });
    assert.deepEqual(computeRenderRange(0, 0, 1, ROW_HEIGHT, 0), { firstRow: 0, lastRow: 1 });
  });

  it('returns an empty range when there is nothing to render', () => {
    assert.deepEqual(window(0, 0), { firstRow: 0, lastRow: 0 });
    assert.deepEqual(window(500, -3), { firstRow: 0, lastRow: 0 });
  });

  it('never renders a row outside the list', () => {
    for (let total = 1; total <= 40; total += 1) {
      for (let scrollTop = 0; scrollTop <= total * ROW_HEIGHT + 500; scrollTop += 37) {
        const { firstRow, lastRow } = window(scrollTop, total, 300);
        assert.ok(firstRow >= 0 && firstRow < lastRow, `bad range at ${scrollTop}/${total}`);
        assert.ok(lastRow <= total, `lastRow ${lastRow} exceeds ${total} rows`);
      }
    }
  });
});
