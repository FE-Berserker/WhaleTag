import type { CellComponentProps } from 'react-window';
import { useMemo, useRef } from 'react';
import { useDrop } from 'react-dnd';
import {
  Box,
  Checkbox,
  ImageListItemBar,
  Tooltip,
} from '@mui/material';
import { alpha } from '@mui/material/styles';

import type { DirEntry } from '../../shared/ipc-types';
import type { TagGroup } from '../domain/tag-library';
import { ratingOfTag } from '../../shared/smart-tags';
import { getTagColor } from '../domain/tag-colors';
import { DND_TYPE_TAG, type TagDragItem } from '../services/dnd';
import { useTagDisplayLabels } from '../hooks/useTagDisplayLabels';
import { usePeriodTagDialog } from './PeriodTagDialog';
import ThumbIcon from './ThumbIcon';
import { useIsFocused, type FocusIndexStore } from './focus-store';
import { useCellSelected, type SelectionSubscription } from './file-list/useFileListSelection';
import { todayIsoLocal } from '../domain/calendar';

const TILE_TAG_MAX = 2;

export interface GalleryCellData {
  /** The current visible (post tag-filter), sorted media entries. */
  entries: DirEntry[];
  /** Columns currently laid out (derived from container width / entrySize). */
  columnCount: number;
  /** Gallery tile edge length (px) — drives the thumbnail size. */
  entrySize: number;
  /** Thumbnail data-URL cache (`${path}|${modified}` -> url); see ThumbIcon. */
  thumbCache: Map<string, string>;
  tagsByName: Map<string, string[]>;
  tagColors: Record<string, string>;
  /** Tag groups — for three-tier color fallback (getTagColor). */
  groups: TagGroup[];
  /** Currently selected entry paths. */
  selected: Set<string>;
  subscribeSelection?: SelectionSubscription;
  /**
   * Select-gesture on a tile: plain selects one, `toggle` (Ctrl/Cmd) toggles,
   * `shift` extends the range from the anchor (handled by FileList).
   */
  onSelect?: (entry: DirEntry, mods: { shift: boolean; toggle: boolean }) => void;
  onOpen?: (entry: DirEntry) => void;
  /** Drop a tag chip onto the tile (single entry or batch when multi-selected). */
  onDropTag?: (
    entry: DirEntry,
    tag: string,
    functionality?: string,
    targets?: readonly DirEntry[]
  ) => void;
  /** Right-click → the generic entry context menu (same as list/grid). */
  onContextEntry?: (entry: DirEntry, x: number, y: number) => void;
  /** When true, tile-level write actions are disabled. */
  readOnly?: boolean;
  /** When false, hide the tag/rating overlay chips for a clean thumbnail view. */
  showTags?: boolean;
  /** Index of the tile currently focused via keyboard nav, as a stable store
   *  (see `focus-store.ts`): the tile subscribes for itself, so moving the
   *  cursor re-renders two tiles instead of every mounted one. */
  focusStore: FocusIndexStore;
  /** Move keyboard focus to `index`. */
  onFocus: (index: number) => void;
}

/**
 * One media tile inside the virtualized Gallery grid. Mirrors the contract of
 * `GridCell`: map (rowIndex, columnIndex) to a linear entry index, render empty
 * for trailing cells, and reuse the same selection / tagging gestures as the
 * rest of the perspectives.
 */
export default function GalleryCell({
  rowIndex,
  columnIndex,
  style,
  entries,
  columnCount,
  entrySize,
  thumbCache,
  tagsByName,
  tagColors,
  groups,
  selected,
  subscribeSelection,
  onSelect,
  onOpen,
  onDropTag,
  onContextEntry,
  readOnly,
  showTags = true,
  focusStore,
  onFocus,
}: CellComponentProps<GalleryCellData>) {
  const index = rowIndex * columnCount + columnIndex;
  const entry = entries[index];

  // Tag-only drop target. Dependency discipline mirrors GridCell / Row:
  // Period-tag drop: opened via context (Phase 5 / §8). Mirrors the same
  // pattern as Row.tsx / GridCell.tsx — the dialog collects a start + end
  // date, on confirm we apply the resulting `YYYYMMDD-YYYYMMDD` token via
  // the regular `onDropTag` path. Without this branch, dropping `period:`
  // would write the literal string `'period:'` to sidecar (broken).
  //
  // Multi-select: when the drop target is selected and the selection
  // contains more than one tile, we open ONE dialog and apply the same
  // `YYYYMMDD-YYYYMMDD` to every selected entry (matches the existing
  // batch rule for ordinary smart-tag drops below).
  const { openDialog: openPeriodDialog } = usePeriodTagDialog();
  const dropPeriodFor = useRef<DirEntry[] | null>(null);

  // `targetPath` is a primitive, handlers are stable callbacks from the parent.
  // The empty-cell branch below returns early, so every hook above must be
  // tolerant of an undefined entry — hence the optional path here.
  const targetPath = entry?.path ?? '';
  const [{ isOver, canDrop }, dropRef] = useDrop<
    TagDragItem,
    unknown,
    { isOver: boolean; canDrop: boolean }
  >(
    () => ({
      accept: [DND_TYPE_TAG],
      canDrop: () => !readOnly,
      drop: (item) => {
        if (!entry || !onDropTag) return;
        // Period branch — open the date dialog first, then apply.
        if (item.tag === 'period:') {
          const targets =
            selected.has(entry.path) && selected.size > 1
              ? entries.filter((e) => selected.has(e.path))
              : [entry];
          dropPeriodFor.current = targets;
          openPeriodDialog({
            defaultStart: todayIsoLocal(),
            defaultEnd: todayIsoLocal(),
            onConfirm: (period) => {
              const t = dropPeriodFor.current;
              dropPeriodFor.current = null;
              if (t) onDropTag(entry, period, undefined, t);
            },
          });
          return;
        }
        // Batch rule: dropping on a selected tile tags every selected media entry.
        if (selected.has(entry.path) && selected.size > 1) {
          const targets = entries.filter((e) => selected.has(e.path));
          onDropTag(entry, item.tag, item.functionality, targets);
        } else {
          onDropTag(entry, item.tag, item.functionality);
        }
      },
      collect: (monitor) => ({
        isOver: monitor.isOver(),
        canDrop: monitor.canDrop(),
      }),
    }),
    [targetPath, onDropTag, readOnly, entries, selected, entry, openPeriodDialog]
  );

  // Before the early return below, like every hook in this component.
  const isFocused = useIsFocused(focusStore, index);
  // FileList mutates its Set in place. A click on an already focused tile
  // changes neither the cell props nor the focus snapshot.
  const isSelected = useCellSelected(entry, (item) => selected.has(item.path), subscribeSelection);

  if (!entry) return <div style={style} />;

  const dropActive = isOver && canDrop;

  const tags = tagsByName.get(entry.path) ?? [];
  const hasRating = tags.some((tag) => ratingOfTag(tag) !== null);
  const showTagOverlay = showTags && (tags.length > 0 || hasRating);

  return (
    <div style={style}>
      <Box
        ref={(node: HTMLDivElement | null) => {
          dropRef(node);
        }}
        data-testid="gallery-tile"
        data-focused={isFocused ? 'true' : 'false'}
        data-selected={isSelected ? 'true' : 'false'}
        tabIndex={-1}
        onClick={(e) => {
          onFocus(index);
          onSelect?.(entry, {
            shift: e.shiftKey,
            toggle: e.ctrlKey || e.metaKey,
          });
        }}
        onDoubleClick={() => onOpen?.(entry)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onContextEntry?.(entry, e.clientX, e.clientY);
        }}
        sx={{
          position: 'relative',
          width: '100%',
          height: '100%',
          cursor: 'pointer',
          borderRadius: 1,
          overflow: 'hidden',
          bgcolor: dropActive
            ? 'action.selected'
            : isSelected
              ? 'action.selected'
              : 'action.hover',
          outline: dropActive || isSelected || isFocused ? 3 : 0,
          outlineColor: (t) =>
            dropActive || isSelected
              ? t.palette.primary.main
              : alpha(t.palette.primary.main, 0.6),
          outlineStyle: dropActive ? 'dashed' : isSelected ? 'solid' : 'dashed',
          outlineOffset: isSelected ? 0 : -2,
          '&:hover': { opacity: isSelected ? 1 : 0.9 },
        }}
      >
        <Box
          sx={{
            width: '100%',
            height: entrySize,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            position: 'relative',
          }}
        >
          <ThumbIcon
            entry={entry}
            thumbCache={thumbCache}
            size={entrySize}
            rounded={0}
          />
          <Checkbox
            className="gallery-cell-checkbox"
            size="small"
            checked={isSelected}
            onClick={(e) => {
              e.stopPropagation();
              onFocus(index);
              onSelect?.(entry, {
                shift: e.shiftKey,
                toggle: !e.shiftKey,
              });
            }}
            sx={{
              position: 'absolute',
              top: 4,
              right: 4,
              p: 0.25,
              bgcolor: 'background.paper',
              borderRadius: 1,
              boxShadow: 1,
              opacity: isSelected ? 1 : 0,
              transition: 'opacity 120ms',
              '&:hover': { opacity: 1 },
              '[data-testid="gallery-tile"]:hover &': { opacity: 1 },
            }}
          />
          {showTagOverlay && (
            <TileTagOverlay
              data-testid="tile-tag-overlay"
              tags={tags}
              tagColors={tagColors}
              groups={groups}
            />
          )}
        </Box>
        <ImageListItemBar
          title={entry.name}
          sx={{
            position: 'absolute',
            bottom: 0,
            left: 0,
            right: 0,
            background:
              'linear-gradient(to top, rgba(0,0,0,0.7) 0%, rgba(0,0,0,0.3) 70%, transparent 100%)',
          }}
        />
      </Box>
    </div>
  );
}

/**
 * Compact badge layered on top of the tile thumbnail.
 */
function TileTagOverlay({
  'data-testid': dataTestid,
  tags,
  tagColors,
  groups,
}: {
  'data-testid'?: string;
  tags: string[];
  tagColors: Record<string, string>;
  groups: TagGroup[];
}) {
  // docs/03: freshness-aware labels (date-family tags flip on the per-minute
  // tick; subscribed only when a date-shaped tag is present).
  const labels = useTagDisplayLabels(tags);
  const labelByTag = useMemo(
    () => new Map(tags.map((tag, i) => [tag, labels[i]])),
    [tags, labels]
  );

  const rating = tags.reduce<number | null>(
    (acc, tag) => acc ?? ratingOfTag(tag),
    null
  );
  const nonRatingTags = tags.filter((tag) => ratingOfTag(tag) === null);
  const shown = nonRatingTags.slice(0, TILE_TAG_MAX);
  const overflow = nonRatingTags.length - shown.length;
  const hasContent = rating !== null || shown.length > 0 || overflow > 0;
  if (!hasContent) return null;

  const tooltipText = labels.join(' · ');

  return (
    <Tooltip title={tooltipText} placement="top" arrow enterDelay={300}>
      <Box
        data-testid={dataTestid}
        sx={{
          position: 'absolute',
          top: 4,
          left: 4,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: 0.25,
          padding: '2px 4px',
          borderRadius: 0.5,
          backgroundColor: 'rgba(0, 0, 0, 0.45)',
          maxWidth: '90%',
          pointerEvents: 'none',
        }}
      >
        {rating !== null && (
          <Box
            component="span"
            sx={{
              color: '#ffcc24',
              fontSize: 14,
              lineHeight: 1,
              letterSpacing: '-0.05em',
            }}
          >
            {'★'.repeat(rating)}
          </Box>
        )}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.25 }}>
          {shown.map((tag) => {
            const color = getTagColor(tag, tagColors, groups);
            return (
              <Box
                key={tag}
                component="span"
                sx={{
                  fontSize: 10,
                  lineHeight: 1.2,
                  padding: '1px 4px',
                  borderRadius: 0.5,
                  backgroundColor: color ?? 'rgba(255,255,255,0.18)',
                  color: 'common.white',
                  whiteSpace: 'nowrap',
                  textShadow: '0 0 2px rgba(0,0,0,0.6)',
                }}
              >
                {labelByTag.get(tag) ?? tag}
              </Box>
            );
          })}
          {overflow > 0 && (
            <Box
              component="span"
              sx={{
                fontSize: 10,
                lineHeight: 1.2,
                padding: '1px 4px',
                borderRadius: 0.5,
                backgroundColor: 'rgba(255,255,255,0.18)',
                color: 'common.white',
              }}
            >
              +{overflow}
            </Box>
          )}
        </Box>
      </Box>
    </Tooltip>
  );
}
