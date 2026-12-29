import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useVirtualizer } from 'react-window';
import { Box, Button, Checkbox, FormControlLabel, Typography } from '@mui/material';
import CheckBoxIcon from '@mui/icons-material/CheckBox';
import CheckBoxOutlineBlankIcon from '@mui/icons-material/CheckBoxOutlineBlank';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';

import type { DirEntry, IndexEntry } from '../../../shared/ipc-types';
import { formatDate, formatSize } from '-/services/format';
import { joinPath, relativeParentPath } from '-/services/path-util';
import ThumbIcon from '../ThumbIcon';
import { isInputLike } from '../file-list/keyboard';
import { useFileListSelection } from '../file-list/useFileListSelection';
import { useVisibleEntries } from '../file-list/useVisibleEntries';
import { isImeComposing } from '../ime-guard';
import CollectionTagButton from './CollectionTagButton';
import type { CollectionTagChange } from './collectionTagTypes';

interface Props {
  rootPath: string;
  entries: IndexEntry[];
  viewMode: 'list' | 'gallery';
  onLocate: (entry: DirEntry) => void;
  writing?: boolean;
  editDisabled?: boolean;
  onEdit?: (selected: DirEntry[], change: CollectionTagChange) => void;
}

const noTags = new Map<string, string[]>();
const noTray = () => undefined;

/** Keep the index's exact order. Only the view projects away non-media. */
function toEntry(root: string, hit: IndexEntry): DirEntry {
  const date = new Date(hit.mtime);
  return {
    path: joinPath(root, hit.path),
    name: hit.name,
    isDirectory: hit.isDir,
    isFile: !hit.isDir,
    extension: hit.ext,
    size: hit.size,
    modified: Number.isFinite(date.getTime()) ? date.toISOString() : '',
  };
}

/**
 * Collection browser. The scroller owns DOM focus (including across
 * recycled options), while the directory selection hook owns the path anchor.
 * No directory commands, drag targets or folder settings are attached here.
 */
export default function CollectionResults({
  rootPath, entries, viewMode, onLocate, writing, editDisabled, onEdit,
}: Props) {
  const { t } = useTranslation();
  const uid = useId();
  const gallery = viewMode === 'gallery';
  const files = useMemo(() => entries.map((entry) => toEntry(rootPath, entry)), [entries, rootPath]);
  const { visible, entryIndex } = useVisibleEntries({
    entries: files, gallery, activeTag: null, tagsByName: noTags,
  });
  const {
    selectRow, focusIndex, focusStore, setFocusIndex, selectedEntries, selectedPathsRef,
    selectAll, toggleSelectAll, selectAllState, isSelected,
  } = useFileListSelection({
    visible, entryIndex, currentDirectoryPath: rootPath, ensureTrayVisible: noTray,
  });
  const hidden = selectedPathsRef.current.size - selectedEntries.length;
  const singleSelected = selectedEntries.length === 1 ? selectedEntries[0] : undefined;
  const [thumbs] = useState(() => new Map<string, string>());
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(720);
  useLayoutEffect(() => {
    if (!scroller) return;
    const measure = () => { if (scroller.clientWidth) setWidth(scroller.clientWidth); };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [scroller]);

  // Include toolbar focus, but never intercept text selection or another
  // modal's shortcuts. Repeated Ctrl+A must not toggle a full selection off.
  useLayoutEffect(() => {
    if (!scroller || writing) return;
    const owner = scroller.closest<HTMLElement>('[role="dialog"]') ?? scroller;
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || isInputLike(event.target) ||
          event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey) ||
          event.key.toLowerCase() !== 'a') return;
      if (owner !== scroller && event.target instanceof Element &&
          event.target.closest('[role="dialog"]') !== owner) return;
      event.stopPropagation();
      event.preventDefault();
      selectAll();
    }
    owner.addEventListener('keydown', onKey);
    return () => owner.removeEventListener('keydown', onKey);
  }, [scroller, selectAll, writing]);

  const columns = gallery ? Math.max(1, Math.floor(width / 164)) : 1;
  const thumbSize = gallery ? Math.min(184, Math.max(48, Math.floor(width / columns) - 24)) : 36;
  const rowHeight = gallery ? thumbSize + 68 : 56;
  const { items, totalSize, scrollToIndex } = useVirtualizer({
    element: scroller,
    count: Math.ceil(visible.length / columns),
    itemSize: rowHeight,
    defaultSize: 360,
    overscanCount: gallery ? 1 : 4,
  });

  // A view switch can change both the numeric index and row height. Stay on
  // the same file when possible. An appended page alone must not jump back.
  const previousLayout = useRef({ columns, rowHeight, viewMode });
  useLayoutEffect(() => {
    const previous = previousLayout.current;
    previousLayout.current = { columns, rowHeight, viewMode };
    if (previous.columns === columns && previous.rowHeight === rowHeight) return;
    const index = focusStore.get();
    if (!scroller || !visible.length || (index === null && previous.viewMode === viewMode)) return;
    scrollToIndex({ index: Math.floor((index ?? 0) / columns), align: 'auto' });
  }, [scroller, columns, rowHeight, viewMode, focusStore, scrollToIndex, visible.length]);

  function navigate(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (writing || !visible.length || event.altKey || isImeComposing(event)) return;
    const current = focusStore.get();
    const last = visible.length - 1;
    let target: number;
    switch (event.key) {
      case 'ArrowLeft': target = (current ?? 0) - 1; break;
      case 'ArrowRight': target = (current ?? -1) + 1; break;
      case 'ArrowUp': target = (current ?? 0) - columns; break;
      case 'ArrowDown': target = current === null ? 0 : current + columns; break;
      case 'Home': target = 0; break;
      case 'End': target = last; break;
      case 'Enter': {
        event.preventDefault();
        event.stopPropagation();
        // A document's cursor may have disappeared when entering the gallery.
        const entry = current === null ? singleSelected : visible[current];
        if (entry && !event.repeat) onLocate(entry);
        return;
      }
      case ' ': target = current ?? 0; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    target = Math.max(0, Math.min(target, last));
    if ((event.ctrlKey || event.metaKey) && event.key !== ' ') setFocusIndex(target);
    else selectRow(target, { shift: event.shiftKey, toggle: event.key === ' ' });
    scrollToIndex({ index: Math.floor(target / columns), align: 'auto' });
  }

  function renderOption(entry: DirEntry, index: number) {
    const selected = isSelected(entry);
    const Check = selected ? CheckBoxIcon : CheckBoxOutlineBlankIcon;
    return (
      <div
        role="option" key={entry.path} id={`${uid}-${index}`}
        aria-posinset={index + 1} aria-setsize={visible.length} aria-selected={selected}
        title={entry.path} aria-label={entry.path} data-current={index === focusIndex || undefined}
        onClick={(event) => {
          if (writing) return;
          scroller?.focus({ preventScroll: true });
          selectRow(index, {
            shift: event.shiftKey,
            toggle: event.ctrlKey || event.metaKey ||
              (event.target instanceof Element && !!event.target.closest('[data-check]')),
          });
        }}
        onDoubleClick={writing ? undefined : () => onLocate(entry)}
      >
        <Check
          data-check color={selected ? 'primary' : 'action'} fontSize="small"
          sx={gallery ? { position: 'absolute', top: 12, left: 12, bgcolor: 'background.paper', borderRadius: 0.5 } : undefined}
        />
        <ThumbIcon entry={entry} thumbCache={thumbs} size={thumbSize} />
        <Box sx={gallery ? { width: '100%', px: 1 } : { flex: 1, minWidth: 0 }}>
          <Typography variant="body2" noWrap sx={{ lineHeight: '20px' }}>{entry.name}</Typography>
          <Typography
            data-testid="collection-source" noWrap variant="caption" color="text.secondary"
            sx={{ display: 'block', direction: 'rtl', textAlign: 'left', lineHeight: '18px' }}
          >
            <bdi dir="ltr">{relativeParentPath(rootPath, entry.path)}</bdi>
          </Typography>
        </Box>
        {!gallery && width >= 340 && (
          <Typography variant="body2" noWrap align="right" color="text.secondary" sx={{ width: 80 }}>
            {entry.isFile ? formatSize(entry.size) || '0 B' : null}
          </Typography>
        )}
        {!gallery && width >= 470 && (
          <Typography variant="body2" noWrap align="right" color="text.secondary" sx={{ width: 108 }}>
            {formatDate(entry.modified)}
          </Typography>
        )}
      </div>
    );
  }

  const active = focusIndex !== null && items.some((row) => row.index === Math.floor(focusIndex / columns))
    ? `${uid}-${focusIndex}` : undefined;
  const selectLabel = t(gallery ? 'collectionSelectMedia' : 'collectionSelectLoaded');
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 }}>
      <Box sx={{
        display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 1.5,
        px: 1.5, py: 0.5, borderBottom: 1, borderColor: 'divider',
      }}>
        <FormControlLabel
          sx={{ m: 0, gap: 0.5 }}
          label={<Typography variant="body2">{selectLabel} ({visible.length})</Typography>}
          control={<Checkbox
            size="small" sx={{ p: 0.5 }} disabled={writing || !visible.length}
            checked={selectAllState === 'checked'}
            indeterminate={selectAllState === 'indeterminate'}
            slotProps={{ input: { 'aria-label': selectLabel } }}
            onChange={toggleSelectAll}
          />}
        />
        <Box data-testid="collection-selection" aria-live="polite" sx={{ color: 'text.secondary' }}>
          <Typography variant="caption">{t('nSelected', { count: selectedEntries.length })}</Typography>
          {hidden > 0 && (
            <Typography variant="caption" sx={{ ml: 1 }}>{t('nSelectedHidden', { count: hidden })}</Typography>
          )}
        </Box>
        {onEdit && (
          <CollectionTagButton
            selected={selectedEntries} entries={entries} rootPath={rootPath}
            disabled={!!editDisabled || !selectedEntries.length}
            onApply={(change) => onEdit(selectedEntries, change)}
          />
        )}
        <Button
          size="small" startIcon={<FolderOpenIcon />} data-testid="collection-locate"
          sx={{ ml: 'auto', textTransform: 'none' }}
          disabled={writing || !singleSelected}
          onClick={singleSelected ? () => onLocate(singleSelected) : undefined}
        >
          {t('collectionLocate')}
        </Button>
      </Box>
      <Box
        role="listbox" tabIndex={0} ref={setScroller} aria-multiselectable="true"
        aria-label={t(gallery ? 'viewGallery' : 'viewList')} aria-activedescendant={active}
        data-testid={gallery ? 'collection-gallery' : 'collection-list'}
        data-count={visible.length}
        onKeyDown={navigate}
        sx={{
          flex: 1, minHeight: 0, overflowY: 'auto', overflowAnchor: 'none', userSelect: 'none',
          '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 },
          '&:focus [data-current]': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 },
          '& [role="option"]': {
            display: 'flex', alignItems: 'center', minWidth: 0, position: 'relative', cursor: 'pointer',
            '&:hover': { bgcolor: 'action.hover' },
            '&[aria-selected="true"]': { bgcolor: 'action.selected' },
            ...(gallery
              ? { mx: 0.5, my: 0.5, py: 1, gap: 0.5, borderRadius: 1, flexDirection: 'column' }
              : { px: 2, gap: 1.5, borderBottom: 1, borderColor: 'divider' }),
          },
        }}
      >
        {!visible.length && gallery && (
          <Typography color="text.secondary" align="center" sx={{ p: 3 }}>{t('collectionNoMedia')}</Typography>
        )}
        <div style={{ position: 'relative', height: totalSize }}>
          {items.map((row) => {
            const start = row.index * columns;
            return (
              <div key={row.index} style={{
                position: 'absolute', top: row.offset, width: '100%', height: row.size,
                display: 'grid', gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              }}>
                {visible.slice(start, start + columns).map((entry, offset) => renderOption(entry, start + offset))}
              </div>
            );
          })}
        </div>
      </Box>
    </Box>
  );
}
