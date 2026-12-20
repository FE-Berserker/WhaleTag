/**
 * Co-located tests for the windowing slice extracted from `GanttTimeline.tsx`
 * (docs/19 P3-36): the render range follows the scroller's scroll position,
 * re-renders only when a row boundary is crossed, counts the placeholder row
 * below the data, and copes with a scroller that has no layout yet.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_VIEWPORT_HEIGHT, ROW_HEIGHT } from './timelineLayout';
import { useTimelineWindow } from './useTimelineWindow';

type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];
let cleanupDom: (() => void) | undefined;

const VIEWPORT = 600;
type Row = { id: number };
type Window = ReturnType<typeof useTimelineWindow<Row>>;

/** Distinct objects so slices can be compared by identity. */
function makeRows(count: number): Row[] {
  return Array.from({ length: count }, (_, id) => ({ id }));
}

interface Mounted {
  current(): Window;
  /** How many times the hook's component rendered. */
  renders(): number;
  scrollTo(top: number): void;
  rerenderWith(rows: Row[], extraRows: number): void;
}

function mount(rows: Row[], extraRows = 0, clientHeight = VIEWPORT): Mounted {
  const scroller = document.createElement('div');
  // jsdom lays nothing out: `clientHeight` would read 0.
  Object.defineProperty(scroller, 'clientHeight', { value: clientHeight, configurable: true });
  const scrollerRef = { current: scroller as HTMLDivElement | null };
  let renderCount = 0;
  const { result, rerender } = renderHook(
    ({ rows, extraRows }: { rows: Row[]; extraRows: number }) => {
      renderCount += 1;
      return useTimelineWindow({ scrollerRef, rows, extraRows });
    },
    { initialProps: { rows, extraRows } }
  );
  return {
    current: () => result.current,
    renders: () => renderCount,
    scrollTo: (top) => {
      act(() => {
        scroller.scrollTop = top;
        // `Event` on the global is Node's own class here — jsdom only accepts
        // instances of the window's.
        scroller.dispatchEvent(new scroller.ownerDocument.defaultView!.Event('scroll'));
      });
    },
    rerenderWith: (nextRows, nextExtra) => rerender({ rows: nextRows, extraRows: nextExtra }),
  };
}

describe('useTimelineWindow', () => {
  it('starts at the top with the viewport plus the overscan', () => {
    const rows = makeRows(50);
    const view = mount(rows);
    assert.deepEqual(view.current().renderRangeV2, { firstRow: 0, lastRow: 12 });
    assert.deepEqual(view.current().visibleScheduled, rows.slice(0, 12));
  });

  it('moves the window when the scroll crosses a row boundary', () => {
    const rows = makeRows(50);
    const view = mount(rows);
    view.scrollTo(2000);
    assert.deepEqual(view.current().renderRangeV2, { firstRow: 24, lastRow: 40 });
    assert.deepEqual(view.current().visibleScheduled, rows.slice(24, 40));
  });

  it('does not re-render while the scroll stays inside the same row', () => {
    const view = mount(makeRows(50));
    const before = view.current().renderRangeV2;
    const rendersBefore = view.renders();
    view.scrollTo(10);
    view.scrollTo(60);
    assert.deepEqual(view.current().renderRangeV2, before);
    assert.equal(view.renders(), rendersBefore);
    // Crossing into the next row (72 px) does move the window.
    view.scrollTo(ROW_HEIGHT);
    assert.deepEqual(view.current().renderRangeV2, { firstRow: 0, lastRow: 13 });
    assert.equal(view.renders(), rendersBefore + 1);
  });

  it('clamps the window to the end of the list', () => {
    const rows = makeRows(10);
    const view = mount(rows);
    view.scrollTo(144);
    assert.deepEqual(view.current().renderRangeV2, { firstRow: 0, lastRow: 10 });
    assert.deepEqual(view.current().visibleScheduled, rows);
  });

  it('keeps showing the last rows when the list shrinks under a scrolled viewport', () => {
    const view = mount(makeRows(50));
    view.scrollTo(2000);
    const rows = makeRows(10);
    view.rerenderWith(rows, 0);
    // The scroller still reports 2000 px until the browser clamps it.
    assert.deepEqual(view.current().renderRangeV2, { firstRow: 9, lastRow: 10 });
    assert.deepEqual(view.current().visibleScheduled, rows.slice(9, 10));
  });

  it('counts the placeholder row so it can be scrolled into view', () => {
    const rows = makeRows(40);
    const view = mount(rows, 1);
    view.scrollTo(40 * ROW_HEIGHT);
    const { renderRangeV2, visibleScheduled } = view.current();
    // The placeholder is index 40: inside the window, past the data.
    assert.ok(renderRangeV2.firstRow <= 40 && 40 < renderRangeV2.lastRow);
    assert.deepEqual(visibleScheduled, rows.slice(renderRangeV2.firstRow));
    // Without data the placeholder is still a window of one.
    const empty = mount([], 1);
    assert.deepEqual(empty.current().renderRangeV2, { firstRow: 0, lastRow: 1 });
    assert.deepEqual(empty.current().visibleScheduled, []);
  });

  it('follows a change of the row list', () => {
    const view = mount(makeRows(50));
    view.scrollTo(2000);
    view.rerenderWith(makeRows(5), 0);
    assert.deepEqual(view.current().renderRangeV2, { firstRow: 4, lastRow: 5 });
    assert.equal(view.current().visibleScheduled.length, 1);
  });

  it('renders the first rows for a scroller that has no layout yet', () => {
    // clientHeight 0 before the first layout: the overscan still fills the chart.
    const flat = mount(makeRows(50), 0, 0);
    assert.deepEqual(flat.current().renderRangeV2, { firstRow: 0, lastRow: 4 });
    // No scroller at all (ref not attached yet): the default viewport applies
    // and no listener is registered.
    const scrollerRef: { current: HTMLDivElement | null } = { current: null };
    const { result } = renderHook(() =>
      useTimelineWindow({ scrollerRef, rows: makeRows(50), extraRows: 0 })
    );
    const expected = Math.ceil((DEFAULT_VIEWPORT_HEIGHT - 24) / ROW_HEIGHT) + 4;
    assert.deepEqual(result.current.renderRangeV2, { firstRow: 0, lastRow: expected });
  });
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, renderHook } = await import('@testing-library/react'));
});
afterEach(() => {
  cleanup();
});
after(() => {
  cleanupDom?.();
});
