/**
 * Co-located tests for the lane slice extracted from `GanttTimeline.tsx`
 * (docs/19 P3-36): swim lanes in stage order, the in-lane sort, the
 * flattened row list the windowing consumes, the row filter's effect on
 * it, and the per-lane tint map.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DirEntry } from '../../../shared/ipc-types';
import type { GanttChartRow } from '../../domain/gantt';
import type { WorkflowStage } from '../../domain/workflow';
import type { TagGroup } from '../../domain/tag-library';
import { useTimelineLanes } from './useTimelineLanes';

type TestingLibrary = typeof import('@testing-library/react');
let renderHook: TestingLibrary['renderHook'];
let cleanup: TestingLibrary['cleanup'];
let cleanupDom: (() => void) | undefined;

const STAGES: WorkflowStage[] = [
  { id: 'wf_todo', value: 'todo', color: '#111111' },
  { id: 'wf_doing', value: 'doing', color: '#222222' },
];
const NO_GROUPS: TagGroup[] = [];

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

/** A scheduled row with the given tags and a one-day period. */
function row(name: string, tags: string[], startKey = '2030-01-10'): GanttChartRow {
  return {
    entry: entry(name),
    period: { startKey, endKey: startKey },
    thumbDataUrl: null,
    stageValue: null,
    tags,
  };
}

interface LaneOverrides {
  tagColors?: Record<string, string>;
  isRowFilteredOut?: (tags: readonly string[]) => boolean;
}

function lanes(scheduled: GanttChartRow[], overrides: LaneOverrides = {}) {
  // The view builds `scheduled` with `chartRowsFromEntries(entries, tagsByName)`,
  // so the path-keyed map carries exactly the tags of the rows.
  const tagsByName = new Map(scheduled.map((r) => [r.entry.path, r.tags]));
  const { result } = renderHook(() =>
    useTimelineLanes({
      scheduled,
      stages: STAGES,
      tagsByName,
      tagColors: overrides.tagColors ?? {},
      groups: NO_GROUPS,
      isRowFilteredOut: overrides.isRowFilteredOut,
    })
  );
  return result.current;
}

const paths = (rows: { chartRow: GanttChartRow }[]) => rows.map((r) => r.chartRow.entry.name);

describe('useTimelineLanes', () => {
  it('groups the rows into lanes in stage order, the no-stage lane last', () => {
    const { swimLanes, displayRows } = lanes([
      row('doing.txt', ['doing']),
      row('todo.txt', ['todo']),
      row('loose.txt', []),
    ]);
    assert.deepEqual(
      swimLanes.map((l) => l.value),
      ['todo', 'doing', null]
    );
    assert.deepEqual(
      displayRows.map((r) => [r.chartRow.entry.name, r.laneIndex]),
      [
        ['todo.txt', 0],
        ['doing.txt', 1],
        ['loose.txt', 2],
      ]
    );
  });

  it('omits stages that have no rows and the no-stage lane when nothing is loose', () => {
    const { swimLanes, displayRows } = lanes([row('todo.txt', ['todo'])]);
    assert.deepEqual(
      swimLanes.map((l) => l.value),
      ['todo']
    );
    assert.deepEqual(paths(displayRows), ['todo.txt']);
    assert.deepEqual(displayRows.map((r) => r.laneIndex), [0]);
  });

  it('sorts the rows inside a lane by start day, then by path', () => {
    const { displayRows } = lanes([
      row('late.txt', ['todo'], '2030-01-12'),
      row('zeta.txt', ['todo'], '2030-01-10'),
      row('alpha.txt', ['todo'], '2030-01-10'),
      row('loose-late.txt', [], '2030-01-20'),
      row('loose-early.txt', [], '2030-01-02'),
    ]);
    assert.deepEqual(paths(displayRows), [
      'alpha.txt',
      'zeta.txt',
      'late.txt',
      'loose-early.txt',
      'loose-late.txt',
    ]);
  });

  it('puts a row tagged with several stages in the lane of its first matching tag', () => {
    // Only the matching lane exists here, so look the stage up rather than
    // trusting a lane index.
    const laneOf = (current: ReturnType<typeof lanes>) =>
      current.swimLanes[current.displayRows[0].laneIndex].value;
    const doingFirst = lanes([row('both.txt', ['doing', 'todo'])]);
    assert.equal(laneOf(doingFirst), 'doing');
    const todoFirst = lanes([row('both.txt', ['todo', 'doing'])]);
    assert.equal(laneOf(todoFirst), 'todo');
    // Either way the row is listed once, not once per matching stage.
    assert.equal(todoFirst.displayRows.length, 1);
    assert.equal(todoFirst.swimLanes.length, 1);
  });

  it('keeps the chart rows themselves (tags, thumbnails) on the flattened list', () => {
    const withThumb = row('thumb.txt', ['todo']);
    withThumb.thumbDataUrl = 'data:image/png;base64,AAAA';
    const { displayRows } = lanes([withThumb]);
    assert.equal(displayRows[0].chartRow, withThumb);
  });

  it('drops the filtered rows from the flattened list', () => {
    const hideSecret = (tags: readonly string[]) => tags.includes('secret');
    const { displayRows, hiddenLaneCount } = lanes(
      [
        row('a.txt', ['todo', 'secret']),
        row('b.txt', ['todo']),
        row('c.txt', ['doing', 'secret']),
        row('d.txt', ['secret']),
      ],
      { isRowFilteredOut: hideSecret }
    );
    assert.deepEqual(paths(displayRows), ['b.txt']);
    // The "doing" lane and the no-stage lane lost every row; "todo" kept one.
    assert.equal(hiddenLaneCount, 2);
  });

  it('counts no hidden lanes without a filter, or when a lane keeps a row', () => {
    const all = lanes([row('a.txt', ['todo']), row('c.txt', ['doing'])]);
    assert.equal(all.hiddenLaneCount, 0);
    const partial = lanes([row('a.txt', ['todo']), row('b.txt', ['todo', 'x'])], {
      isRowFilteredOut: (tags) => tags.includes('x'),
    });
    assert.equal(partial.hiddenLaneCount, 0);
    assert.deepEqual(paths(partial.displayRows), ['a.txt']);
  });

  it('maps every stage and the no-stage lane to a tint', () => {
    const { stageColors } = lanes([row('a.txt', ['todo'])], {
      tagColors: { todo: '#ff0000' },
    });
    assert.equal(stageColors.get('todo'), '#ff0000');
    // "doing" has neither a tag colour nor a colour group: untinted, the
    // same `undefined` the no-stage lane gets (the stage's own `color`
    // field on `WorkflowStage` is not what tints a lane).
    assert.equal(stageColors.get('doing'), undefined);
    assert.equal(stageColors.get(null), undefined);
    assert.equal(stageColors.size, STAGES.length + 1);
  });

  it('returns an empty structure for an empty schedule', () => {
    const current = lanes([]);
    assert.deepEqual(current.swimLanes, []);
    assert.deepEqual(current.displayRows, []);
    assert.equal(current.hiddenLaneCount, 0);
    assert.ok(current.stageColors.has(null));
  });
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ renderHook, cleanup } = await import('@testing-library/react'));
});
afterEach(() => {
  cleanup();
});
after(() => {
  cleanupDom?.();
});
