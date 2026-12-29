import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { TextField } from '@mui/material';
import { FileSelectionBox } from './file-list/VirtualFileViewport';
import type { RowComponentProps } from 'react-window';
import { useDrop, useDrag } from 'react-dnd';
import { usePeriodTagDialog } from './PeriodTagDialog';
import { isImeComposing } from './ime-guard';
import { useIsFocused } from './focus-store';
import { useCellSelected } from './file-list/useFileListSelection';

import type { DirEntry } from '../../shared/ipc-types';
import {
  DND_TYPE_TAG,
  type TagDragItem,
  DND_TYPE_FILE,
  type FileDragItem,
} from '-/services/dnd';
import ThumbIcon from '-/components/ThumbIcon';
import EntryTagChips from '-/components/EntryTagChips';
import { EMPTY_ARR } from '-/constants';
import { buildFileDragItem, type FileCellData } from '-/components/file-cell';
import { relativeParentPath } from '-/services/path-util';
import { stripTagsFromName } from '-/services/tags';
import { formatSize, formatDate } from '-/services/format';
import { todayIsoLocal } from '../domain/calendar';

/** Max number of tag chips rendered before the row truncates (`+N` chip is
 *  tracked under H.23 P1-6 follow-up — currently it just slices). */
const MAX_TAGS_PER_ROW = 4;

// P2-5 (perf audit): hoisted so the memo'd <EntryTagChips> gets a referentially
// stable `containerSx` prop instead of a fresh `{ flex: 1 }` every render.
const TAG_CHIPS_SX = { flex: 1 } as const;

/** Edge length of the list row's thumbnail / icon area (px). Must match the
 *  width FileListHeader reserves for the column-header checkbox + thumb slot
 *  (`ROW_THUMB_SIZE + 8` px). */
const ROW_THUMB_SIZE = 40;

/**
 * Renders one file/folder row inside the virtualized list. Receives the entire
 * `FileCellData` bag flattened as props from VirtualFileList's recycled slots.
 *
 * Drag: an entry can be dragged to a folder. If it is part of the current
 * selection, the whole selection moves; otherwise only the dragged entry.
 *
 * Drop: tags can be dropped on any row; files can only be dropped onto folder
 * rows. Self-drop is filtered out (no folder into itself or its descendants).
 *
 * H.23 P0 notes: the previous version did `entries.filter(isSelected)` here to
 * build the drag item. That's O(N) per render per visible row, so for a
 * 1000-row directory with 30 rows on screen we computed 30 000 filter() calls.
 * P0-4 moves that work into `cellData.selectedPaths`; P0-5 then keeps
 * `useDrag`/`useDrop` from re-subscribing when nothing meaningful changed.
 */
export default function Row(props: RowComponentProps<FileCellData>) {
  const {
    index,
    style,
    entries,
    recursiveRoot,
    tagsByName,
    descByName,
    activeTag,
    tagColors,
    groups,
    readOnly,
    t,
    isSelected,
    onSelectRow,
    onOpen,
    onClickTag,
    onTagContextMenu,
    onDropTag,
    onDropFiles,
    onContextEntry,
    thumbCache,
    selectedPaths,
    resolveEntry,
    focusStore,
    // H.23 P1-5 column-width plumbing.
    columnWidths,
    hiddenColumns,
    listZebra,
    listDateFormat,
    // H.23 P1-4 inline rename plumbing. Most rows don't pull startInlineRename
    // because they don't trigger their own edit (FileList owns the F2 → entry
    // mapping). Only the editing row dispatches commit/cancel.
    inlineRenameEntry,
    cancelInlineRename,
    commitInlineRename,
  } = props;
  const entry = entries[index];
  const tags = tagsByName.get(entry.path) ?? EMPTY_ARR;
  const desc = descByName.get(entry.path);
  const fullPath = recursiveRoot ? entry.path : undefined;
  const title = fullPath
    ? desc ? `${fullPath}\n${desc}` : fullPath
    : desc ?? entry.name;

  // FileList reserves the same thumbnail width in the column header. A 32 px
  // compact row needs a smaller icon to keep both margins and columns aligned.
  const rowHeightPx =
    typeof style.height === 'number'
      ? style.height
      : parseInt(String(style.height), 10) || ROW_THUMB_SIZE;
  const thumbSize = Math.min(
    ROW_THUMB_SIZE,
    Math.max(24, rowHeightPx - 8)
  );

  // H.23 P1-1: render a 2px primary outline + ring when this row is the
  // keyboard-focused row, and call `.focus()` on the row element when
  // focusIndex changes to match — gives ↑↓ keyboard nav a visible cursor.
  // The ref also includes the drag/drop refs (combined below).
  const listItemRef = useRef<HTMLDivElement | null>(null);
  // Subscribed per row: only the row that loses the outline and the one that
  // gains it render when the cursor moves (see `focus-store.ts`).
  const isFocused = useIsFocused(focusStore, index);
  const selected = useCellSelected(entry, isSelected, props.subscribeSelection);
  // React restores the previously focused DOM node after mutation cleanup.
  // Check it in the layout phase so Space cannot act on a recycled checkbox.
  const lastPath = useRef(entry.path);
  useLayoutEffect(() => {
    if (lastPath.current === entry.path) return;
    lastPath.current = entry.path;
    const row = listItemRef.current;
    if (row?.contains(document.activeElement)) {
      row.closest<HTMLElement>('[role="list"]')?.focus({ preventScroll: true });
    }
  }, [entry.path]);
  useEffect(() => {
    if (isFocused) {
      // DOM `.focus()` moves the actual keyboard cursor. Without it the
      // user would have a CSS-only "focus" they can't tell apart from any
      // other selected row.
      listItemRef.current?.focus({ preventScroll: true });
    }
  }, [isFocused, entry.path]);

  // Resolve the selection lazily when the drag begins. selectedPaths is mutated
  // in place by FileList; a render-time memo keyed by Set identity is stale.
  const [{ isDragging }, dragRef] = useDrag(
    () => ({
      type: DND_TYPE_FILE,
      item: () => buildFileDragItem(entry, selectedPaths, resolveEntry),
      collect: (monitor) => ({
        // A source slot can now represent another file while dragging.
        isDragging: monitor.isDragging() && monitor.getItem<FileDragItem>().paths.includes(entry.path),
      }),
      canDrag: () => !readOnly,
    }),
    [entry, selectedPaths, resolveEntry, readOnly]
  );

  // Period-tag drop: opened via context (Phase 5 / §8). We don't write the
  // period tag directly; instead the user picks a start + end date in a
  // dialog, and on confirm the dialog calls back to apply the resulting
  // `YYYYMMDD-YYYYMMDD` token.
  const { openDialog: openPeriodDialog } = usePeriodTagDialog();
  // `dropPeriodFor` remembers which entry / entries the dialog applies to.
  // (Multi-file batch not wired in this pass — single-entry only; the
  // multi-select path is documented in the plan as a follow-up.)
  const dropPeriodFor = useRef<DirEntry | null>(null);

  // Drop target for tags (always) and files (only onto folders).
  const [{ isOver, canDrop, isOverFile }, dropRef] = useDrop<
    TagDragItem | FileDragItem,
    unknown,
    { isOver: boolean; canDrop: boolean; isOverFile: boolean }
  >(
    () => ({
      accept: [DND_TYPE_TAG, DND_TYPE_FILE],
      drop: (item) => {
        if ('tag' in item) {
          // Phase 5: dropping the `period:` fold chip opens the date dialog
          // instead of immediately writing — period needs start + end.
          if (item.tag === 'period:') {
            dropPeriodFor.current = entry;
            openPeriodDialog({
              defaultStart: todayIsoLocal(),
              defaultEnd: todayIsoLocal(),
              onConfirm: (period) => {
                const target = dropPeriodFor.current;
                dropPeriodFor.current = null;
                if (target) onDropTag(target, period, undefined);
              },
            });
            return;
          }
          onDropTag(entry, item.tag, item.functionality);
        } else if (entry.isDirectory) {
          const sources = item.paths
            .map((p) => resolveEntry?.(p))
            .filter(Boolean) as DirEntry[];
          onDropFiles(entry, sources);
        }
      },
      canDrop: (item) => {
        if ('tag' in item) return true;
        // Files can only be dropped onto folders, and never onto themselves.
        return (
          entry.isDirectory &&
          !item.paths.includes(entry.path)
        );
      },
      collect: (monitor) => ({
        isOver: monitor.isOver(),
        canDrop: monitor.canDrop(),
        isOverFile:
          monitor.isOver() && (monitor.getItemType() as string) === DND_TYPE_FILE,
      }),
    }),
    // `entries` is intentionally absent — the drop spec resolves dragged
    // sources via `resolveEntry` (P0-4), so it doesn't close over the array.
    [entry, resolveEntry, onDropTag, onDropFiles]
  );

  // One stable callback. An inline `ref` is a new function every render, so
  // React would detach and re-attach the drag and drop connectors each time
  // even though the node never changed.
  const attachRowRefs = useCallback(
    (node: HTMLDivElement | null) => {
      // Combine drag ref + drop ref + our keyboard-focus ref on the same
      // element. `listItemRef` is what `useEffect(isFocused)` calls
      // `.focus()` on.
      listItemRef.current = node;
      dragRef(node);
      dropRef(node);
    },
    [dragRef, dropRef]
  );

  const showSize = entry.isFile && !hiddenColumns.includes('size');
  const showDate = !hiddenColumns.includes('modified');
  const size = showSize
    ? entry.metadataPending ? '…' : formatSize(entry.size)
    : '';
  const date = !showDate
    ? ''
    : entry.metadataPending ? '…' : formatDate(entry.modified, { mode: listDateFormat, t });
  // Recycled rows often have identical displayed dates and sizes. Keep
  // i18n interpolation off the scroll path when these labels don't change.
  const sizeLabel = useMemo(
    () => showSize ? t('cellSize', { size }) : undefined, [showSize, size, t]
  );
  const dateLabel = useMemo(
    () => showDate ? t('cellModified', { date }) : undefined, [showDate, date, t]
  );
  const dropActive = (isOver && canDrop) || (isOverFile && entry.isDirectory);
  return (
    <div
      {...props.ariaAttributes}
      className="file-row"
      data-zebra={listZebra && index % 2 === 0 ? 'true' : undefined}
      data-drop={dropActive ? 'true' : undefined}
      ref={attachRowRefs}
      style={{
        ...style,
        opacity: isDragging ? 0.4 : undefined,
      }}
      // tabIndex + onKeyDown live on the container (FileList). Setting
      // tabIndex here makes the row focusable as a side effect, which is
      // what powers the auto-focus above.
      tabIndex={-1}
      data-focused={isFocused ? 'true' : undefined}
      onClick={(e) => {
        // Shift / Ctrl / Cmd + click selects (range or toggle); a plain click
        // selects the row so the properties tray updates. Double-click opens.
        onSelectRow(index, {
          shift: e.shiftKey,
          toggle: e.ctrlKey || e.metaKey,
        });
      }}
      onDoubleClick={() => onOpen(entry)}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onContextEntry(entry, e.clientX, e.clientY);
      }}
      title={title}
      aria-label={fullPath}
    >
      <FileSelectionBox
        index={index}
        selected={selected}
        label={t('selectFile', { name: fullPath ?? entry.name })}
        onSelectRow={onSelectRow}
      />
      <div className="file-thumb" style={{ minWidth: thumbSize + 8 }}>
        <ThumbIcon entry={entry} thumbCache={thumbCache} size={thumbSize} />
      </div>
      <div
        className="file-name"
        style={{ flex: '0 0 auto', width: hiddenColumns.includes('name') ? 0 : columnWidths.name }}
      >
        {inlineRenameEntry?.path === entry.path ? (
          <InlineRenameInput
            key={entry.path}
            initial={entry.name}
            onCommit={(newName) => void commitInlineRename(entry, newName)}
            onCancel={cancelInlineRename}
          />
        ) : recursiveRoot ? (
          <div className="file-origin" data-compact={rowHeightPx <= 32 || undefined}>
            <span className="file-basename">{stripTagsFromName(entry.name)}</span>
            <span className="file-source" data-testid="file-row-source">
              <bdi dir="ltr">{relativeParentPath(recursiveRoot, entry.path)}</bdi>
            </span>
          </div>
        ) : (
          stripTagsFromName(entry.name)
        )}
      </div>
      {/* inline tag chips */}
      {tags.length ? (
        <EntryTagChips
          key={entry.path}
          entry={entry}
          tags={tags}
          activeTag={activeTag}
          tagColors={tagColors}
          groups={groups}
          max={MAX_TAGS_PER_ROW}
          t={t}
          onClickTag={onClickTag}
          onTagContextMenu={onTagContextMenu}
          containerSx={TAG_CHIPS_SX}
        />
      ) : (
        <div style={{ flex: 1 }} />
      )}
      {!hiddenColumns.includes('size') ? (
        <span
          className="file-detail"
          aria-label={sizeLabel}
          style={{ width: columnWidths.size }}
        >
          {size}
        </span>
      ) : null}
      {!hiddenColumns.includes('modified') ? (
        <span
          className="file-detail"
          aria-label={dateLabel}
          style={{ width: columnWidths.modified }}
        >
          {date}
        </span>
      ) : null}
    </div>
  );
}

/**
 * H.23 P1-4 inline-rename editor. Replaces the row's name slot while the
 * user is renaming. Three exit paths:
 *   - **Enter**: commits (debounced via `onCommit` -> parent `commitInlineRename`).
 *   - **Esc**:   cancels via `onCancel` -> parent clears `inlineRenameEntry`.
 *   - **Blur**:  commits the same way as Enter (clicking elsewhere / clicking
 *               another row should not silently discard the new name).
 *
 * Autofocus + select-on-mount lets the user type to overwrite immediately.
 * `stopPropagation` on click + keydown prevents the underlying
 * row and file list handlers from interpreting the same events
 * (e.g. selecting the row, opening the entry on Enter).
 */
export function InlineRenameInput({
  initial,
  onCommit,
  onCancel,
}: {
  initial: string;
  onCommit: (newName: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const el = inputRef.current;
    if (el) {
      el.focus();
      // Select the full filename so typing replaces it (Explorer-style).
      // setSelectionRange can throw if input isn't yet visible; guarded by
      // requestAnimationFrame to defer to the next paint.
      requestAnimationFrame(() => {
        try {
          el.setSelectionRange(0, el.value.length);
        } catch {
          /* ignore */
        }
      });
    }
    // `initial` is the seed; we never want to re-fire focus / select when
    // parent re-renders with a new value.
  }, []);
  return (
    <TextField
      inputRef={inputRef}
      size="small"
      variant="standard"
      value={value}
      autoFocus
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (isImeComposing(e)) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          onCommit(value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      }}
      // Blur commits: clicking another row or pressing Tab should not lose
      // edits. `onBlur` fires before unmount so the value is preserved.
      onBlur={() => onCommit(value)}
      sx={{
        width: '100%',
        '& .MuiInputBase-input': {
          fontSize: 'inherit',
          padding: '2px 4px',
        },
      }}
    />
  );
}
