import {
  Box,
  Divider,
  ListItemIcon,
  ListItemText,
  ListSubheader,
  MenuItem,
  Typography,
} from '@mui/material';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import EditIcon from '@mui/icons-material/Edit';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import LaunchIcon from '@mui/icons-material/Launch';
import LabelOffOutlinedIcon from '@mui/icons-material/LabelOffOutlined';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import ContentPasteIcon from '@mui/icons-material/ContentPaste';
import DriveFileMoveIcon from '@mui/icons-material/DriveFileMove';
import CreateNewFolderIcon from '@mui/icons-material/CreateNewFolder';
import NoteAddIcon from '@mui/icons-material/NoteAdd';
import GestureIcon from '@mui/icons-material/Gesture';
import RefreshIcon from '@mui/icons-material/Refresh';
import FolderZipOutlinedIcon from '@mui/icons-material/FolderZipOutlined';
import ImageIcon from '@mui/icons-material/Image';
import WallpaperIcon from '@mui/icons-material/Wallpaper';
import AccountTreeIcon from '@mui/icons-material/AccountTree';
import PhotoLibraryIcon from '@mui/icons-material/PhotoLibrary';
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import TerminalIcon from '@mui/icons-material/Terminal';
import ArrowRightIcon from '@mui/icons-material/ArrowRight';
import type { TFunction } from 'i18next';

import type { DirEntry } from '../../../shared/ipc-types';
import type {
  ExtensionManifest,
  ExtensionRegistry,
} from '../../../shared/extension-types';
import type { UserCommand } from '../../../shared/shell-types';
import type { TagGroup } from '../../domain/tag-library';
import type { ContextMenuPosition } from './types';
import { isImageFile, isVideoFile } from '../../../shared/whale-meta';
import InlineTagInput from '-/components/InlineTagInput';
import { isSameOrDescendant } from '-/services/path-util';

/**
 * The item list of `EntryContextMenu` — blank-area / bulk / single-entry
 * branches, moved verbatim out of the container (P3 file split).
 *
 * Presentational on purpose: it owns no state and no hooks. Everything the
 * items read or call arrives as a prop, including the few values the
 * container derives once (`currentTags`, `applicableCommands`, the tag
 * colour / group tables, the folder-image runner and the "Commands" flyout
 * anchor helpers) plus the container's `t`. The `<Menu>` wrapper itself —
 * anchor position, no-transition slots, the Commands flyout — stays in
 * `EntryContextMenu`, so this component never renders a Modal.
 */
export interface EntryMenuItemsProps {
  /** Right-clicked position + entry (`entry === null` ⇒ blank-area branch). */
  ctx: ContextMenuPosition | null;
  /** Translator from the container's `useTranslation()`. */
  t: TFunction;

  // —— Context state ——
  isInBulkContext: (entry: DirEntry) => boolean;
  onClose: () => void;

  // —— Read-only + filesystem ——
  readOnly: boolean;
  tagsByName: Map<string, string[]>;

  // —— Notice / error sink ——
  showError: (msg: string) => void;

  // —— Blank-area handlers ——
  currentDirectoryPath: string;
  setCreateKind: (k: 'folder' | 'file') => void;
  refresh: () => Promise<void>;
  refreshTree?: () => void;
  revealCurrentDir: () => Promise<void> | void;
  newExcalidrawAvailable?: boolean;
  handleNewExcalidraw?: () => Promise<void> | void;
  newDrawioAvailable?: boolean;
  handleNewDrawio?: () => Promise<void> | void;

  // —— Bulk (multi-selection) handlers ——
  handleBulkMove: () => Promise<void> | void;
  handleBulkDelete: () => Promise<void> | void;
  openPackageDialog: () => void;
  onInvertSelection: () => void;

  // —— Single-entry handlers ——
  handleOpen: (entry: DirEntry) => void;
  openWithExtension: (
    entry: DirEntry,
    manifest: ExtensionManifest
  ) => Promise<void>;
  openNative: (path: string) => Promise<void>;
  setViewMode: (m: 'gallery') => void;
  revealEntry: (entry: DirEntry) => Promise<void> | void;
  copyPath: (entry: DirEntry) => void;
  setFolderThumbnail: (entry: DirEntry) => Promise<void> | void;
  setFolderBackground: (entry: DirEntry) => Promise<void> | void;
  clearFolderThumbnail: (entry: DirEntry) => Promise<void> | void;
  clearFolderBackground: (entry: DirEntry) => Promise<void> | void;
  removeAllTags: (entry: DirEntry) => Promise<void> | void;
  onAddTag: (entry: DirEntry, tag: string) => void;
  onRemoveTag: (entry: DirEntry, tag: string) => void;
  clipboardEntry: DirEntry | null;
  clipboardEntries?: DirEntry[];
  /** Current bulk selection; a right-click inside it copies every item. */
  selectedEntries?: DirEntry[];
  /** Includes Windows FileDrop entries; paste still revalidates on click. */
  canPaste?: boolean;
  copyToClipboard: (entry: DirEntry, selectedEntries?: DirEntry[]) => void;
  pasteFromClipboard: (destDirPath: string) => Promise<void>;
  handleMove: (entry: DirEntry) => Promise<void> | void;
  setRenameTarget: (entry: DirEntry) => void;
  handleDelete: (entry: DirEntry) => Promise<void> | void;

  // —— Extension introspection (for "Open With" submenu) ——
  registry: ExtensionRegistry | null;
  userDefaults: Record<string, string>;
  enabledOverrides: Record<string, boolean>;
  getCompatibleExtensions: (
    entry: DirEntry,
    ctx: {
      registry: ExtensionRegistry | null;
      userDefaults: Record<string, string>;
      enabledOverrides: Record<string, boolean>;
    }
  ) => ExtensionManifest[];

  // —— Derived by the container (shared with the flyout / folder actions) ——
  tagColors: Record<string, string>;
  tagGroups: TagGroup[];
  currentTags: string[];
  applicableCommands: UserCommand[];
  runFolderImageAction: (
    action: () => Promise<void> | void,
    clearThumbCache?: boolean
  ) => void;
  setCmdAnchor: (el: HTMLElement | null) => void;
  cancelCmdClose: () => void;
  scheduleCmdClose: () => void;
}

export default function EntryMenuItems(props: EntryMenuItemsProps) {
  const {
    ctx,
    t,
    isInBulkContext,
    onClose,
    readOnly,
    tagsByName,
    showError,
    currentDirectoryPath,
    setCreateKind,
    refresh,
    refreshTree,
    revealCurrentDir,
    newExcalidrawAvailable,
    handleNewExcalidraw,
    newDrawioAvailable,
    handleNewDrawio,
    handleBulkMove,
    handleBulkDelete,
    openPackageDialog,
    onInvertSelection,
    handleOpen,
    openWithExtension,
    openNative,
    setViewMode,
    revealEntry,
    copyPath,
    setFolderThumbnail,
    setFolderBackground,
    clearFolderThumbnail,
    clearFolderBackground,
    removeAllTags,
    onAddTag,
    onRemoveTag,
    clipboardEntry,
    clipboardEntries,
    canPaste,
    selectedEntries,
    copyToClipboard,
    pasteFromClipboard,
    handleMove,
    setRenameTarget,
    handleDelete,
    registry,
    userDefaults,
    enabledOverrides,
    getCompatibleExtensions,
    tagColors,
    tagGroups,
    currentTags,
    applicableCommands,
    runFolderImageAction,
    setCmdAnchor,
    cancelCmdClose,
    scheduleCmdClose,
  } = props;
  const isOwnFolderSubtree = (destination: string) =>
    (clipboardEntries ?? (clipboardEntry ? [clipboardEntry] : [])).some(
      (source) => source.isDirectory && isSameOrDescendant(source.path, destination)
    );

  return (
    <>
      {ctx?.entry === null ? (
        // Blank-area menu
        <>
          <MenuItem
            disabled={readOnly}
            onClick={() => {
              setCreateKind('folder');
              onClose();
            }}
          >
            <ListItemIcon>
              <CreateNewFolderIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t('newFolder')}</ListItemText>
          </MenuItem>
          <MenuItem
            disabled={readOnly}
            onClick={() => {
              setCreateKind('file');
              onClose();
            }}
          >
            <ListItemIcon>
              <NoteAddIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t('newFile')}</ListItemText>
          </MenuItem>
          {newExcalidrawAvailable ? (
            <MenuItem
              disabled={readOnly}
              onClick={() => {
                void handleNewExcalidraw?.();
              }}
            >
              <ListItemIcon>
                <GestureIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>{t('newExcalidraw')}</ListItemText>
            </MenuItem>
          ) : null}
          {newDrawioAvailable ? (
            <MenuItem
              disabled={readOnly}
              onClick={() => {
                void handleNewDrawio?.();
              }}
            >
              <ListItemIcon>
                <AccountTreeIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>{t('newDrawio')}</ListItemText>
            </MenuItem>
          ) : null}
          <MenuItem
            disabled={
              readOnly ||
              !(canPaste ?? clipboardEntry !== null) ||
              isOwnFolderSubtree(currentDirectoryPath)
            }
            onClick={() => {
              void pasteFromClipboard(currentDirectoryPath);
              onClose();
            }}
          >
            <ListItemIcon>
              <ContentPasteIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t('paste')}</ListItemText>
          </MenuItem>
          <Divider />
          <MenuItem
            onClick={() => {
              refreshTree?.();
              void refresh();
              onClose();
            }}
          >
            <ListItemIcon>
              <RefreshIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t('refresh')}</ListItemText>
          </MenuItem>
          <Divider />
          <MenuItem
            onClick={() => {
              try {
                void Promise.resolve(revealCurrentDir()).catch((e) =>
                  showError(e instanceof Error ? e.message : String(e))
                );
              } catch (e) {
                showError(e instanceof Error ? e.message : String(e));
              }
              onClose();
            }}
          >
            <ListItemIcon>
              <FolderOpenIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t('revealInExplorer')}</ListItemText>
          </MenuItem>
        </>
      ) : ctx?.entry ? (
        (() => {
          const entry = ctx.entry;
          // If the right-clicked row is part of a multi-selection, act on
          // the whole selection (bulk); otherwise just this entry.
          const bulk = isInBulkContext(entry);
          if (bulk) {
            return (
              <>
                <MenuItem
                  onClick={() => {
                    copyToClipboard(entry, selectedEntries);
                    onClose();
                  }}
                >
                  <ListItemIcon>
                    <ContentCopyIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText>{t('copy')}</ListItemText>
                </MenuItem>
                <MenuItem
                  disabled={readOnly}
                  onClick={() => {
                    void handleBulkMove();
                    onClose();
                  }}
                >
                  <ListItemIcon>
                    <DriveFileMoveIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText>{t('move')}</ListItemText>
                </MenuItem>
                <MenuItem
                  disabled={readOnly}
                  onClick={() => {
                    openPackageDialog();
                    onClose();
                  }}
                >
                  <ListItemIcon>
                    <FolderZipOutlinedIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText>{t('package')}</ListItemText>
                </MenuItem>
                <Divider />
                <MenuItem
                  disabled={readOnly}
                  onClick={() => {
                    void handleBulkDelete();
                    onClose();
                  }}
                >
                  <ListItemIcon>
                    <DeleteOutlineIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText>{t('delete')}</ListItemText>
                </MenuItem>
                <Divider />
                {/* H.23 P3-1: bulk "Invert selection" — flip every visible
                    row's selection. Scoped to `visible` so the user gets a
                    predictable "the rest of the directory" outcome. */}
                <MenuItem
                  onClick={() => {
                    onInvertSelection();
                    onClose();
                  }}
                >
                  <ListItemIcon>
                    <SwapHorizIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText>{t('invertSelection')}</ListItemText>
                </MenuItem>
              </>
            );
          }
          return (
            <>
              <MenuItem
                onClick={() => {
                  handleOpen(entry);
                  onClose();
                }}
              >
                <ListItemIcon>
                  <OpenInNewIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText>{t('open')}</ListItemText>
              </MenuItem>
              {entry.isFile ? (
                (() => {
                  const compatibleExts = getCompatibleExtensions(entry, {
                    registry,
                    userDefaults,
                    enabledOverrides,
                  });
                  if (compatibleExts.length === 0) return null;
                  return (
                    <>
                      {/* Section header is a non-focusable ListSubheader — a
                          dead MenuItem would trap keyboard arrow navigation. */}
                      <ListSubheader component="div" disableSticky>
                        {t('openWith')}
                      </ListSubheader>
                      {compatibleExts.map((ext) => (
                        <MenuItem
                          key={ext.id}
                          onClick={() => {
                            openWithExtension(entry, ext).catch(
                              (err: unknown) =>
                                showError(
                                  err instanceof Error
                                    ? err.message
                                    : String(err)
                                )
                            );
                            onClose();
                          }}
                          sx={{ pl: 4 }}
                        >
                          <Box
                            sx={{
                              width: 8,
                              height: 8,
                              borderRadius: '50%',
                              backgroundColor: ext.color,
                              mr: 1,
                              flexShrink: 0,
                            }}
                          />
                          <ListItemText>{ext.name}</ListItemText>
                        </MenuItem>
                      ))}
                    </>
                  );
                })()
              ) : null}
              {entry.isFile ? (
                <MenuItem
                  onClick={() => {
                    openNative(entry.path).catch((e: unknown) =>
                      showError(e instanceof Error ? e.message : String(e))
                    );
                    onClose();
                  }}
                >
                  <ListItemIcon>
                    <LaunchIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText>{t('openWithDefaultApp')}</ListItemText>
                </MenuItem>
              ) : null}
              {entry.isFile &&
              (isImageFile(entry.name) || isVideoFile(entry.name)) ? (
                <MenuItem
                  onClick={() => {
                    setViewMode('gallery');
                    onClose();
                  }}
                >
                  <ListItemIcon>
                    <PhotoLibraryIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText>{t('openInGallery')}</ListItemText>
                </MenuItem>
              ) : null}
              <MenuItem
                onClick={() => {
                  try {
                    void Promise.resolve(revealEntry(entry)).catch((e) =>
                      showError(
                        e instanceof Error ? e.message : String(e)
                      )
                    );
                  } catch (e) {
                    showError(e instanceof Error ? e.message : String(e));
                  }
                  onClose();
                }}
              >
                <ListItemIcon>
                  <FolderOpenIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText>{t('revealInExplorer')}</ListItemText>
              </MenuItem>
              {entry.isFile || entry.isDirectory ? (
                <MenuItem
                  onClick={() => {
                    copyPath(entry);
                    onClose();
                  }}
                >
                  <ListItemIcon>
                    <ContentCopyIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText>{t('copyPath')}</ListItemText>
                </MenuItem>
              ) : null}
              {/* User commands: single parent item; the commands themselves
                  live in a hover flyout (sibling <Menu> after the main one)
                  so a long command list never stretches this menu. */}
              {applicableCommands.length > 0 ? (
                <MenuItem
                  onClick={(e) => {
                    e.stopPropagation();
                    cancelCmdClose();
                    setCmdAnchor(e.currentTarget);
                  }}
                  onMouseEnter={(e) => {
                    cancelCmdClose();
                    setCmdAnchor(e.currentTarget);
                  }}
                  onMouseLeave={scheduleCmdClose}
                >
                  <ListItemIcon>
                    <TerminalIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText>{t('runCommand')}</ListItemText>
                  <ArrowRightIcon
                    fontSize="small"
                    sx={{ ml: 1, opacity: 0.6 }}
                  />
                </MenuItem>
              ) : null}
              {entry.isDirectory ? (
                <>
                  <Divider />
                  <MenuItem
                    disabled={readOnly}
                    onClick={() => {
                      runFolderImageAction(() => setFolderThumbnail(entry), true);
                    }}
                  >
                    <ListItemIcon>
                      <ImageIcon fontSize="small" />
                    </ListItemIcon>
                    <ListItemText>{t('setFolderThumbnail')}</ListItemText>
                  </MenuItem>
                  <MenuItem
                    disabled={readOnly}
                    onClick={() => {
                      runFolderImageAction(() => setFolderBackground(entry));
                    }}
                  >
                    <ListItemIcon>
                      <WallpaperIcon fontSize="small" />
                    </ListItemIcon>
                    <ListItemText>{t('setFolderBackground')}</ListItemText>
                  </MenuItem>
                  <MenuItem
                    disabled={readOnly}
                    onClick={() => {
                      runFolderImageAction(() => clearFolderThumbnail(entry), true);
                    }}
                  >
                    <ListItemIcon>
                      <ImageIcon fontSize="small" />
                    </ListItemIcon>
                    <ListItemText>{t('clearFolderThumbnail')}</ListItemText>
                  </MenuItem>
                  <MenuItem
                    disabled={readOnly}
                    onClick={() => {
                      runFolderImageAction(() => clearFolderBackground(entry));
                    }}
                  >
                    <ListItemIcon>
                      <WallpaperIcon fontSize="small" />
                    </ListItemIcon>
                    <ListItemText>{t('clearFolderBackground')}</ListItemText>
                  </MenuItem>
                </>
              ) : null}
              {/* Inline "Edit tags" editor — same affordance the Kanban
                  view's per-card menu uses (see KanbanEntryMenu.tsx
                  §"Section 4: Edit tags"). Stop click propagation so the
                  menu doesn't close while the user is typing into the
                  InlineTagInput. Read-only mode disables add/remove but
                  keeps the chips visible so the user can still see what
                  tags the entry carries. The bulk branch deliberately
                  omits this — per-file inline editing makes no sense for
                  a multi-selection (the bulk "Remove all tags" item
                  below is the symmetric counterpart). NOT shown on
                  Sidebar (locations) or DirectoryTree (tree folders) by
                  design — both are out of scope for this surface; tree
                  folders don't get sidecar writes from this path. */}
              <Box
                onClick={(e) => e.stopPropagation()}
                sx={{ px: 1.5, py: 1, minWidth: 280 }}
                data-testid="entry-edit-tags"
              >
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ pl: 0.5, mb: 0.5, display: 'block' }}
                >
                  {t('kanbanEditTags')}
                </Typography>
                <InlineTagInput
                  tags={currentTags}
                  tagColors={tagColors}
                  groups={tagGroups}
                  t={t}
                  onAdd={(tag) => onAddTag(entry, tag)}
                  onRemove={(tag) => onRemoveTag(entry, tag)}
                  readOnly={readOnly}
                />
              </Box>
              <Divider />
              <MenuItem
                disabled={
                  readOnly ||
                  (tagsByName.get(entry.path) ?? []).length === 0
                }
                onClick={() => {
                  void removeAllTags(entry);
                  onClose();
                }}
              >
                <ListItemIcon>
                  <LabelOffOutlinedIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText>{t('removeAllTags')}</ListItemText>
              </MenuItem>
              <Divider />
              <MenuItem
                onClick={() => {
                copyToClipboard(
                  entry,
                  isInBulkContext(entry) ? props.selectedEntries : undefined
                );
                  onClose();
                }}
              >
                <ListItemIcon>
                  <ContentCopyIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText>{t('copy')}</ListItemText>
              </MenuItem>
              {entry.isDirectory ? (
                <MenuItem
                  disabled={
                    readOnly ||
                    !(canPaste ?? clipboardEntry !== null) ||
                    isOwnFolderSubtree(entry.path)
                  }
                  onClick={() => {
                    void pasteFromClipboard(entry.path);
                    onClose();
                  }}
                >
                  <ListItemIcon>
                    <ContentPasteIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText>{t('paste')}</ListItemText>
                </MenuItem>
              ) : null}
              <MenuItem
                disabled={readOnly}
                onClick={() => {
                  void handleMove(entry);
                  onClose();
                }}
              >
                <ListItemIcon>
                  <DriveFileMoveIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText>{t('move')}</ListItemText>
              </MenuItem>
              <MenuItem
                disabled={readOnly}
                onClick={() => {
                  setRenameTarget(entry);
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
                disabled={readOnly}
                onClick={() => {
                  void handleDelete(entry);
                  onClose();
                }}
              >
                <ListItemIcon>
                  <DeleteOutlineIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText>{t('delete')}</ListItemText>
              </MenuItem>
              {/* The "Set as default / Set reminder / Toggle read-only"
                  shortcuts were removed from this menu (H.x P?) — they
                  belong to the *location* level, not the right-clicked
                  entry. The same three actions remain available via
                  Sidebar's per-location context menu (Sidebar.tsx), which
                  is the canonical surface for location-level configuration. */}
            </>
          );
        })()
      ) : null}
    </>
  );
}
