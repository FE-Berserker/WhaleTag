/**
 * Co-located tests for the swim-lane header strip extracted from
 * `GanttTimeline.tsx` (docs/19 P3-36): a labelled, tinted strip sits at the
 * top of every lane — including the first one — and a lane whose header
 * scrolled out of the window gets none inside it. `tagDisplayLabel` is
 * replaced at the module boundary so the label source is visible.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { TFunction } from 'i18next';
import type { RenderResult } from '@testing-library/react';

import type { groupRowsByWorkflow } from '../../domain/gantt';
import { createModuleInjector } from '../../test-support/module-cache';

import type { DisplayRow } from './useTimelineLanes';

type Module = typeof import('./GanttTimelineLaneHeaders');
type TestingLibrary = typeof import('@testing-library/react');
let GanttTimelineLaneHeaders: Module['GanttTimelineLaneHeaders'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);

/** Keys stand for their text. */
const t = ((key: string) => key) as unknown as TFunction;

type Lane = ReturnType<typeof groupRowsByWorkflow>[number];
const SWIM_LANES: Lane[] = [
  { value: 'todo', tasks: [] },
  { value: 'doing', tasks: [] },
  { value: null, tasks: [] },
];
const STAGE_COLORS = new Map<string | null, string | undefined>([
  ['todo', '#ff0000'],
  ['doing', '#00ff00'],
  [null, undefined],
]);

function row(laneIndex: number, name: string): DisplayRow {
  return { laneIndex, chartRow: { row: { value: name, tasks: [] } } } as unknown as DisplayRow;
}
/** Lanes 0, 0, 1, 1, 2 — two rows in the first two lanes, one in the last. */
const ROWS = [row(0, 'a'), row(0, 'b'), row(1, 'c'), row(1, 'd'), row(2, 'e')];

function mount(
  displayRows: DisplayRow[],
  firstRow = 0,
  lastRow = displayRows.length
): RenderResult {
  return render(
    <GanttTimelineLaneHeaders
      visibleScheduled={displayRows.slice(firstRow, lastRow)}
      renderRangeV2={{ firstRow, lastRow }}
      displayRows={displayRows}
      swimLanes={SWIM_LANES}
      stageColors={STAGE_COLORS}
      t={t}
    />
  );
}

function labels(view: RenderResult): (string | null)[] {
  return view
    .getAllByTestId(/^gantt-lane-divider-/)
    .map((el) => el.textContent);
}

describe('GanttTimelineLaneHeaders', () => {
  it('renders a labelled header at the top of every lane, the first one included', () => {
    const view = mount(ROWS);
    assert.deepEqual(labels(view), ['label:todo', 'label:doing', 'ganttNoStageLane']);
    // Each header carries its lane's colour chip.
    for (const lane of [0, 1, 2]) {
      const chip = view.getByTestId(`gantt-lane-chip-${lane}`);
      assert.equal(chip.tagName, 'DIV');
    }
  });

  it('renders one header per lane, not per row', () => {
    const view = mount(ROWS);
    assert.equal(view.getAllByTestId('gantt-lane-divider-0').length, 1);
    assert.equal(view.getAllByTestId('gantt-lane-divider-1').length, 1);
    assert.ok(view.queryByTestId('gantt-lane-divider-3') === null, 'no lane 3');
  });

  it('gives no header to a lane that continues from above the window', () => {
    // Rows 2–4: lane 1 continues from above, lane 2 starts inside.
    const view = mount(ROWS, 2, 5);
    assert.deepEqual(labels(view), ['label:doing', 'ganttNoStageLane']);
    view.unmount();
    // Row 1 alone: lane 0 continues from above — nothing starts here.
    const inner = mount(ROWS, 1, 2);
    assert.equal(inner.container.childElementCount, 0);
  });

  it('renders nothing for an empty window', () => {
    const view = mount(ROWS, 3, 3);
    assert.equal(view.container.childElementCount, 0);
  });

  it('falls back to the no-stage label when the lane index is unknown', () => {
    const view = mount([row(9, 'z')]);
    assert.deepEqual(labels(view), ['ganttNoStageLane']);
    assert.ok(view.getByTestId('gantt-lane-chip-9') !== null);
  });
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, render } = await import('@testing-library/react'));
  inject('-/services/tag-display', {
    __esModule: true,
    tagDisplayLabel: (tag: string) => `label:${tag}`,
  });
  ({ GanttTimelineLaneHeaders } = require_('./GanttTimelineLaneHeaders') as Module);
});
afterEach(() => {
  cleanup();
});
after(() => {
  restore();
  cleanupDom?.();
});
