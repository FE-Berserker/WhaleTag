/**
 * Co-located tests for the scale slice extracted from `GanttView.tsx` into
 * `gantt/useGanttScale.ts` (docs/19 P3-28): `scheduleScale` — a quick-range
 * preset dictates the span, otherwise the natural range of the scheduled
 * rows (or a single day around today when nothing is scheduled) — the
 * `useGanttScale` wiring (persisted zoom, range override, rows driving the
 * natural range), and the centering math of `useScrollToToday`.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { RefObject } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import {
  PX_PER_DAY,
  chartRowsFromEntries,
  dayKeyDiff,
  scaleForRange,
  todayKey,
  type GanttChartRow,
  type GanttScale,
} from '../../domain/gantt';
import { ganttRangeToBounds, type GanttRangePreset } from './useGanttRange';
import {
  scheduleScale,
  useGanttScale,
  useScrollToToday,
  type UseGanttScaleResult,
} from './useGanttScale';

type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const ZOOM_KEY = 'whale-task-gantt-zoom';
const RANGE_PRESETS: GanttRangePreset[] = ['1w', '2w', '1m', '1q'];

function entry(name: string): DirEntry {
  return {
    name,
    path: `/root/${name}`,
    isFile: true,
    isDirectory: false,
    size: 0,
    modified: '1970-01-01T00:00:00.000Z',
    extension: 'txt',
  };
}

/** Scheduled rows, one per `[name, period tag]` pair. */
function rows(...pairs: [string, string][]): GanttChartRow[] {
  const entries = pairs.map(([name]) => entry(name));
  const tagsByName = new Map(entries.map((e, i) => [e.path, [pairs[i][1]]]));
  return chartRowsFromEntries(entries, tagsByName, new Map<string, string>());
}

/** A scale that starts long after today, whatever the real date is. */
const FUTURE_SCALE: GanttScale = {
  zoom: 'day',
  startKey: '2999-01-01',
  endKey: '2999-01-02',
  totalDays: 2,
  widthPx: 2 * PX_PER_DAY.day,
};

// ─── Pure: scheduleScale ──────────────────────────────────────────────

describe('scheduleScale', () => {
  it('lets a quick-range preset dictate the span, whatever is scheduled', () => {
    const scheduled = rows(['far.txt', '20200101-20201231']);
    for (const range of RANGE_PRESETS) {
      const withRows = scheduleScale('day', range, scheduled);
      assert.deepEqual(withRows, scheduleScale('day', range, []), range);
      assert.notDeepEqual(withRows, scheduleScale('day', null, scheduled), range);
      // The preset's bounds sit inside the scale, which `scaleForRange`
      // pads to at least its 14-day minimum.
      const { startKey, endKey } = ganttRangeToBounds(range);
      assert.ok(
        withRows.startKey <= startKey && endKey <= withRows.endKey,
        range
      );
      assert.equal(
        withRows.totalDays,
        Math.max(dayKeyDiff(startKey, endKey) + 1, 14),
        range
      );
    }
  });

  it('falls back to a single day around today when nothing is scheduled', () => {
    assert.deepEqual(
      scheduleScale('week', null, []),
      scaleForRange('week', todayKey(), todayKey())
    );
  });

  it('spans the earliest start to the latest end when no preset is selected', () => {
    const scheduled = rows(
      ['b.txt', '20260710-20260712'],
      ['a.txt', '20260702-20260705'],
      ['c.txt', '20260708-20260720']
    );
    const scale = scheduleScale('day', null, scheduled);
    assert.deepEqual(scale, scaleForRange('day', '2026-07-02', '2026-07-20'));
    for (const row of scheduled) {
      assert.ok(scale.startKey <= row.period.startKey, row.entry.name);
      assert.ok(row.period.endKey <= scale.endKey, row.entry.name);
    }
  });

  it('keeps zoom in charge of the pixel width', () => {
    const scheduled = rows(['a.txt', '20260702-20260705']);
    const day = scheduleScale('day', null, scheduled);
    const week = scheduleScale('week', null, scheduled);
    assert.equal(day.totalDays, week.totalDays);
    assert.equal(day.widthPx, day.totalDays * PX_PER_DAY.day);
    assert.equal(week.widthPx, week.totalDays * PX_PER_DAY.week);
    assert.equal(day.zoom, 'day');
    assert.equal(week.zoom, 'week');
  });
});

// ─── Hook: useGanttScale ──────────────────────────────────────────────

interface Seen {
  current: UseGanttScaleResult | (() => void) | null;
}

function ScaleProbe({
  seen,
  scheduled,
}: {
  seen: Seen;
  scheduled: GanttChartRow[];
}) {
  seen.current = useGanttScale(scheduled);
  return null;
}

function mountScale(scheduled: GanttChartRow[] = []) {
  const seen: Seen = { current: null };
  const view = render(<ScaleProbe seen={seen} scheduled={scheduled} />);
  const current = (): UseGanttScaleResult => {
    if (!seen.current || typeof seen.current === 'function') {
      throw new Error('hook not rendered');
    }
    return seen.current;
  };
  return {
    current,
    rerender: (next: GanttChartRow[]) =>
      view.rerender(<ScaleProbe seen={seen} scheduled={next} />),
  };
}

describe('useGanttScale', () => {
  it('starts at the day zoom with no range override', () => {
    const { current } = mountScale();
    assert.equal(current().zoom, 'day');
    assert.equal(current().pxPerDay, PX_PER_DAY.day);
    assert.equal(current().range, null);
    assert.deepEqual(current().scale, scheduleScale('day', null, []));
  });

  it('applies and persists a zoom change', () => {
    const { current } = mountScale();
    act(() => current().setZoom('week'));
    assert.equal(current().zoom, 'week');
    assert.equal(current().pxPerDay, PX_PER_DAY.week);
    assert.deepEqual(JSON.parse(localStorage.getItem(ZOOM_KEY) ?? 'null'), {
      zoom: 'week',
    });
  });

  it('hydrates the persisted zoom on a later mount', () => {
    localStorage.setItem(ZOOM_KEY, JSON.stringify({ zoom: 'month' }));
    const { current } = mountScale();
    assert.equal(current().zoom, 'month');
    assert.equal(current().pxPerDay, PX_PER_DAY.month);
  });

  it('lets a quick-range preset override the span until it is cleared', () => {
    const { current, rerender } = mountScale();
    act(() => current().setRange('2w'));
    assert.equal(current().range, '2w');
    assert.equal(
      dayKeyDiff(current().scale.startKey, current().scale.endKey) + 1,
      14
    );
    rerender(rows(['a.txt', '20200101-20200301']));
    assert.deepEqual(current().scale, scheduleScale('day', '2w', []));
    act(() => current().setRange(null));
    assert.equal(current().range, null);
    assert.ok(current().scale.endKey >= '2020-03-01');
  });

  it('follows the scheduled rows when no preset is selected', () => {
    const { current, rerender } = mountScale();
    const first = rows(['a.txt', '20260702-20260705']);
    rerender(first);
    assert.deepEqual(current().scale, scheduleScale('day', null, first));
    const second = rows(
      ['a.txt', '20260702-20260705'],
      ['c.txt', '20260720-20260722']
    );
    rerender(second);
    assert.deepEqual(current().scale, scheduleScale('day', null, second));
    assert.ok(current().scale.endKey >= '2026-07-22');
    rerender([]);
    assert.deepEqual(current().scale, scheduleScale('day', null, []));
  });
});

// ─── Hook: useScrollToToday ───────────────────────────────────────────

interface ScrollCall {
  left: number;
  behavior: string;
}

function fakeScroller(clientWidth: number): {
  calls: ScrollCall[];
  ref: RefObject<HTMLDivElement | null>;
} {
  const calls: ScrollCall[] = [];
  const node = {
    clientWidth,
    scrollTo: (call: ScrollCall) => {
      calls.push(call);
    },
  } as unknown as HTMLDivElement;
  return { calls, ref: { current: node } };
}

function ScrollProbe({
  seen,
  scale,
  pxPerDay,
  scrollerRef,
}: {
  seen: Seen;
  scale: GanttScale;
  pxPerDay: number;
  scrollerRef: RefObject<HTMLDivElement | null>;
}) {
  seen.current = useScrollToToday(scale, pxPerDay, scrollerRef);
  return null;
}

function mountJump(
  scale: GanttScale,
  pxPerDay: number,
  scrollerRef: RefObject<HTMLDivElement | null>
): () => void {
  const seen: Seen = { current: null };
  render(
    <ScrollProbe
      seen={seen}
      scale={scale}
      pxPerDay={pxPerDay}
      scrollerRef={scrollerRef}
    />
  );
  if (typeof seen.current !== 'function') {
    throw new Error('hook not rendered');
  }
  return seen.current;
}

describe('useScrollToToday', () => {
  it('centers today in the viewport', () => {
    const scale = scheduleScale('day', null, []);
    const scroller = fakeScroller(1000);
    const jump = mountJump(scale, PX_PER_DAY.day, scroller.ref);
    act(() => jump());
    const offsetDays = dayKeyDiff(scale.startKey, todayKey());
    assert.deepEqual(scroller.calls, [
      {
        left: Math.max(0, offsetDays * PX_PER_DAY.day - 500),
        behavior: 'smooth',
      },
    ]);
  });

  it('clamps at the left edge when today precedes the scale', () => {
    const scroller = fakeScroller(1000);
    const jump = mountJump(FUTURE_SCALE, PX_PER_DAY.day, scroller.ref);
    act(() => jump());
    assert.deepEqual(scroller.calls, [{ left: 0, behavior: 'smooth' }]);
  });

  it('is a no-op before the scroller mounts', () => {
    const jump = mountJump(FUTURE_SCALE, PX_PER_DAY.day, { current: null });
    assert.doesNotThrow(() => jump());
  });
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
});
afterEach(() => {
  cleanup();
  try {
    localStorage.removeItem(ZOOM_KEY);
    localStorage.removeItem('whale-task-gantt-range');
  } catch {
    /* ignore */
  }
});
after(() => cleanupDom?.());
