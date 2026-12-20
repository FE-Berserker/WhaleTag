/**
 * Co-located tests for the hidden-lane placeholder extracted from
 * `GanttTimeline.tsx` (docs/19 P3-36): it renders only while lanes are
 * hidden by the filter, sits below the last data row, and is mounted only
 * while that position is inside the windowed slice.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { TFunction } from 'i18next';

type Module = typeof import('./GanttTimelineHiddenLanePlaceholder');
type TestingLibrary = typeof import('@testing-library/react');
let GanttTimelineHiddenLanePlaceholder: Module['GanttTimelineHiddenLanePlaceholder'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);

/** Keys stand for their text; interpolation is visible as `key:count`. */
const t = ((key: string, opts?: { count?: number }) =>
  opts && opts.count !== undefined ? `${key}:${opts.count}` : key) as unknown as TFunction;

const ROWS = [{}, {}, {}];

function mount(hiddenLaneCount: number, firstRow: number, lastRow: number) {
  return render(
    <GanttTimelineHiddenLanePlaceholder
      hiddenLaneCount={hiddenLaneCount}
      displayRows={ROWS}
      renderRangeV2={{ firstRow, lastRow }}
      t={t}
    />
  );
}

describe('GanttTimelineHiddenLanePlaceholder', () => {
  it('renders nothing while no lane is hidden', () => {
    const view = mount(0, 0, 12);
    assert.ok(view.queryByTestId('gantt-hidden-lane-placeholder') === null);
    assert.equal(view.container.childElementCount, 0);
  });

  it('states how many lanes the filter hid', () => {
    const view = mount(2, 0, 12);
    assert.equal(view.getByTestId('gantt-hidden-lane-placeholder').textContent, 'ganttLaneHidden:2');
    view.unmount();
    const one = mount(1, 0, 12);
    assert.equal(one.getByTestId('gantt-hidden-lane-placeholder').textContent, 'ganttLaneHidden:1');
  });

  it('is mounted only while its row is inside the window', () => {
    // The placeholder sits at index `displayRows.length` (3): the last row of
    // a window ending there is included, a window ending before it is not.
    const edge = mount(1, 0, 4);
    assert.ok(edge.getByTestId('gantt-hidden-lane-placeholder') !== null);
    cleanup();
    const below = mount(1, 0, 3);
    assert.ok(below.queryByTestId('gantt-hidden-lane-placeholder') === null, 'index 3 is past lastRow 3');
    cleanup();
    const above = mount(1, 6, 12);
    assert.ok(above.queryByTestId('gantt-hidden-lane-placeholder') === null, 'index 3 is above firstRow 6');
  });

  it('follows the data: no rows put the placeholder at the top', () => {
    const view = render(
      <GanttTimelineHiddenLanePlaceholder
        hiddenLaneCount={3}
        displayRows={[]}
        renderRangeV2={{ firstRow: 0, lastRow: 1 }}
        t={t}
      />
    );
    assert.equal(view.getByTestId('gantt-hidden-lane-placeholder').textContent, 'ganttLaneHidden:3');
  });
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, render } = await import('@testing-library/react'));
  ({ GanttTimelineHiddenLanePlaceholder } =
    require_('./GanttTimelineHiddenLanePlaceholder') as Module);
});
afterEach(() => {
  cleanup();
});
after(() => {
  cleanupDom?.();
});
