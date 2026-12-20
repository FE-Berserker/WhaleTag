/**
 * Co-located tests for the filter slice extracted from `GanttView.tsx` into
 * `gantt/useGanttRowFilter.ts` (docs/19 P3-28): the two dimensions combine
 * with AND (a row is filtered out when either one rejects it), and the
 * "all rows filtered" flag flips only when there is at least one scheduled
 * row and every one of them is hidden.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { QUADRANT_VALUES } from '../../../shared/smart-tags';
import type { DirEntry } from '../../../shared/ipc-types';
import type { GanttChartRow } from '../../domain/gantt';
import type { WorkflowStage } from '../../domain/workflow';
import type { GanttTagFilter } from './useGanttTagFilter';
import {
  everyRowFilteredOut,
  rowIsFilteredOut,
  useGanttRowFilter,
  type GanttRowFilterResult,
} from './useGanttRowFilter';

type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

const STAGES: WorkflowStage[] = [
  { id: '1', value: 'not-started', color: '#6b7280' },
  { id: '2', value: 'in-progress', color: '#3b82f6' },
  { id: '3', value: 'completed', color: '#22c55e' },
];
const STAGE_VALUES = STAGES.map((s) => s.value);
const [Q_FIRST, Q_SECOND] = QUADRANT_VALUES;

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

/** Scheduled rows carrying exactly the given tag lists. Built directly:
 *  `chartRowsFromEntries` keeps only entries that carry a period tag. */
function rowsOf(...tags: string[][]): GanttChartRow[] {
  return tags.map((rowTags, i) => ({
    entry: entry(`e${i}.txt`),
    period: { startKey: '2026-07-01', endKey: '2026-07-01' },
    thumbDataUrl: null,
    stageValue: null,
    tags: rowTags,
  }));
}

/** A filter bag whose `passes` accepts a row carrying any of `kept`. */
function fakeFilter(kept: readonly string[]): GanttTagFilter<string> {
  return {
    selected: new Set(kept),
    toggle: () => {},
    setAll: () => {},
    passes: (tags) => tags.some((tag) => kept.includes(tag)),
  };
}

const rejectAll = fakeFilter([]);
const acceptX = fakeFilter(['x']);

// ─── Pure ─────────────────────────────────────────────────────────────

describe('rowIsFilteredOut', () => {
  it('keeps a row both dimensions accept', () => {
    assert.equal(rowIsFilteredOut(['x'], acceptX, acceptX), false);
  });

  it('hides a row as soon as either dimension rejects it', () => {
    assert.equal(rowIsFilteredOut(['x'], rejectAll, acceptX), true);
    assert.equal(rowIsFilteredOut(['x'], acceptX, rejectAll), true);
    assert.equal(rowIsFilteredOut([], rejectAll, rejectAll), true);
  });
});

describe('everyRowFilteredOut', () => {
  const isOut = (tags: readonly string[]): boolean => tags.includes('hidden');
  const visible = rowsOf(['visible'])[0];
  const hidden = rowsOf(['hidden'])[0];

  it('is false for an empty schedule', () => {
    assert.equal(everyRowFilteredOut([], isOut), false);
  });

  it('is false while at least one row is visible', () => {
    assert.equal(everyRowFilteredOut([visible, hidden], isOut), false);
  });

  it('is true once every scheduled row is hidden', () => {
    assert.equal(everyRowFilteredOut([hidden, hidden], isOut), true);
  });
});

// ─── Hook ─────────────────────────────────────────────────────────────

interface Seen {
  current: GanttRowFilterResult | null;
}

function FilterProbe({
  seen,
  scheduled,
}: {
  seen: Seen;
  scheduled: GanttChartRow[];
}) {
  seen.current = useGanttRowFilter(STAGES, scheduled);
  return null;
}

function mountFilter(scheduled: GanttChartRow[] = []) {
  const seen: Seen = { current: null };
  render(<FilterProbe seen={seen} scheduled={scheduled} />);
  const current = (): GanttRowFilterResult => {
    if (!seen.current) throw new Error('hook not rendered');
    return seen.current;
  };
  return { current };
}

describe('useGanttRowFilter', () => {
  it('starts neutral: every stage and quadrant selected, nothing hidden', () => {
    const { current } = mountFilter(rowsOf(['in-progress'], ['completed']));
    assert.deepEqual(current().stageValues, STAGE_VALUES);
    assert.equal(current().workflowFilter.selected.size, STAGES.length);
    assert.equal(
      current().quadrantFilter.selected.size,
      QUADRANT_VALUES.length
    );
    assert.equal(current().isRowFilteredOut(['completed']), false);
    // Tag-less rows stay visible while both dimensions are neutral.
    assert.equal(current().isRowFilteredOut([]), false);
    assert.equal(current().allFilteredOut, false);
  });

  it('hides the rows of a stage the user toggled off and keeps the others', () => {
    const { current } = mountFilter(rowsOf(['completed'], ['in-progress']));
    act(() => current().workflowFilter.toggle('completed'));
    assert.equal(current().isRowFilteredOut(['completed']), true);
    assert.equal(current().isRowFilteredOut(['in-progress']), false);
    assert.equal(current().allFilteredOut, false);
  });

  it('reports all rows filtered once every scheduled row is hidden', () => {
    const { current } = mountFilter(rowsOf(['completed'], ['completed']));
    act(() => current().workflowFilter.toggle('completed'));
    assert.equal(current().allFilteredOut, true);
  });

  it('does not report an empty schedule as filtered', () => {
    const { current } = mountFilter();
    act(() => current().workflowFilter.toggle('completed'));
    assert.equal(current().allFilteredOut, false);
  });

  it('hides tag-less rows as soon as one dimension is narrowed', () => {
    const { current } = mountFilter(rowsOf([]));
    act(() => current().quadrantFilter.toggle(Q_FIRST));
    assert.equal(current().isRowFilteredOut([]), true);
    assert.equal(current().allFilteredOut, true);
  });

  it('applies the two dimensions independently', () => {
    const { current } = mountFilter(rowsOf([Q_FIRST, 'in-progress']));
    act(() => current().quadrantFilter.toggle(Q_FIRST));
    // Workflow is still neutral and lets the row through; the quadrant
    // dimension alone is enough to hide it.
    assert.equal(
      current().workflowFilter.passes([Q_FIRST, 'in-progress']),
      true
    );
    assert.equal(current().isRowFilteredOut([Q_FIRST, 'in-progress']), true);
    assert.equal(current().isRowFilteredOut([Q_SECOND, 'in-progress']), false);
    assert.equal(current().allFilteredOut, true);
  });

  it('restores a narrowed selection from the persisted prefs', () => {
    const first = mountFilter();
    act(() => first.current().workflowFilter.toggle('completed'));
    cleanup();
    const { current } = mountFilter(rowsOf(['completed']));
    assert.equal(current().workflowFilter.selected.has('completed'), false);
    assert.equal(current().allFilteredOut, true);
  });
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});
after(() => cleanupDom?.());
