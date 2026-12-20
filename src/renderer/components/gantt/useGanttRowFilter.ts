/**
 * The two filter dimensions of the Gantt view — workflow stage and
 * quadrant — and the row predicate they combine into.
 *
 * Moved verbatim out of `GanttView.tsx` (docs/19 P3-28). Each dimension
 * is independent — the row is filtered IN iff BOTH dimensions let it
 * pass. See [useGanttTagFilter.ts](./useGanttTagFilter.ts) for the
 * "passes" predicate (which keeps tag-less rows visible).
 */
import { useCallback, useMemo } from 'react';

import { QUADRANT_VALUES } from '../../../shared/smart-tags';
import type { GanttChartRow } from '../../domain/gantt';
import type { WorkflowStage } from '../../domain/workflow';
import { useGanttTagFilter, type GanttTagFilter } from './useGanttTagFilter';

export interface GanttRowFilterResult {
  /** Workflow stage values — the item list of the workflow filter. */
  stageValues: string[];
  workflowFilter: GanttTagFilter<string>;
  quadrantFilter: GanttTagFilter<string>;
  /** True iff the row's tags fail any active filter — the row should
   *  render at opacity 0.3 and become non-interactive. */
  isRowFilteredOut: (tags: readonly string[]) => boolean;
  /** True iff every scheduled row is filtered out — the view renders the
   *  "all rows filtered" empty state below the toolbar. */
  allFilteredOut: boolean;
}

/** True iff the row's tags fail any active filter. */
export function rowIsFilteredOut(
  tags: readonly string[],
  workflowFilter: GanttTagFilter<string>,
  quadrantFilter: GanttTagFilter<string>
): boolean {
  if (!workflowFilter.passes(tags)) return true;
  if (!quadrantFilter.passes(tags)) return true;
  return false;
}

/** True iff there is at least one scheduled row and every one of them is
 *  filtered out. */
export function everyRowFilteredOut(
  scheduled: readonly GanttChartRow[],
  isRowFilteredOut: (tags: readonly string[]) => boolean
): boolean {
  return (
    scheduled.length > 0 && scheduled.every((r) => isRowFilteredOut(r.tags))
  );
}

export function useGanttRowFilter(
  stages: readonly WorkflowStage[],
  scheduled: readonly GanttChartRow[]
): GanttRowFilterResult {
  const stageValues = useMemo(() => stages.map((s) => s.value), [stages]);
  const workflowFilter = useGanttTagFilter<string>('workflow', stageValues);
  const quadrantFilter = useGanttTagFilter<string>('quadrant', QUADRANT_VALUES);

  const isRowFilteredOut = useCallback(
    (tags: readonly string[]): boolean =>
      rowIsFilteredOut(tags, workflowFilter, quadrantFilter),
    [workflowFilter, quadrantFilter]
  );

  const allFilteredOut = useMemo(
    () => everyRowFilteredOut(scheduled, isRowFilteredOut),
    [scheduled, isRowFilteredOut]
  );

  return {
    stageValues,
    workflowFilter,
    quadrantFilter,
    isRowFilteredOut,
    allFilteredOut,
  };
}
