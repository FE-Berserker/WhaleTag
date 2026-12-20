/**
 * `GanttTimeline` — the horizontally-scrolling chart surface.
 *
 * Owns:
 *   - The outer scroll container (`data-testid="gantt-scroll"`).
 *   - The day/week/month tick grid behind the bars.
 *   - The today vertical marker.
 *   - The single IntersectionObserver that lazy-loads row thumbnails
 *     (rootMargin `200px 0px` — preloads two viewports ahead).
 *
 * Pure layout. All business logic (zoom, scale derivation, drag commit)
 * lives elsewhere; this component only renders geometry. The Pan is
 * DOM-owned (`scrollLeft` on the scroller element) — never put it in
 * React state, that would re-mount the inner content every wheel tick.
 *
 * The scroller ref is forwarded (passed in from the parent) so the
 * parent can drive a scroll-to-Today from the toolbar button.
 *
 * Assembled from co-located modules: the day-key and tick math
 * (`timelineTicks.ts`), the layout constants and windowing math
 * (`timelineLayout.ts`), and the hooks for lane grouping, the render
 * window, keyboard navigation and the drop target. This file keeps the
 * props, the wheel handling and the wiring.
 */
import { useEffect, useMemo } from 'react';
import type { TFunction } from 'i18next';
import { Box } from '@mui/material';

import type { WorkflowStage } from '../../domain/workflow';
import { dayKeyDiff, todayKey } from '../../domain/gantt';
import type {
  GanttChartRow,
  GanttPeriod,
  GanttScale,
} from '../../domain/gantt';
import type { DirEntry } from '../../../shared/ipc-types';
import type { TagGroup } from '../../domain/tag-library';

import GanttRow from './GanttRow';
import { buildTicks } from './timelineTicks';
import { ROW_HEIGHT, THUMB_COL_WIDTH, TICK_HEIGHT } from './timelineLayout';
import { useTimelineLanes } from './useTimelineLanes';
import { useTimelineWindow } from './useTimelineWindow';
import { useTimelineKeyboard } from './useTimelineKeyboard';
import { useTimelineDropTarget } from './useTimelineDropTarget';
import { GanttTimelineEmptyState } from './GanttTimelineEmptyState';
import { GanttTimelineTicks } from './GanttTimelineTicks';
import { GanttTimelineLaneHeaders } from './GanttTimelineLaneHeaders';
import { GanttTimelineHiddenLanePlaceholder } from './GanttTimelineHiddenLanePlaceholder';

interface GanttTimelineProps {
  /** Forwarded scroller DOM ref so the parent view can drive the
   *  scroll-to-Today jump from its toolbar button. Typed as a mutable
   *  ref so we can write into it from a combined callback ref (we
   *  share the scroller's DOM node with react-dnd's drop target — see
   *  `setScrollerNode`). `useRef<HTMLDivElement | null>(null)` on the
   *  parent side is `MutableRefObject` and matches. */
  scrollerRef: { current: HTMLDivElement | null };
  scheduled: GanttChartRow[];
  scale: GanttScale;
  pxPerDay: number;
  readOnly: boolean;
  t: TFunction;
  /** Fired on double-click anywhere on the bar — opens the file. Single-
   *  click no longer routes through here; it goes through `onClick` so
   *  the view can pop the PeriodTagDialog instead. */
  onOpen: (entry: DirEntry) => void;
  /** Fired on a pure single-click (no drag) of the bar — the view wires
   *  this to open the PeriodTagDialog so the user can edit start/end.
   *  The PointerEvent is forwarded so the view can position the dialog
   *  near the click point instead of MUI's centered default. */
  onClick: (entry: DirEntry, e: React.PointerEvent) => void;
  /** Commits a new period for the given entry — bubbles to
   *  `data.onSetEntryDateTag` at the view level. */
  onCommit: (entry: DirEntry, next: GanttPeriod) => void;
  onContextMenu: (entry: DirEntry, clientX: number, clientY: number) => void;
  /** Bar fill color. Drives each row's `GanttBar.color` via
   *  `colorFor(row.entry)`. Post P1 #8 revert (2026-07-06) this returns
   *  a flat primary-ish blue; P1 #10 will replace the body with a
   *  per-entry `barColor` lookup from `.whale/wsd.json`. The signature
   *  is already on the future shape `(entry) => string` so this file
   *  won't need to change again. */
  colorFor: (entry: DirEntry) => string;
  /** `${path}|${modified}` -> data URL cache. Threaded through to the
   *  row's `<ThumbIcon>` — ThumbIcon owns the canonical cache-write
   *  semantics (cached hit / lazy load / type-glyph fallback). */
  thumbCache: Map<string, string>;
  /** Tag-library context for `<EntryTagChips>`. */
  tagColors: Record<string, string>;
  /** Path-keyed map of tags per entry. Used by swim-lane grouping
   *  (P0 #1) — `groupRowsByWorkflow` reads it to bucket each row
   *  into its workflow stage. Also passed to `GanttRow` indirectly
   *  via the existing tag-library context. */
  tagsByName: Map<string, string[]>;
  groups: TagGroup[];
  /** Active filter tag (drives chip "is filtered" highlight). */
  activeTag: string | null;
  /** Workflow stages used to group scheduled rows into swim lanes
   *  (P0 #1). Each stage becomes one lane (in `stages` order); rows
   *  with no workflow tag fall into a trailing "no stage" lane. The
   *  group's color (or built-in workflow color) tints each row's
   *  background. Pass `[]` to disable swim-lanes (everything falls
   *  into the single "no stage" lane — behaves as before this
   *  feature landed). */
  stages: WorkflowStage[];
  /** True iff the row's tags fail either the workflow or quadrant
   *  filter (P0 #5 + #6). Filtered rows render at opacity 0.3 and
   *  become non-interactive — drag/commit + onClick are blocked at
   *  the row + bar layer. Pure function from the view, kept here so
   *  the timeline can pass it through without recomputing. */
  isRowFilteredOut?: (tags: readonly string[]) => boolean;
  /** Click a tag chip — toggle it as the active filter. */
  onClickTag: (tag: string) => void;
  /** Right-click a chip — open the per-tag menu (remove). */
  onTagContextMenu: (
    entry: DirEntry,
    tag: string,
    x: number,
    y: number
  ) => void;
  /** Called once per dropped entry with the day-key (YYYY-MM-DD) under
   *  the drop point. The view wires this to `data.onSetEntryDateTag`
   *  with a 1-day period (startKey=endKey=dayKey). The drop is a no-op
   *  when the cursor is over the thumb column or past the scale's
   *  right edge — `dayKey` is null in that case and the view bails. */
  onDropEntry: (entry: DirEntry, dayKey: string | null) => void;
  /** P0 #4: keyboard 'T' shortcut scrolls the today line into view.
   *  The view already owns the toolbar Today button — we re-use the
   *  same handler so keyboard and click produce identical behavior. */
  onJumpToToday: () => void;
  /** Resolves a path back to its full entry — mirrors
   *  `FileCellData.resolveEntry`. Used by the drop handler to turn the
   *  dragged source paths into `DirEntry[]`. */
  resolveEntry?: (path: string) => DirEntry | undefined;
  /**
   * Fallback entry list for the drop handler: when `resolveEntry` fails
   * (e.g. the dropped file is in the directory but not in the visible
   * slice), fall back to a linear scan of all entries. Mirrors the same
   * two-tier pattern KanbanColumn's drop uses. */
  entries: DirEntry[];
  /** P0 #3: when the timeline is empty but Triage still has cards,
   *  the empty-state hint tells the user to drag a Triage card onto
   *  the chart (rather than the bare "no tasks" message). Plumbed
   *  from GanttView because Triage lives there, not in the timeline. */
  hasTriageHint?: boolean;
  /** P1 #9: ref to the inner chart-content Box for PNG export. The
   *  scroller itself has scrollbars; exporting the inner content gives
   *  the full timeline without chrome. */
  exportRef?: React.RefObject<HTMLDivElement | null>;
}
export default function GanttTimeline({
  scrollerRef,
  scheduled,
  scale,
  pxPerDay,
  readOnly,
  t,
  onOpen,
  onClick,
  onCommit,
  onContextMenu,
  colorFor,
  thumbCache,
  tagColors,
  tagsByName,
  groups,
  activeTag,
  stages,
  isRowFilteredOut,
  onClickTag,
  onTagContextMenu,
  onDropEntry,
  resolveEntry,
  entries: allEntries,
  hasTriageHint,
  onJumpToToday,
  exportRef,
}: GanttTimelineProps) {
  // (No IntersectionObserver here — row thumbnails use native
  // `<img loading="lazy">` and let the browser handle deferred decode.
  // See `GanttRow.tsx` header for the IO-vs-native decision.)

  // Wheel handler: ctrl/⌘+wheel suppresses browser pinch-zoom on macOS
  // but doesn't switch the Gantt zoom (Day/Week/Month switch happens via
  // the toolbar <Select>). Plain wheel that's purely vertical gets
  // translated to horizontal scroll for users on non-trackpad mice.
  useEffect(() => {
    const sc = scrollerRef.current;
    if (!sc) return undefined;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        return;
      }
      if (e.deltaX === 0 && e.deltaY !== 0) {
        // Translate vertical wheel to horizontal scroll. Trackpads emit
        // deltaX so they're unaffected.
        sc.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    };
    sc.addEventListener('wheel', onWheel, { passive: false });
    return () => sc.removeEventListener('wheel', onWheel);
  }, [scrollerRef]);

  // Tick grid for day/week/month. Guard: a 30-year view would render
  // ~11k ticks; fall back to month markers so the DOM stays bounded.
  const ticks = useMemo(() => buildTicks(scale, scale.zoom), [scale]);

  // Today marker — pixel position relative to the chart's inner
  // scroller origin. Combined with THUMB_COL_WIDTH on render so the
  // line is offset past the sticky thumb column.
  const todayX = useMemo(() => {
    const offsetDays = dayKeyDiff(scale.startKey, todayKey());
    return offsetDays * pxPerDay;
  }, [scale.startKey, pxPerDay]);

  // Inner content width: `totalDays * pxPerDay + thumb column` so the
  // scroll container has its long axis. The thumb column is rendered
  // sticky inside each row, so the bar geometry starts at 0 in chart
  // coordinates and the column overlays the leftmost 200 px.
  const innerWidth = scale.totalDays * pxPerDay;
  const { swimLanes, stageColors, displayRows, hiddenLaneCount } =
    useTimelineLanes({
      scheduled,
      stages,
      tagsByName,
      tagColors,
      groups,
      isRowFilteredOut,
    });
  const { renderRangeV2, visibleScheduled } = useTimelineWindow({
    scrollerRef,
    rows: displayRows,
    extraRows: hiddenLaneCount > 0 ? 1 : 0,
  });
  const { focusedPath, setFocusedPath, tabIndexFor, onKeyDown: onKeyDownScroller } =
    useTimelineKeyboard({
      scheduled,
      displayRows,
      onClick,
      onCommit,
      onJumpToToday,
      readOnly,
    });
  const { dropRef, setScrollerNode } = useTimelineDropTarget({
    scrollerRef,
    readOnly,
    entries: allEntries,
    resolveEntry,
    onDropEntry,
  });

  if (scheduled.length === 0) {
    return (
      <GanttTimelineEmptyState
        dropRef={dropRef}
        hasTriageHint={hasTriageHint}
        t={t}
      />
    );
  }

  return (
    <Box
      ref={setScrollerNode}
      data-testid="gantt-scroll"
      tabIndex={-1}
      onKeyDown={onKeyDownScroller}
      sx={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        bgcolor: 'background.default',
        position: 'relative',
        overflowX: 'auto',
        overflowY: 'auto',
        outline: 'none', // suppress the scroller's own focus outline;
                         // the focused bar carries the ring instead
      }}
    >
      <Box
        ref={exportRef}
        data-testid="gantt-chart-content"
        sx={{
          position: 'relative',
          width: innerWidth + THUMB_COL_WIDTH,
          // Min height: each rendered row + optional hidden-lane
          // placeholder at the bottom. Windowing keeps the live DOM
          // bounded; this just gives the scroller an accurate scrollbar.
          minHeight:
            TICK_HEIGHT +
            (displayRows.length + (hiddenLaneCount > 0 ? 1 : 0)) * ROW_HEIGHT,
        }}
      >
        <GanttTimelineTicks ticks={ticks} todayX={todayX} />

        {/* Swim-lane headers sit at the top of every lane (the first one
            included), at the top edge of the lane's first row. */}
        <GanttTimelineLaneHeaders
          visibleScheduled={visibleScheduled}
          renderRangeV2={renderRangeV2}
          displayRows={displayRows}
          swimLanes={swimLanes}
          stageColors={stageColors}
          t={t}
        />

        {/* Task rows — windowed. Each visible row is annotated with
            its lane + the lane's color so the row can tint its own
            background without re-deriving the stage color. */}
        {visibleScheduled.map((displayRow, sliceIdx) => {
          const i = renderRangeV2.firstRow + sliceIdx;
          const row = displayRow.chartRow;
          const filtered = isRowFilteredOut?.(row.tags) ?? false;
          const stageValue = swimLanes[displayRow.laneIndex]?.value ?? null;
          const stageColor = stageColors.get(stageValue);
          return (
            <GanttRow
              key={row.entry.path}
              row={row}
              top={TICK_HEIGHT + i * ROW_HEIGHT}
              rowHeight={ROW_HEIGHT}
              pxPerDay={pxPerDay}
              thumbColWidth={THUMB_COL_WIDTH}
              scaleStartKey={scale.startKey}
              scaleTotalDays={scale.totalDays}
              readOnly={readOnly}
              filteredOut={filtered}
              // Swim-lane visual: low-opacity tint of the stage color
              // as the row's background. `undefined` (= "no stage"
              // lane, or stages=[]) leaves the background untouched.
              // The bar's `colorFor` (quadrant-derived) stays
              // independent per the §9.4 design decision.
              laneTintColor={stageColor}
              colorFor={colorFor}
              thumbCache={thumbCache}
              tagColors={tagColors}
              groups={groups}
              activeTag={activeTag}
              t={t}
              onClickTag={onClickTag}
              onTagContextMenu={onTagContextMenu}
              onOpen={onOpen}
              onClick={onClick}
              onCommit={onCommit}
              onContextMenu={onContextMenu}
              // P0 #2: reuse the todayKey computed for the today line so
              // the bar's overdue/in-progress classification is in sync
              // with the line itself.
              todayKey={todayKey()}
              // P0 #4: keyboard navigation — the timeline owns the
              // focused state and threads it to each bar.
              focused={focusedPath === row.entry.path}
              tabIndex={tabIndexFor(row.entry.path)}
              onBarFocus={setFocusedPath}
            />
          );
        })}
      <GanttTimelineHiddenLanePlaceholder
        hiddenLaneCount={hiddenLaneCount}
        displayRows={displayRows}
        renderRangeV2={renderRangeV2}
        t={t}
      />
      </Box>
    </Box>
  );
}

// Kept here for the callers that import them from the timeline module.
export { computeRenderRange, ROW_OVERSCAN } from './timelineLayout';
export { dayKeyFromClientX } from './timelineTicks';
