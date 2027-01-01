import { useCallback, useMemo, useState } from 'react';
import {
  Box,
  Divider,
  IconButton,
  Stack,
  Toolbar,
  Tooltip,
  Typography,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';

import type { DirEntry } from '../../shared/ipc-types';
import { RootState } from '-/reducers';
import { COLUMN_HEADER_HEIGHT } from '-/theme';
import TagMetaDialog from '-/components/TagMetaDialog';
import { usePeriodTagDialog } from '-/components/PeriodTagDialog';
import { QuickAddRows } from './properties-tray/QuickAddRows';
import { formatSize, formatDate } from '-/services/format';
import { useDirectoryContent } from '-/hooks/DirectoryContentContextProvider';
import { useCurrentLocationContext } from '-/hooks/CurrentLocationContextProvider';
import { useShareRole } from '-/hooks/useShareRole';
import { useTagMetaContext } from '-/hooks/TagMetaContextProvider';
import { useIOActionsContext } from '-/hooks/IOActionsContextProvider';
import { fileInSharedFolder } from '-/domain/share-network';
import { useTagDisplayLabels } from '-/hooks/useTagDisplayLabels';
import { useTagActions } from './properties-tray/useTagActions';
import { useTrayResize, MIN_WIDTH } from './properties-tray/useTrayResize';
import { useTrayEditBuffers } from './properties-tray/useTrayEditBuffers';
import { commonTagsOf } from './properties-tray/visible-tags';
import { EntryHeader } from './properties-tray/EntryHeader';
import { TagSection, EditTagChips } from './properties-tray/TagSection';
import { DescriptionField } from './properties-tray/DescriptionField';
import { lazyPanel } from './file-list/lazyPanel';
import { EntryActions } from './properties-tray/EntryActions';
import { MultiSelectBody } from './properties-tray/MultiSelectBody';

const FileMessages = lazyPanel(async () => ({
  default: (await import('./properties-tray/FileMessages')).FileMessages,
}));

interface PropertiesTrayProps {
  entries: DirEntry[];
  thumbCache: Map<string, string>;
  readOnly: boolean;
  width: number;
  maxWidth?: number;
  onClose: () => void;
  onWidthChange: (width: number) => void;
  onOpen: (entry: DirEntry) => void;
  onDelete: (entry: DirEntry) => void;
  /** Failure sink for silent-on-success saves (description blur-save). */
  onError?: (msg: string) => void;
}

export default function PropertiesTray({
  entries,
  thumbCache,
  readOnly,
  width,
  maxWidth,
  onClose,
  onWidthChange,
  onOpen,
  onDelete,
  onError,
}: PropertiesTrayProps) {
  const { t } = useTranslation();
  // H.24 R1: tagsByName/descByName now live on DirectoryContentContext
  // (path-keyed, single source of truth across depth=1 and depth>1).
  const { tagsByName, descByName } = useDirectoryContent();
  const { currentLocation } = useCurrentLocationContext();
  // One file of a location that takes part in a share gets the message panel (docs/22 §8).
  const shareRole = useShareRole(entries.length === 1 ? (currentLocation?.path ?? null) : null);
  const { save, saveMany } = useTagMetaContext();
  const { renameEntry } = useIOActionsContext();
  const tagColors = useSelector(
    (s: RootState) => s.settings?.tagColors ?? {}
  );
  const tagGroups = useSelector((s: RootState) => s.taglibrary?.groups ?? []);
  // P2-7: the tray's "modified" row must agree with the list/grid views, which
  // follow the user's `listDateFormat` setting (absolute vs relative).
  const listDateFormat = useSelector(
    (s: RootState) => s.settings?.listDateFormat ?? 'absolute'
  );
  const stages = useSelector((s: RootState) => s.workflow?.stages ?? []);
  const stageValues = useMemo(() => stages.map((s) => s.value), [stages]);
  const tagShape = useSelector(
    (s: RootState) => s.settings?.tagShape ?? 'rounded'
  );

  // Which tag is having its metadata (color + description) edited via the
  // shared TagMetaDialog. Mirrors the right-click flow from TagLibrary so
  // there's one dialog surface for both entry points.
  const [editingTag, setEditingTag] = useState<string | null>(null);
  const {
    widthLimit,
    displayedWidth,
    handleResizeKeyDown,
    startResize,
    previewResize,
    finishResize,
  } = useTrayResize({ width, maxWidth, onWidthChange });

  const single = entries.length === 1 ? entries[0] : null;

  // The message panel goes with a file inside the shared folder: a share's
  // messages are about those, and the main process answers any other with an
  // error.
  const messageable =
    single !== null &&
    currentLocation != null &&
    shareRole != null &&
    fileInSharedFolder(shareRole, currentLocation.path, single.path);
  const {
    desc,
    setDesc,
    renaming,
    setRenaming,
    newName,
    setNewName,
    handleRenameStart,
    handleRenameCommit,
    handleSaveDescription,
    handleDescFocus,
    handleDescBlur,
  } = useTrayEditBuffers({
    single,
    readOnly,
    descByName,
    save,
    renameEntry,
    onError,
  });

  // Tags shown in the chip row:
  //  - single selection: every tag of that file
  //  - multi-select: only tags shared by every selected file (the bulk edit
  //    surface; per-file-only tags aren't a meaningful common denominator)
  const commonTags = useMemo(
    () => commonTagsOf(entries, tagsByName),
    [entries, tagsByName]
  );
  const visibleTags = single
    ? tagsByName.get(single.path) ?? []
    : commonTags;

  // docs/03: freshness-aware chip labels (date-family tags flip on the
  // per-minute tick; subscribed only when a date-shaped tag is present).
  const visibleTagLabels = useTagDisplayLabels(visibleTags);

  const tagActions = useTagActions({
    entries,
    readOnly,
    tagsByName,
    descByName,
    save,
    saveMany,
    onError,
  });

  // Period tag picker: lives in a global provider (mounted in MainLayout);
  // we just open it and route the confirmed `YYYYMMDD-YYYYMMDD` token back
  // through `tagActions.setPeriod` so exclusion + multi-target saves are uniform
  // with the other quick-add rows.
  const { openDialog: openPeriodDialog } = usePeriodTagDialog();

  const handleAddTag = useCallback(
    (tag: string) => {
      void tagActions.addTag(tag);
    },
    [tagActions]
  );

  const handleRemoveTag = useCallback(
    (tag: string) => {
      void tagActions.removeTag(tag);
    },
    [tagActions]
  );

  if (entries.length === 0) return null;

  return (
    <Box
      data-coach-target="properties-tray"
      sx={{
        width: displayedWidth,
        maxWidth: '100%',
        minWidth: 0,
        flexShrink: 0,
        borderLeft: 1,
        borderColor: 'divider',
        bgcolor: 'background.paper',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        overflow: 'hidden',
        position: 'relative',
      }}
    >
      {/* Resize handle */}
      <Box
        data-testid="properties-tray-resize-handle"
        role="separator"
        tabIndex={0}
        aria-label={t('columnResizeHandle', { column: t('fileProperties') })}
        aria-orientation="vertical"
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={widthLimit}
        aria-valuenow={Math.round(displayedWidth)}
        onKeyDown={handleResizeKeyDown}
        onPointerDown={startResize}
        onPointerMove={previewResize}
        onPointerUp={(e) => finishResize(e, true)}
        onPointerCancel={(e) => finishResize(e, false)}
        onLostPointerCapture={(e) => finishResize(e, false, false)}
        sx={{
          position: 'absolute',
          left: 0,
          top: 0,
          bottom: 0,
          width: 4,
          cursor: 'col-resize',
          touchAction: 'none',
          zIndex: 1,
          '&:hover': { bgcolor: 'primary.main', opacity: 0.3 },
        }}
      />

      <Toolbar
        variant="dense"
        sx={{
          minHeight: COLUMN_HEADER_HEIGHT,
          borderBottom: 1,
          borderColor: 'divider',
          gap: 1,
          pl: 2,
        }}
      >
        <Typography variant="subtitle2" noWrap sx={{ flex: 1 }}>
          {t('fileProperties')}
        </Typography>
        <Tooltip title={t('close')}>
          <IconButton size="small" onClick={onClose} aria-label={t('close')}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Toolbar>

      <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto', p: 2 }}>
        {single ? (
          <Stack spacing={2}>
            <EntryHeader
              single={single}
              thumbCache={thumbCache}
              renaming={renaming}
              newName={newName}
              readOnly={readOnly}
              t={t}
              setRenaming={setRenaming}
              setNewName={setNewName}
              handleRenameStart={handleRenameStart}
              handleRenameCommit={handleRenameCommit}
            />

            <Stack spacing={0.5}>
              <MetaRow label={t('size')} value={single.metadataPending ? '…' : single.isFile ? formatSize(single.size) : '-'} />
              <MetaRow
                label={t('modified')}
                value={single.metadataPending ? '…' : formatDate(single.modified, { mode: listDateFormat, t })}
              />
              <MetaRow label={t('path')} value={single.path} />
            </Stack>

            <Divider />

            <TagSection
              tags={visibleTags}
              tagColors={tagColors}
              groups={tagGroups}
              t={t}
              onAdd={handleAddTag}
              onRemove={handleRemoveTag}
              readOnly={readOnly}
            />

            <QuickAddRows
              readOnly={readOnly}
              stages={stages}
              stageValues={stageValues}
              tagColors={tagColors}
              tagActions={tagActions}
              openPeriodDialog={openPeriodDialog}
            />

            {/* Per-tag metadata: each chip opens the shared TagMetaDialog
                (color + description in one surface, same as TagLibrary's
                right-click flow). The chip's color reflects the current
                per-tag color so the user can see at a glance which tags
                need editing. */}
            <EditTagChips
              visibleTags={visibleTags}
              visibleTagLabels={visibleTagLabels}
              tagColors={tagColors}
              tagShape={tagShape}
              onEditTag={setEditingTag}
              t={t}
            />

            <DescriptionField
              desc={desc}
              setDesc={setDesc}
              handleDescFocus={handleDescFocus}
              handleDescBlur={handleDescBlur}
              handleSaveDescription={handleSaveDescription}
              readOnly={readOnly}
              t={t}
            />

            {messageable ? (
              <FileMessages location={currentLocation} file={single.path} t={t} />
            ) : null}

            <EntryActions
              single={single}
              readOnly={readOnly}
              onOpen={onOpen}
              onDelete={onDelete}
              t={t}
            />
          </Stack>
        ) : (
          <MultiSelectBody
            entries={entries}
            commonTags={commonTags}
            tagColors={tagColors}
            tagGroups={tagGroups}
            t={t}
            readOnly={readOnly}
            stages={stages}
            stageValues={stageValues}
            tagActions={tagActions}
            openPeriodDialog={openPeriodDialog}
            handleAddTag={handleAddTag}
            handleRemoveTag={handleRemoveTag}
          />
        )}
      </Box>

      <TagMetaDialog
        open={editingTag !== null}
        tag={editingTag ?? ''}
        onClose={() => setEditingTag(null)}
      />
    </Box>
  );
}

function MetaRow({ label, value }: { label: string; value: string }) {
  return (
    <Box sx={{ display: 'flex', gap: 1 }}>
      <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>
        {label}:
      </Typography>
      <Typography
        variant="caption"
        sx={{
          wordBreak: 'break-all',
          flex: 1,
          fontFamily: 'ui-monospace, monospace',
        }}
      >
        {value}
      </Typography>
    </Box>
  );
}
