import { memo, useRef } from 'react';
import { useDrag, useDrop } from 'react-dnd';
import { Box, Card, Typography } from '@mui/material';

import type { DirEntry } from '../../shared/ipc-types';
import {
  DND_TYPE_FILE,
  DND_TYPE_TAG,
  type TagDragItem,
} from '-/services/dnd';
import { stripTagsFromName } from '-/services/tags';
import {
  buildFileDragItem,
  lookupEntry,
  lookupEntryIndex,
  type FileCellData,
} from '-/components/file-cell';
import ThumbIcon from '-/components/ThumbIcon';
import EntryTagChips from '-/components/EntryTagChips';
import { EMPTY_ARR } from '-/constants';
import { usePeriodTagDialog } from './PeriodTagDialog';
import { todayIsoLocal } from '../domain/calendar';

const CARD_THUMB = 40;
const MAX_TAGS_PER_CARD = 4;
// P0-4② (perf audit): exported so the virtualized EntryCardStack can seed its
// `useDynamicRowHeight` default with the card's minimum height.
export const CARD_MIN_HEIGHT = 84;

// P2-5 (perf audit): hoisted so the memo'd <EntryTagChips> gets a referentially
// stable `containerSx` prop instead of a fresh `{ flexWrap: 'wrap' }` per render.
const TAG_CHIPS_SX = { flexWrap: 'wrap' } as const;

/**
 * A draggable file card — thumbnail + name + tag chips — shared by the Kanban
 * and Matrix board views. Drags as a FileDragItem (the whole selection if the
 * card is selected, else just itself); click/right-click reuse the FileCellData
 * handler bag so behavior matches the list/grid.
 *
 * H.25 P0-2: an optional `renderContextMenu` prop lets a parent (KanbanView)
 * inject a domain-aware right-click menu. When provided, the right-click goes
 * to that instead of the generic `data.onContextEntry` (which is what
 * list/grid/Matrix continue to use). FileList doesn't pass this prop, so the
 * fallback path is the existing FileList behavior.
 */
function EntryCardBase({
  entry,
  data,
  renderContextMenu,
}: {
  entry: DirEntry;
  data: FileCellData;
  /**
   * Optional domain-aware right-click override. When set, takes precedence
   * over `data.onContextEntry` so the Kanban view can show its task menu
   * instead of the generic file operations. List/grid callers omit this.
   */
  renderContextMenu?: (entry: DirEntry, x: number, y: number) => void;
}) {
  const {
    entries,
    tagsByName,
    activeTag,
    tagColors,
    groups,
    t,
    thumbCache,
    readOnly,
    isSelected,
    onSelectRow,
    onOpen,
    onDelete,
    onClickTag,
    onTagContextMenu,
    onContextEntry,
    onDropTag,
  } = data;

  // Prefer the parent's selected-path Set for O(1) membership checks. The
  // complete payload is deliberately NOT built here: doing so once per visible
  // selected card made every render walk the whole directory.
  const selected = data.selectedPaths?.has(entry.path) ?? isSelected(entry);
  const resolveEntry =
    data.resolveEntry ?? ((path: string) => lookupEntry(data, path));

  // Standalone/legacy card hosts expose entries + isSelected instead of the
  // FileList Set. Build their Set only for an actual drag gesture, preserving
  // multi-select behavior without paying a directory walk on every render.
  const selectedPathsForDrag = (): ReadonlySet<string> => {
    if (data.selectedPaths) return data.selectedPaths;
    const dragged = selected
      ? data.entries.filter((candidate) => isSelected(candidate))
      : [entry];
    return new Set(dragged.map((candidate) => candidate.path));
  };

  // Resolve the selection lazily when dragging starts. Besides removing the
  // render-time directory walk, this observes FileList's in-place Set updates
  // instead of caching a stale payload. The host resolver is Map-backed; the
  // lookupEntry fallback is only for standalone/legacy hosts.
  const [{ isDragging }, dragRef] = useDrag(
    () => ({
      type: DND_TYPE_FILE,
      item: () => buildFileDragItem(entry, selectedPathsForDrag(), resolveEntry),
      canDrag: () => !readOnly,
      collect: (monitor) => ({ isDragging: monitor.isDragging() }),
    }),
    [entry, data, resolveEntry, readOnly, selected, isSelected]
  );

  // Tag-drop target on the card itself. Mirrors the list/grid row pattern
  // in Row.tsx + the multi-select batch rule from GalleryCell.tsx so dragging
  // a tag chip from the Tag Library onto a Kanban/Matrix card applies the
  // tag (or to every selected entry if the card is part of a multi-selection).
  //
  // Period branch: dropping the `period:` fold chip opens the date dialog
  // and writes the resolved `YYYYMMDD-YYYYMMDD` token via the same
  // `onDropTag` path. Without this branch, dropping `period:` would write
  // the literal string and break the date-tag filter.
  const { openDialog: openPeriodDialog } = usePeriodTagDialog();
  const dropPeriodFor = useRef<DirEntry[] | null>(null);

  const [{ isOver, canDrop }, dropRef] = useDrop<
    TagDragItem,
    unknown,
    { isOver: boolean; canDrop: boolean }
  >(
    () => ({
      accept: [DND_TYPE_TAG],
      canDrop: () => !readOnly,
      drop: (item) => {
        if (!onDropTag) return;
        if (item.tag === 'period:') {
          const targets =
            selected &&
            data.selectedPaths &&
            data.selectedPaths.size > 1
              ? entries.filter((e) => data.selectedPaths!.has(e.path))
              : [entry];
          dropPeriodFor.current = targets;
          openPeriodDialog({
            defaultStart: todayIsoLocal(),
            defaultEnd: todayIsoLocal(),
            onConfirm: (period) => {
              const t = dropPeriodFor.current;
              dropPeriodFor.current = null;
              if (t) for (const target of t) onDropTag(target, period, undefined);
            },
          });
          return;
        }
        // Batch rule — same as GalleryCell: a drop on a selected card with
        // more than one selected entry tags every selected entry, not just
        // the drop target.
        if (
          selected &&
          data.selectedPaths &&
          data.selectedPaths.size > 1
        ) {
          const targets = entries.filter((e) =>
            data.selectedPaths!.has(e.path)
          );
          for (const target of targets) {
            onDropTag(target, item.tag, item.functionality);
          }
        } else {
          onDropTag(entry, item.tag, item.functionality);
        }
      },
      collect: (monitor) => ({
        isOver: monitor.isOver(),
        canDrop: monitor.canDrop(),
      }),
    }),
    [entry, entries, selected, data.selectedPaths, readOnly, onDropTag]
  );

  const dropActive = isOver && canDrop;

  const tags = tagsByName.get(entry.path) ?? EMPTY_ARR;

  // H.25 P2-1: keyboard reachability. Finder / Explorer convention:
  //   Enter — open the file
  //   Space — toggle selection (keep focus on this card)
  //   Delete — remove (readOnly aware)
  // We use `tabIndex={0}` so the card is part of the tab order (the previous
  // `-1` meant it was only reachable via mouse / drag), and stop space from
  // scrolling the page inside the column.
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      onOpen(entry);
    } else if (e.key === ' ') {
      e.preventDefault();
      // P2-8: O(1) through the host's path→index map (was a per-press scan).
      const index = lookupEntryIndex(data, entry.path);
      if (index >= 0) {
        onSelectRow(index, { shift: false, toggle: true });
      }
    } else if (e.key === 'Delete') {
      if (readOnly || !onDelete) return;
      e.preventDefault();
      onDelete(entry);
    }
  };

  return (
    <Card
      ref={(node: HTMLDivElement | null) => {
        // Combine drag-source ref + tag-drop ref on the same Card. Same
        // pattern as GalleryCell.tsx — both `useDrag` and `useDrop` need
        // to attach to the underlying DOM node.
        dragRef(node);
        dropRef(node);
      }}
      variant="outlined"
      tabIndex={0}
      role="button"
      aria-label={entry.name}
      title={entry.name}
      data-entry-path={entry.path}
      onClick={(e) => {
        // P2-8: O(1) through the host's path→index map (was a scan per click).
        const index = lookupEntryIndex(data, entry.path);
        if (index >= 0) {
          onSelectRow(index, {
            shift: e.shiftKey,
            toggle: e.ctrlKey || e.metaKey,
          });
        }
      }}
      onDoubleClick={() => onOpen(entry)}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        (renderContextMenu ?? onContextEntry)(entry, e.clientX, e.clientY);
      }}
      onKeyDown={handleKeyDown}
      sx={{
        display: 'flex',
        flexDirection: 'column',
        gap: 0.5,
        p: 1,
        mb: 1,
        minHeight: `${CARD_MIN_HEIGHT}px`,
        cursor: 'pointer',
        userSelect: 'none',
        opacity: isDragging ? 0.4 : undefined,
        ...(selected && {
          borderColor: 'primary.main',
          bgcolor: 'action.selected',
        }),
        // Tag-drop-active outline: dashed inset border distinguishes a
        // drag-over from the solid selected border. Matches the column
        // drop indicator in KanbanView / MatrixView so the gesture looks
        // identical at both the card and column levels. A 1px size shift
        // (border thickening from 1px → 2px) is visually negligible in a
        // 84px-tall card; we don't compensate with `margin/padding` so the
        // theme spacing units stay simple.
        ...(dropActive && {
          borderStyle: 'dashed',
          borderWidth: 2,
          borderColor: 'primary.main',
        }),
      }}
    >
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          gap: 1,
          minWidth: 0,
        }}
      >
        <Box sx={{ flexShrink: 0, display: 'flex' }}>
          <ThumbIcon entry={entry} thumbCache={thumbCache} size={CARD_THUMB} />
        </Box>
        <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0 }}>
          {stripTagsFromName(entry.name)}
        </Typography>
      </Box>
      {tags.length > 0 ? (
        <EntryTagChips
          entry={entry}
          tags={tags}
          activeTag={activeTag}
          tagColors={tagColors}
          groups={groups}
          max={MAX_TAGS_PER_CARD}
          t={t}
          onClickTag={onClickTag}
          onTagContextMenu={onTagContextMenu}
          containerSx={TAG_CHIPS_SX}
        />
      ) : null}
    </Card>
  );
}

/**
 * P0-4 (perf audit): memo'd so the Kanban / Matrix / Gantt card stacks don't
 * re-run `useDrag` + `useDrop` (+ the nested `ThumbIcon` IntersectionObserver
 * / redux subscription and `EntryTagChips`) on every unrelated parent
 * re-render. Props are all reference-stable from the call sites:
 *   - `entry`    — a DirEntry ref reused from `data.entries` (per-card stable)
 *   - `data`     — FileList's `cellData` useMemo (re-binds only when a real
 *                  input changes; selection flips `isSelected`'s identity,
 *                  which IS a cellData dep, so a selection change still
 *                  re-renders every card with the fresh `selectedPaths`)
 *   - `renderContextMenu` — a `useCallback` in each view (see P0-4 notes)
 * So the shallow compare bails out unless one genuinely changes. `ThumbIcon`
 * keeps updating on its own when a thumbnail loads (its own useState), so
 * memoizing the card does not freeze thumbnail display — same model as the
 * react-window-memoized list `Row`.
 */
export default memo(EntryCardBase);
