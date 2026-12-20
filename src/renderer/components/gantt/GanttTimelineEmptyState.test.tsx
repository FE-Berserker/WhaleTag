/**
 * Co-located tests for the empty-state scroller extracted from
 * `GanttTimeline.tsx` (docs/19 P3-36): the scroller still hands its node to
 * the drop connector, and the message names the next action while Triage
 * still has cards.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { TFunction } from 'i18next';

type Module = typeof import('./GanttTimelineEmptyState');
type TestingLibrary = typeof import('@testing-library/react');
let GanttTimelineEmptyState: Module['GanttTimelineEmptyState'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);

/** Keys stand for their text. */
const t = ((key: string) => key) as unknown as TFunction;

describe('GanttTimelineEmptyState', () => {
  it('hands the scroller node to the drop connector', () => {
    const nodes: (HTMLDivElement | null)[] = [];
    const view = render(<GanttTimelineEmptyState dropRef={(node) => nodes.push(node)} t={t} />);
    const root = view.getByTestId('gantt-scroll');
    assert.deepEqual(nodes, [root]);
    view.unmount();
    assert.equal(nodes.length, 2);
    assert.equal(nodes[1], null);
  });

  it('tells the user to drag a card over while Triage still has cards', () => {
    const view = render(<GanttTimelineEmptyState dropRef={() => undefined} hasTriageHint t={t} />);
    assert.equal(view.getByTestId('gantt-empty-with-triage').textContent, 'ganttNoTasksHint');
    assert.ok(view.queryByTestId('gantt-empty-no-triage') === null);
  });

  it('shows the plain no-tasks message otherwise', () => {
    const view = render(<GanttTimelineEmptyState dropRef={() => undefined} t={t} />);
    assert.equal(view.getByTestId('gantt-empty-no-triage').textContent, 'ganttNoTasks');
    assert.ok(view.queryByTestId('gantt-empty-with-triage') === null);
  });
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, render } = await import('@testing-library/react'));
  ({ GanttTimelineEmptyState } = require_('./GanttTimelineEmptyState') as Module);
});
afterEach(() => {
  cleanup();
});
after(() => {
  cleanupDom?.();
});
