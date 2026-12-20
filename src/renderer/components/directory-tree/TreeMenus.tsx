import {
  Divider,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
} from '@mui/material';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import CreateNewFolderIcon from '@mui/icons-material/CreateNewFolder';
import NoteAddIcon from '@mui/icons-material/NoteAdd';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import FolderZipOutlinedIcon from '@mui/icons-material/FolderZipOutlined';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import EditIcon from '@mui/icons-material/Edit';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import type { TFunction } from 'i18next';

import type { DirEntry, WhaleLocation } from '../../../shared/ipc-types';
import { ipcApi } from '-/services/ipc-api';
import { normPath } from '../directory-tree-refresh';
import type { CreateRequest } from './useDirectoryTreeActions';
import type { TreeEmptyMenuState, TreeMenuState } from './useTreeContextMenus';

/**
 * The menu a right-click on a folder or file row opens. File rows and folder
 * rows share it; most items are folder-only (Open = navigate, New folder /
 * file, Package), which is what the menu state's `isDirectory` flag is for.
 * Every item closes the menu itself before handing over to the owner.
 */
export interface TreeEntryMenuProps {
  /** The right-clicked entry; `null` while the menu is closed. */
  menu: TreeMenuState | null;
  onClose: () => void;
  t: TFunction;
  currentLocation: WhaleLocation | null;
  navigateTo: (dirPath: string) => void;
  openEntryInTab: (entry: DirEntry) => Promise<void>;
  onCopyPath: (entryPath: string) => void;
  onCreate: (request: CreateRequest) => void;
  onPackage: (dirPath: string) => void;
  onRename: (entryPath: string) => void;
  onDelete: (dirPath: string) => void;
}

export function TreeEntryMenu({
  menu,
  onClose,
  t,
  currentLocation,
  navigateTo,
  openEntryInTab,
  onCopyPath,
  onCreate,
  onPackage,
  onRename,
  onDelete,
}: TreeEntryMenuProps) {
  // A const copy: the narrowing below must hold inside the item callbacks.
  const entry = menu;
  return (
<Menu
  open={entry !== null}
  onClose={onClose}
  anchorReference="anchorPosition"
  anchorPosition={
    entry ? { top: entry.y, left: entry.x } : undefined
  }
  slotProps={{ paper: { sx: { minWidth: 200 } } }}
>
  {entry ? (
    <>
      <MenuItem
        onClick={() => {
          // A folder opens as the current directory; a file opens in a
          // tab (same as its double-click). Navigating to a file path
          // used to switch the list to a non-directory, showing "empty".
          if (entry.isDirectory) {
            navigateTo(entry.path);
          } else {
            const name =
              entry.path.split(/[\\/]/).pop() ?? entry.path;
            void openEntryInTab({
              path: entry.path,
              name,
              isDirectory: false,
            } as DirEntry);
          }
          onClose();
        }}
      >
        <ListItemIcon>
          <FolderOpenIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText>{t('open')}</ListItemText>
      </MenuItem>
      <MenuItem
        onClick={() => {
          void ipcApi.revealPath(entry.path).catch(() => undefined);
          onClose();
        }}
      >
        <ListItemIcon>
          <OpenInNewIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText>{t('revealInExplorer')}</ListItemText>
      </MenuItem>
      <MenuItem
        onClick={() => onCopyPath(entry.path)}
      >
        <ListItemIcon>
          <ContentCopyIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText>{t('copyPath')}</ListItemText>
      </MenuItem>
      {entry.isDirectory ? (
        <>
          <Divider />
          <MenuItem
            disabled={!!currentLocation?.isReadOnly}
            onClick={() => {
              onCreate({ kind: 'folder', parent: entry.path });
              onClose();
            }}
          >
            <ListItemIcon>
              <CreateNewFolderIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t('newFolder')}</ListItemText>
          </MenuItem>
          <MenuItem
            disabled={!!currentLocation?.isReadOnly}
            onClick={() => {
              onCreate({ kind: 'file', parent: entry.path });
              onClose();
            }}
          >
            <ListItemIcon>
              <NoteAddIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t('newFile')}</ListItemText>
          </MenuItem>
          <Divider />
          <MenuItem
            onClick={() => {
              const dirPath = entry.path;
              onClose();
              onPackage(dirPath);
            }}
          >
            <ListItemIcon>
              <FolderZipOutlinedIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t('package')}</ListItemText>
          </MenuItem>
        </>
      ) : null}
      <Divider />
      <MenuItem
        disabled={
          !!currentLocation?.isReadOnly ||
          (!!currentLocation &&
            normPath(entry.path) === normPath(currentLocation.path))
        }
        onClick={() => {
          onRename(entry.path);
          onClose();
        }}
      >
        <ListItemIcon>
          <EditIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText>{t('rename')}</ListItemText>
      </MenuItem>
      <Divider />
      <MenuItem
        disabled={
          !!currentLocation?.isReadOnly ||
          (!!currentLocation &&
            normPath(entry.path) === normPath(currentLocation.path))
        }
        onClick={() => {
          const dirPath = entry.path;
          onClose();
          onDelete(dirPath);
        }}
      >
        <ListItemIcon>
          <DeleteOutlineIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText>{t('delete')}</ListItemText>
      </MenuItem>
    </>
  ) : null}
</Menu>
  );
}

/** The menu a right-click on the tree's empty area opens: a single "New
 *  folder" that creates inside the current directory. */
export interface TreeEmptyAreaMenuProps {
  menu: TreeEmptyMenuState | null;
  onClose: () => void;
  t: TFunction;
  currentLocation: WhaleLocation | null;
  currentDirectoryPath: string;
  onCreate: (request: CreateRequest) => void;
}

export function TreeEmptyAreaMenu({
  menu,
  onClose,
  t,
  currentLocation,
  currentDirectoryPath,
  onCreate,
}: TreeEmptyAreaMenuProps) {
  return (
<Menu
  open={menu !== null}
  onClose={onClose}
  anchorReference="anchorPosition"
  anchorPosition={
    menu
      ? { top: menu.y, left: menu.x }
      : undefined
  }
  slotProps={{ paper: { sx: { minWidth: 180 } } }}
>
  <MenuItem
    disabled={!!currentLocation?.isReadOnly}
    onClick={() => {
      onClose();
      // Create inside the current directory (the same parent the user
      // would land in by clicking the location root, but without
      // having to aim at it).
      onCreate({
        kind: 'folder',
        parent: currentDirectoryPath,
      });
    }}
  >
    <ListItemIcon>
      <CreateNewFolderIcon fontSize="small" />
    </ListItemIcon>
    <ListItemText>{t('newFolder')}</ListItemText>
  </MenuItem>
</Menu>
  );
}
