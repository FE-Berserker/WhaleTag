/**
 * Gantt view (Tasks §3.3) — pure-DOM timeline replacement for the old
 * ECharts custom-series implementation.
 *
 * Layout (top to bottom):
 *
 *   ┌──────────────────────────────────────────────────────────────┐
 *   │ [Day | Week | Month] [1w | 2w | 1m | 1q]    Today              │ ← toolbar
 *   ├──────────────────────────────────────────────────────────────┤
 *   │ [thumb] a.txt   ──────[█████]─────────────────                │
 *   │ [thumb] b.txt   ──[███]────                                    │ ← GanttTimeline
 *   │ [thumb] c.txt       ─────────[████████]──                     │
 *   │─│ today                                              ─│       │ ← red today line
 *   ├──────────────────────────────────────────────────────────────┤
 *   │ No schedule (Triage, horizontal EntryCards)                  │ ← Triage
 *   └──────────────────────────────────────────────────────────────┘
 *
 * Why pure-DOM:
 *   The ECharts version (this file's previous 954-line incarnation) used
 *   `series.type: 'custom'` with `renderItem`, which fights ECharts'
 *   internal hit-test pipeline: every `mouseup` / `mouseout` triggers
 *   `CustomSeriesModel.getDataParams` whose first read is
 *   `data.getRawIndex()` — and our child elements (image / text /
 *   rect / group) carry no data hookup, so dataIndex is undefined and
 *   the call throws. The fix was a `silent: true` patch but the
 *   underlying coupling — px-per-day round-tripping through
 *   `convertToPixel` / `convertFromPixel`, `notMerge: true` thrashing
 *   on every pointermove, a Today button that did nothing — stayed.
 *
 *   The replacement is a horizontally-scrolling `<div>` with rows as
 *   absolutely-positioned children, native scrollbars for pan, and a
 *   three-state pointer-drag state machine in `useBarDrag`. The other
 *   3 ECharts consumers (`CalendarView`, `TagCloudView`, `FolderVizView`)
 *   still import echarts — `echarts-for-react` stays in package.json.
 *
 * Composition (docs/19 P3-28 — everything but the wiring moved out
 * verbatim; this file only derives the scheduled / triage rows and
 * composes the pieces):
 *   - [GanttToolbar](./gantt/GanttToolbar.tsx) — zoom / range / filter
 *     Selects, PNG export cluster, Today button, plus the
 *     "all rows filtered" banner (`GanttFilteredEmpty`)
 *   - [GanttTimeline](./gantt/GanttTimeline.tsx) — the rows themselves
 *   - [GanttTriage](./gantt/GanttTriage.tsx) — unscheduled tray + its
 *     drop target and breathing hint
 *   - [useGanttScale](./gantt/useGanttScale.ts) — zoom / quick-range /
 *     visible scale + the shared scroll-to-Today
 *   - [useGanttRowFilter](./gantt/useGanttRowFilter.ts) — workflow +
 *     quadrant filters and the row predicate they combine into
 *   - [useGanttExport](./gantt/useGanttExport.ts) — save / save-as /
 *     copy-to-clipboard + the notice Snackbar text
 *   - [useGanttEntryMenu](./gantt/useGanttEntryMenu.ts) — right-click
 *     menu state: sources, current tags, filtered-source gate
 *   - [useGanttTimelineActions](./gantt/useGanttTimelineActions.ts) —
 *     drop on a day / drag commit / single-click period dialog
 *   - [useGanttTriage](./gantt/useGanttTriage.ts) — Triage drop target +
 *     one-shot breathing hint
 *
 * Toolbar:
 *   - Day / Week / Month `Select` — persisted via `useGanttZoom` to
 *     `localStorage[whale-task-gantt-zoom]` (key reused for back-compat).
 *   - Today IconButton — calls `useScrollToToday`'s callback on the
 *     scroller ref. This is the fix for the legacy `setZoomState((z) => z); void today;`
 *     no-op at the old L682-L690.
 *
 * Triage:
 *   Unchanged react-dnd `useDrop(DND_TYPE_FILE)` pattern. P1-2 (gui-audit
 *   2026-11): a drop clears the whole batch through
 *   `data.onRemoveEntryDateTags?.(sources)` (one `saveMany` on the host),
 *   falling back to per-source `data.onRemoveEntryDateTag?.(e)` for legacy
 *   hosts. Still NOT `onMoveToColumn(null, …)` — distinct path; see
 *   `renderer/domain/gantt.ts` invariant #3.
 *
 * Right-click menu:
 *   `<GanttEntryMenu>` unchanged; same props the legacy version wired.
 *
 * `data-testid`s preserved (legacy loader relied on them):
 *   - `gantt-view`       — outer container
 *   - `gantt-today`      — toolbar Today button
 *   - `gantt-scroll`     — scroller (was ReactECharts wrapper parent)
 *   - `gantt-triage`     — Triage tray root
 *   - `gantt-triage-readonly` — lock icon in Triage when readOnly
 */

import { useCallback, useMemo, useRef } from 'react';
import { Box, Snackbar } from '@mui/material';

import type { DirEntry } from '../../shared/ipc-types';
import type { WorkflowStage } from '../domain/workflow';
import { chartRowsFromEntries, entriesWithoutPeriod } from '../domain/gantt';
import type { FileCellData } from '-/components/file-cell';
import GanttEntryMenu from '-/components/GanttEntryMenu';

import GanttTimeline from './gantt/GanttTimeline';
import GanttToolbar, { GanttFilteredEmpty } from './gantt/GanttToolbar';
import GanttTriage from './gantt/GanttTriage';
import { useGanttScale, useScrollToToday } from './gantt/useGanttScale';
import { useGanttRowFilter } from './gantt/useGanttRowFilter';
import { useGanttExport } from './gantt/useGanttExport';
import { useGanttEntryMenu } from './gantt/useGanttEntryMenu';
import { useGanttTimelineActions } from './gantt/useGanttTimelineActions';

interface GanttViewProps {
  /** Same shared per-cell handler bag Kanban / Matrix use. */
  data: FileCellData;
  stages: WorkflowStage[];
  onMoveToColumn: (
    sources: DirEntry[],
    targetValue: string | null,
    stageValues: string[]
  ) => void;
}

export default function GanttView({ data, stages, onMoveToColumn }: GanttViewProps) {
  const {
    entries,
    tagsByName,
    thumbCache,
    t,
    readOnly,
    tagColors,
    groups,
    activeTag,
    onClickTag,
    onTagContextMenu,
  } = data;

  // ── Scheduled / triage split (same data-shaping the legacy view had) ─
  const scheduled = useMemo(
    () => chartRowsFromEntries(entries, tagsByName, thumbCache),
    [entries, tagsByName, thumbCache]
  );
  const triage = useMemo(
    () => entriesWithoutPeriod(entries, tagsByName),
    [entries, tagsByName]
  );

  // ── Zoom + scale ─
  const { zoom, setZoom, range, setRange, pxPerDay, scale } =
    useGanttScale(scheduled);

  // ── Filter dimensions (P0 #5 + #6) ─
  // Workflow filter mirrors Kanban's column axis; quadrant filter
  // mirrors Matrix's quadrant axis.
  const {
    stageValues,
    workflowFilter,
    quadrantFilter,
    isRowFilteredOut,
    allFilteredOut,
  } = useGanttRowFilter(stages, scheduled);

  // ── Scroller ref + scroll-to-Today ─
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const exportRef = useRef<HTMLDivElement | null>(null);
  const scrollToToday = useScrollToToday(scale, pxPerDay, scrollerRef);

  // ── P1 #9: PNG export of the visible timeline ──────────────────────
  const {
    exporting,
    exportError,
    handleSave,
    handleSaveAs,
    onCopyToClipboard,
    exportNotice,
    clearExportNotice,
  } = useGanttExport(exportRef, t);

  // ── Bar fill color (#10 立 revert 2026-07-06) ─────────────────────
  // Tag-derive chain (P1 #8, 2026-07-05) is REVERTED: it pulled bar color
  // from `getTagColor(tags)`, which made the color depend on tag array
  // order (fragile), pulled workflow tags through (clashing with swim
  // lane tint), and conflated "what color is this bar" with "what tags
  // does this entry have". The replacement (P1 #10) lets the user set
  // a per-entry override via the bar right-click menu; until that lands
  // we fall back to a single primary-ish blue for every bar.
  //
  // The signature is already on the new shape `(entry: DirEntry) => string`
  // so the call sites in `GanttRow` and `GanttTimeline` don't need to
  // change again when #10 lands — only this body will.
  const colorFor = useCallback((_entry: DirEntry): string => '#3b82f6', []);

  // ── Per-card right-click menu + the callbacks GanttTimeline takes ─
  const entryMenu = useGanttEntryMenu(data, isRowFilteredOut);
  const { handleDropEntry, handleCommit, handleClickPeriod } =
    useGanttTimelineActions(data, readOnly, tagsByName);

  return (
    <Box
      data-testid="gantt-view"
      sx={{
        height: '100%',
        width: '100%',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        overflow: 'hidden',
      }}
    >
      <GanttToolbar
        zoom={zoom}
        setZoom={setZoom}
        range={range}
        setRange={setRange}
        stageValues={stageValues}
        workflowFilter={workflowFilter}
        quadrantFilter={quadrantFilter}
        tagColors={tagColors}
        groups={groups}
        t={t}
        exporting={exporting}
        exportError={exportError}
        handleSave={handleSave}
        handleSaveAs={handleSaveAs}
        onCopyToClipboard={onCopyToClipboard}
        scrollToToday={scrollToToday}
      />

      {allFilteredOut ? (
        <GanttFilteredEmpty
          workflowFilter={workflowFilter}
          quadrantFilter={quadrantFilter}
          stageValues={stageValues}
          t={t}
        />
      ) : null}

      {/* Timeline (pure-DOM, with scroller ref forwarded for the
          scroll-to-Today callback). */}
      <GanttTimeline
        scrollerRef={scrollerRef}
        scheduled={scheduled}
        scale={scale}
        pxPerDay={pxPerDay}
        readOnly={readOnly}
        entries={entries}
        t={t}
        thumbCache={thumbCache}
        tagColors={tagColors}
        tagsByName={tagsByName}
        groups={groups}
        activeTag={activeTag}
        isRowFilteredOut={isRowFilteredOut}
        stages={stages}
        onClickTag={onClickTag}
        onTagContextMenu={onTagContextMenu}
        onOpen={data.onOpen}
        // Drop target for unscheduled files: GanttTimeline resolves the
        // drag item to DirEntry[] + a dayKey under the cursor; we just
        // translate to a 1-day period (startKey=endKey=dayKey) and
        // route through `data.onSetEntryDateTag` so the exclusion family rule
        // (one period per file) and any sidecar persistence run as usual.
        // `dayKey === null` means the cursor was over the thumb column
        // or past the chart's right edge — we treat that as a no-op
        // (GanttTimeline also bails when the scroller ref is unmounted,
        // which covers the rare race during fast unmounts).
        // P1-5: stabilized as `handleDropEntry` so memo'd <GanttRow> bails
        // out on unrelated re-renders.
        onDropEntry={handleDropEntry}
        resolveEntry={data.resolveEntry}
        // Single-click on a taskbar opens the period-edit dialog
        // (populated with the entry's current start/end). Drag-to-move
        // / drag-to-resize commit through `onCommit` unchanged. File
        // opening moves to right-click → GanttEntryMenu → "Open" (or
        // any external double-click handler the parent may wire up).
        onClick={handleClickPeriod}
        onCommit={handleCommit}
        onContextMenu={entryMenu.openMenu}
        colorFor={colorFor}
        hasTriageHint={triage.length > 0}
        // P1 #9: ref to the inner chart-content Box for PNG export.
        exportRef={exportRef}
        // P0 #4: keyboard 'T' shortcut reuses the toolbar Today button
        // handler — same scroll math, same behavior.
        onJumpToToday={scrollToToday}
      />

      {/* Triage: entries with no period. Always rendered — a tray that
          vanishes when empty leaves no drop target to drag a bar back to
          unscheduled. */}
      <GanttTriage
        data={data}
        triage={triage}
        scheduledCount={scheduled.length}
        readOnly={readOnly}
        t={t}
        openEntryMenu={entryMenu.openMenu}
      />

      {/* Domain right-click menu. Identical props to the legacy view. */}
      <GanttEntryMenu
        ctx={entryMenu.ctx}
        onClose={entryMenu.closeMenu}
        stageValues={stageValues}
        tagColors={data.tagColors}
        groups={data.groups}
        sources={entryMenu.sources}
        currentTags={entryMenu.currentTags}
        t={data.t}
        readOnly={data.readOnly}
        // P0 #5/#6: gate write actions when any source is filtered
        // out (acts as "selectively disabled" without conflating with
        // the location-level readOnly).
        hasFilteredSource={entryMenu.hasFilteredSource}
        onMoveToColumn={onMoveToColumn}
        onAddTag={(entry, tag) => data.onAddTag?.(entry, tag)}
        onRemoveTag={(entry, tag) => data.onRemoveTag?.(entry, tag)}
        onSetEntryDateTag={(entry, tag) =>
          data.onSetEntryDateTag?.(entry, tag)
        }
        onRemoveEntryDateTag={(entry) =>
          data.onRemoveEntryDateTag?.(entry)
        }
        onOpen={(entry) => data.onOpen(entry)}
        onDelete={(entry) => data.onDelete(entry)}
        onMoreFileActions={entryMenu.onMoreFileActions}
      />

      {/* P1 #9: PNG export notice (mirrors CalendarView's snackbar). The
          state lives in `useGanttExport` and is set by the copy handler;
          the Snackbar itself is autoHide so it doesn't persist after a
          click. The save / save-as buttons rely on the `exportError`
          tooltip for failure feedback rather than surfacing a notice here —
          the dialog / write result already speaks for itself. */}
      <Snackbar
        open={exportNotice !== null}
        autoHideDuration={2400}
        onClose={clearExportNotice}
        message={exportNotice ?? ''}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      />
    </Box>
  );
}
