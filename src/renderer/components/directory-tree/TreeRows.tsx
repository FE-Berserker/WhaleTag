import { useTranslation } from 'react-i18next';
import {
  Box,
  Button,
  CircularProgress,
  IconButton,
  ListItemButton,
  ListItemText,
  Typography,
} from '@mui/material';
import FolderIcon from '@mui/icons-material/Folder';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import InsertDriveFileOutlinedIcon from '@mui/icons-material/InsertDriveFileOutlined';

import type { DirEntry } from '../../../shared/ipc-types';
import {
  visibleTreeChildren,
  type TreeErrorNode,
} from '-/domain/directory-tree-rows';
import { startEntryDrag } from './startEntryDrag';

/** Leaf node for a file. Double-click opens it (image → full-screen lightbox,
 *  everything else → a tab); dragging starts a native OS drag into the editor
 *  iframe; right-click opens the shared context menu. */
export function TreeFileRow({
  entry,
  depth,
  title,
  onOpen,
  onContextMenu,
}: {
  entry: DirEntry;
  depth: number;
  title: string;
  onOpen: (entry: DirEntry) => void;
  /** Receives the click position; the owner closes the empty-area menu and
   *  opens the shared entry menu for `entry.path`. */
  onContextMenu: (x: number, y: number) => void;
}) {
  return (
    <ListItemButton
      data-tree-row="true"
      draggable
      onDragStart={startEntryDrag(entry)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onOpen(entry);
      }}
      // Right-click a file row opens the same `ctxMenu` the folder rows use,
      // so the new "Copy Path" item is available without a separate template.
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu(e.clientX, e.clientY);
      }}
      title={title}
      sx={{ pl: depth * 1.25 + 0.5, py: 0.25, minHeight: 28, cursor: 'grab' }}
    >
      <Box sx={{ width: 20, flexShrink: 0 }} />
      <InsertDriveFileOutlinedIcon
        fontSize="small"
        sx={{ mr: 0.75, flexShrink: 0, opacity: 0.7 }}
      />
      <ListItemText
        primary={entry.name}
        slotProps={{ primary: { noWrap: true, variant: 'body2' } }}
      />
    </ListItemButton>
  );
}

/** Inline failure row for a folder whose children could not be listed. */
export function TreeErrorRow({
  node,
  onRetry,
}: {
  node: TreeErrorNode;
  onRetry: (path: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        pl: node.depth * 1.25 + 2.5,
        pr: 1,
        minHeight: 28,
      }}
    >
      <Typography
        variant="caption"
        color="error"
        noWrap
        title={node.message}
        sx={{ flex: 1, minWidth: 0 }}
      >
        {t('folderLoadFailed')}
      </Typography>
      <Button
        size="small"
        onClick={(e) => {
          e.stopPropagation();
          onRetry(node.path);
        }}
      >
        {t('retry')}
      </Button>
    </Box>
  );
}

/** A folder row: expand chevron / spinner, folder glyph and name. The chevron
 *  rules live here so they can be tested without mounting the tree. */
export function TreeFolderRow({
  name,
  path,
  depth,
  isExpanded,
  isCurrent,
  isLoading,
  entries,
  showFiles,
  showHiddenFiles,
  title,
  onOpen,
  onToggle,
  onContextMenu,
}: {
  name: string;
  path: string;
  depth: number;
  isExpanded: boolean;
  isCurrent: boolean;
  isLoading: boolean;
  /** Cached listing of the folder; `undefined` until the first one arrives. */
  entries: DirEntry[] | undefined;
  showFiles: boolean;
  showHiddenFiles: boolean;
  title: string | undefined;
  /** Click on the row: navigate into the folder and expand it if collapsed. */
  onOpen: () => void;
  onToggle: () => void;
  /** Receives the click position; the owner closes the empty-area menu and
   *  opens the shared entry menu for `path`. */
  onContextMenu: (x: number, y: number) => void;
}) {
  const { t } = useTranslation();
  // Folders always show; files show while `showFiles` is on (the tree always
  // passes true), and dot-entries only when the user opted into them.
  // `visibleTreeChildren` is the same filter `buildTreeRows` applies, so the
  // chevron decision can never disagree with the rows actually rendered (P2-3).
  const visibleKids = entries
    ? visibleTreeChildren(entries, { showFiles, showHiddenFiles })
    : undefined;
  // Hide the expand chevron only once we know there are no visible children.
  const hasToggle = !(visibleKids && visibleKids.length === 0);

  return (
    <Box>
      <ListItemButton
        data-tree-row="true"
        selected={isCurrent}
        draggable
        onDragStart={startEntryDrag({ path, name, isDirectory: true } as DirEntry)}
        onClick={() => {
          onOpen();
          if (!isExpanded) onToggle();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onContextMenu(e.clientX, e.clientY);
        }}
        // File rows always exist now (double-click to open), so the
        // "drag into editor" hint applies whenever an editor is open.
        title={title}
        sx={{ pl: depth * 1.25 + 0.5, py: 0.25, minHeight: 32, cursor: 'grab' }}
      >
        {hasToggle ? (
          <IconButton
            size="small"
            aria-label={isExpanded ? t('collapse') : t('expand')}
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
            sx={{
              width: 20,
              height: 20,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            {isLoading ? (
              <CircularProgress size={12} />
            ) : isExpanded ? (
              <ExpandMoreIcon fontSize="small" />
            ) : (
              <ChevronRightIcon fontSize="small" />
            )}
          </IconButton>
        ) : (
          // A folder with nothing to list keeps the chevron's 20px so names
          // line up, but gets no button: an "Expand" that leads nowhere is
          // noise for keyboard and screen-reader users.
          <Box sx={{ width: 20, flexShrink: 0 }} />
        )}
        {/* Open-folder glyph marks the folder you're currently in (not every
            expanded folder), so it reverts when you navigate elsewhere. */}
        {isCurrent ? (
          <FolderOpenIcon fontSize="small" sx={{ mr: 0.75, flexShrink: 0 }} />
        ) : (
          <FolderIcon fontSize="small" sx={{ mr: 0.75, flexShrink: 0 }} />
        )}
        <ListItemText
          primary={name}
          slotProps={{
            primary: { noWrap: true, variant: 'body2' },
          }}
        />
      </ListItemButton>
    </Box>
  );
}
