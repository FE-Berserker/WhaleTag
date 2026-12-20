/**
 * Co-located tests for the tick row extracted from `GanttTimeline.tsx`
 * (docs/19 P3-36): one labelled marker per tick and the today line past
 * the thumb column. Positions come from MUI `sx` (emotion classes), which
 * jsdom does not compute; `GanttView.test.tsx` covers the end-to-end look.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';

import type { Tick } from './timelineTicks';

type Module = typeof import('./GanttTimelineTicks');
type TestingLibrary = typeof import('@testing-library/react');
let GanttTimelineTicks: Module['GanttTimelineTicks'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);

const TICKS: Tick[] = [
  { key: '2030-01-01', offsetPx: 0, label: '01' },
  { key: '2030-01-02', offsetPx: 32, label: '02' },
  { key: '2030-01-03', offsetPx: 64, label: '03' },
];

describe('GanttTimelineTicks', () => {
  it('renders one labelled marker per tick inside the tick row', () => {
    const view = render(<GanttTimelineTicks ticks={TICKS} todayX={96} />);
    const row = view.getByTestId('gantt-ticks');
    assert.ok(row !== null);
    const markers = view.getAllByTestId(/^gantt-tick-/);
    assert.equal(markers.length, TICKS.length);
    assert.deepEqual(
      markers.map((m) => m.textContent),
      ['01', '02', '03']
    );
    assert.equal(view.getByTestId('gantt-tick-2030-01-02').textContent, '02');
    assert.ok(view.queryByTestId('gantt-tick-2030-01-04') === null, 'no marker without a tick');
  });

  it('draws the today line as a decorative element', () => {
    const view = render(<GanttTimelineTicks ticks={TICKS} todayX={96} />);
    const line = view.getByTestId('gantt-today-line');
    assert.equal(line.getAttribute('aria-hidden'), 'true');
    assert.equal(line.textContent, '');
  });

  it('keeps the today line when there are no ticks', () => {
    const view = render(<GanttTimelineTicks ticks={[]} todayX={0} />);
    assert.ok(view.getByTestId('gantt-ticks') !== null);
    assert.ok(view.getByTestId('gantt-today-line') !== null);
    assert.ok(view.queryByTestId('gantt-tick-2030-01-01') === null);
  });

  it('renders markers that repeat a key as separate elements', () => {
    const twice: Tick[] = [TICKS[0], { ...TICKS[0], label: 'again' }];
    const view = render(<GanttTimelineTicks ticks={twice} todayX={0} />);
    assert.equal(view.getAllByTestId('gantt-tick-2030-01-01').length, 2);
  });
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, render } = await import('@testing-library/react'));
  ({ GanttTimelineTicks } = require_('./GanttTimelineTicks') as Module);
});
afterEach(() => {
  cleanup();
});
after(() => {
  cleanupDom?.();
});
