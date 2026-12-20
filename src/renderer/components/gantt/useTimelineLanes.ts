import { useMemo } from 'react';

import type { WorkflowStage } from '../../domain/workflow';
import { getTagColor } from '../../domain/tag-colors';
import { groupRowsByWorkflow, type GanttChartRow } from '../../domain/gantt';
import type { TagGroup } from '../../domain/tag-library';

/** One row of the flattened lane list: the scheduled row plus the index of
 *  the swim lane it belongs to. Lanes left empty by the row filter are
 *  skipped in this list; they get a single placeholder row below instead. */
export interface DisplayRow {
  chartRow: GanttChartRow;
  laneIndex: number;
}

interface TimelineLanesOptions {
  scheduled: GanttChartRow[];
  stages: WorkflowStage[];
  tagsByName: Map<string, string[]>;
  tagColors: Record<string, string>;
  groups: TagGroup[];
  isRowFilteredOut?: (tags: readonly string[]) => boolean;
}

/** Swim-lane grouping of the scheduled rows, flattened into the ordered
 *  row list the windowed timeline renders, plus the count of lanes whose
 *  rows were all filtered out. */
export function useTimelineLanes({
  scheduled,
  stages,
  tagsByName,
  tagColors,
  groups,
  isRowFilteredOut,
}: TimelineLanesOptions) {
  // ── Swim-lane grouping (P0 #1) ───────────────────────────────────
  // Each lane = one workflow stage (in `stages` order); trailing
  // "no stage" lane catches rows without a workflow tag. Within a
  // lane rows are sorted by `period.startKey` ascending (per
  // `groupRowsByWorkflow`'s stable sort). Rows failing the filter
  // are dropped from each lane's display; lanes that become empty
  // after filtering get ONE collapsed placeholder row so the user
  // knows the lane exists (and can reset the filter to bring rows
  // back).
  //
  // We flatten to a single ordered `displayRows` array (with each row
  // annotated by its `laneIndex`) so the existing vertical windowing
  // math keeps working unchanged — the lane structure is rendered
  // via absolutely-positioned dividers at the lane boundaries, NOT
  // by inserting divider rows into the slice.
  const swimLanes = useMemo(() => {
    const tasks = scheduled.map((r) => ({
      entry: r.entry,
      period: r.period,
    }));
    return groupRowsByWorkflow(tasks, stages, tagsByName);
  }, [scheduled, stages, tagsByName]);

  /** Per-stage color (the same color Kanban columns use). Computed
   *  once per render via the shared `getTagColor` helper so per-tag
   *  overrides + group colors all flow through the existing tag-color
   *  precedence rules. `null` = the "no stage" lane (untinted). */
  const stageColors = useMemo(() => {
    const out = new Map<string | null, string | undefined>();
    for (const stage of stages) {
      out.set(stage.value, getTagColor(stage.value, tagColors, groups));
    }
    out.set(null, undefined);
    return out;
  }, [stages, tagColors, groups]);

  // Index once for both lane passes. Keep the first row per path, matching
  // the previous Array.find semantics even if duplicate paths are supplied.
  const scheduledByPath = useMemo(() => {
    const index = new Map<string, GanttChartRow>();
    for (const row of scheduled) {
      if (!index.has(row.entry.path)) index.set(row.entry.path, row);
    }
    return index;
  }, [scheduled]);

  const displayRows = useMemo<DisplayRow[]>(() => {
    const out: DisplayRow[] = [];
    swimLanes.forEach((lane, idx) => {
      // Re-derive the original chartRow for each task (we threw away
      // `tags` / `thumbDataUrl` when calling `groupRowsByWorkflow`).
      const tasksWithRow: DisplayRow[] = [];
      for (const t of lane.tasks) {
        const cr = scheduledByPath.get(t.entry.path);
        if (!cr) continue;
        if (isRowFilteredOut && isRowFilteredOut(cr.tags)) continue;
        tasksWithRow.push({ chartRow: cr, laneIndex: idx });
      }
      if (tasksWithRow.length === 0) return; // skip empty lanes here
      out.push(...tasksWithRow);
    });
    return out;
    // Re-derive when scheduled / lanes / filter change.
  }, [swimLanes, scheduledByPath, isRowFilteredOut]);

  /** Number of lanes that have rows but ALL of those rows are filtered
   *  out. Used to render the "N stages hidden" collapsed placeholder.
   *  Only counted when the user has actually narrowed a filter — in
   *  the neutral state an empty lane is just an empty lane (no rows
   *  were ever scheduled into it), which doesn't need a placeholder. */
  const hiddenLaneCount = useMemo(() => {
    if (!isRowFilteredOut) return 0;
    let n = 0;
    for (const lane of swimLanes) {
      if (lane.tasks.length === 0) continue; // truly empty (no rows ever)
      const allHidden = lane.tasks.every((t) => {
        const cr = scheduledByPath.get(t.entry.path);
        return cr ? isRowFilteredOut(cr.tags) : false;
      });
      if (allHidden) n++;
    }
    return n;
  }, [swimLanes, scheduledByPath, isRowFilteredOut]);
  return { swimLanes, stageColors, displayRows, hiddenLaneCount };
}
