import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import {
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
} from '@mui/material';
import TerminalIcon from '@mui/icons-material/Terminal';

import type { DirEntry } from '../../shared/ipc-types';
import type { ExtensionManifest, ExtensionRegistry } from '../../shared/extension-types';
import type { TagGroup } from '../domain/tag-library';
import type { UserCommand } from '../../shared/shell-types';
import type { RootState } from '-/reducers';
import {
  noTransitionMenuSlotProps,
  noTransitionMenuSlots,
} from './MenuNoTransition';
import EntryMenuItems from './entry-menu/EntryMenuItems';
import type { ContextMenuPosition } from './entry-menu/types';

export type { ContextMenuPosition } from './entry-menu/types';

/**
 * The full set of handlers + state the menu needs from FileList. Kept
 * flat (no nested action objects) to keep the call site readable —
 * every prop has one obvious source.
 *
 * H.23 P0-1: extracted verbatim from FileList.tsx's `<Menu>` blocks
 * (lines 1207-1617 + tag chip menu 1619-1646). The component owns no
 * state aside from `useTranslation`. All persistence/IO lives in
 * FileList through the supplied callbacks.
 */
export interface EntryContextMenuProps {
  // —— Context state ——
  ctx: ContextMenuPosition | null;
  /** Predicate: is the right-clicked entry part of a multi-selection we
   *  should act on as a bulk? FileList decides (selection state lives
   *  there). Reading it via predicate keeps the menu free of state. */
  isInBulkContext: (entry: DirEntry) => boolean;
  onClose: () => void;

  // —— Read-only + filesystem ——
  readOnly: boolean;
  tagsByName: Map<string, string[]>;
  thumbCacheClear: () => void;

  // —— Notice / error sink ——
  showError: (msg: string) => void;

  // —— Blank-area handlers ——
  currentDirectoryPath: string;
  setCreateKind: (k: 'folder' | 'file') => void;
  refresh: () => Promise<void>;
  /** Re-reads the directory tree's loaded folders; kept in step with
   *  `refresh` so the tree cannot lag behind the list (optional for tests). */
  refreshTree?: () => void;
  revealCurrentDir: () => Promise<void> | void;
  newExcalidrawAvailable?: boolean;
  handleNewExcalidraw?: () => Promise<void> | void;
  newDrawioAvailable?: boolean;
  handleNewDrawio?: () => Promise<void> | void;

  // —— Bulk (multi-selection) handlers ——
  handleBulkMove: () => Promise<void> | void;
  handleBulkDelete: () => Promise<void> | void;
  /** Opens the package dialog. We don't fire the IO here — caller owns
   *  the dialog state and `handlePackageConfirm`. */
  openPackageDialog: () => void;
  /**
   * H.23 P3-1: flip every visible entry's selection. Items currently
   * selected get deselected; items not currently selected get selected.
   * Caller is `FileList`, which passes the current `visible` array.
   */
  onInvertSelection: () => void;

  // —— Single-entry handlers ——
  handleOpen: (entry: DirEntry) => void;
  openWithExtension: (
    entry: DirEntry,
    manifest: ExtensionManifest
  ) => Promise<void>;
  openNative: (path: string) => Promise<void>;
  /** User-configured shell commands (Settings → Commands); shown in a "Commands" submenu. */
  userCommands: UserCommand[];
  /** Run `command` on `entry` — parent resolves the path + spawns the terminal. */
  onRunCommand: (entry: DirEntry, command: UserCommand) => void;
  setViewMode: (m: 'gallery') => void;
  revealEntry: (entry: DirEntry) => Promise<void> | void;
  /**
   * H.23 P1-7: copy the entry's absolute path to the OS clipboard via
   * `navigator.clipboard.writeText`. Caller wraps any permission-denied
   * fallback (older renderer without clipboard API, sandbox denied, etc.)
   * and surfaces via `showError`. The path that's copied is always an
   * OS-native absolute path (e.g. `/Users/foo/bar.md` or
   * `C:\Users\foo\bar.md`), so paste-into-Finder / paste-into-Terminal
   * works directly.
   */
  copyPath: (entry: DirEntry) => void;
  setFolderThumbnail: (entry: DirEntry) => Promise<void> | void;
  setFolderBackground: (entry: DirEntry) => Promise<void> | void;
  clearFolderThumbnail: (entry: DirEntry) => Promise<void> | void;
  clearFolderBackground: (entry: DirEntry) => Promise<void> | void;
  removeAllTags: (entry: DirEntry) => Promise<void> | void;
  /**
   * Per-entry tag add/remove for the inline "Edit tags" editor embedded in
   * the single-entry branch of this menu. Mirrors the call shape
   * `KanbanEntryMenu.onAddTag` / `onRemoveTag` use (parent owns any smart-tag
   * resolution + sidecar write). Not used in the bulk branch — bulk already
   * has its own "Remove all tags" item and per-file inline editing makes no
   * sense for a multi-selection.
   */
  onAddTag: (entry: DirEntry, tag: string) => void;
  onRemoveTag: (entry: DirEntry, tag: string) => void;
  clipboardEntry: DirEntry | null;
  clipboardEntries?: DirEntry[];
  selectedEntries?: DirEntry[];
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

  // Location-level shortcuts (set default / set task reminder / toggle
  // read-only) were removed from this menu (H.x P?); they live in the
  // Sidebar's per-location context menu instead, which is the canonical
  // surface for location-level configuration. No props needed here.
}

/**
 * The entry context menu (right-click on a row OR on the blank area below
 * all rows). Coordinates between blank-area / single-entry / bulk layouts
 * inside one `<Menu anchorPosition>`.
 *
 * H.23 P0-1: extracted from FileList.tsx. Read-only writes are uniformly
 * disabled via the single `readOnly` prop.
 *
 * P3 file split: the item list itself lives in
 * `entry-menu/EntryMenuItems.tsx`; what stays here is the container —
 * the derived state (tag colours / groups, current tags, applicable
 * commands), the "Commands" flyout anchor + hover-intent timer, and the
 * two `<Menu>` shells. `TagChipContextMenu` moved to
 * `entry-menu/TagChipContextMenu.tsx`.
 */
export default function EntryContextMenu(props: EntryContextMenuProps) {
  const { t } = useTranslation();
  const {
    ctx,
    isInBulkContext,
    onClose,
    readOnly,
    tagsByName,
    thumbCacheClear,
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
    copyToClipboard,
    pasteFromClipboard,
    handleMove,
    setRenameTarget,
    handleDelete,
    registry,
    userDefaults,
    enabledOverrides,
    getCompatibleExtensions,
    userCommands,
    onRunCommand,
  } = props;
  const runFolderImageAction = (
    action: () => Promise<void> | void,
    clearThumbCache = false
  ): void => {
    const report = (error: unknown): void =>
      showError(error instanceof Error ? error.message : String(error));
    try {
      void Promise.resolve(action())
        .then(() => {
          if (clearThumbCache) thumbCacheClear();
        })
        .catch(report);
    } catch (error) {
      report(error);
    }
    onClose();
  };
  // Tag-library state for the inline "Edit tags" editor embedded in the
  // single-entry branch. The parent already passes the directory's
  // `tagsByName` (used to render the row's chip strip), so we read color
  // and group tables straight from Redux — no need to plumb more props.
  const tagColors = useSelector(
    (s: RootState) => s.settings?.tagColors ?? {}
  );
  const tagGroups = useSelector(
    (s: RootState): TagGroup[] => s.taglibrary?.groups ?? []
  );
  // Resolve the right-clicked entry's current tag list once, so the inline
  // editor and the "Remove all tags" disabled-state check agree. The parent
  // re-renders on every sidecar write (Redux refresh), so a chip removal
  // here flows back into `currentTags` on the next render.
  const ctxEntry = ctx?.entry ?? null;
  const currentTags = ctxEntry ? tagsByName.get(ctxEntry.path) ?? [] : [];
  // Applicable user commands for the right-clicked entry, hoisted to the top
  // so the inline "Commands" parent item and its flyout <Menu> (a sibling
  // after the main menu) share one filtered list.
  const applicableCommands = ctxEntry
    ? userCommands.filter(
        (c) =>
          c.enabled &&
          ((ctxEntry.isFile && c.applyToFiles) ||
            (ctxEntry.isDirectory && c.applyToFolders))
      )
    : [];
  // Commands flyout anchor + hover-intent timer. Hovering (or clicking) the
  // "Commands" item opens the flyout at its right edge; leaving the item
  // starts a short grace timer so a diagonal mouse path into the flyout
  // doesn't close it mid-flight — entering the flyout cancels the timer,
  // leaving the flyout closes it immediately.
  const [cmdAnchor, setCmdAnchor] = useState<HTMLElement | null>(null);
  const cmdCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelCmdClose = () => {
    if (cmdCloseTimer.current) {
      clearTimeout(cmdCloseTimer.current);
      cmdCloseTimer.current = null;
    }
  };
  const scheduleCmdClose = () => {
    cancelCmdClose();
    cmdCloseTimer.current = setTimeout(() => setCmdAnchor(null), 250);
  };
  // Menu dismissed externally (backdrop / Escape) → drop the flyout anchor so
  // it can't linger into the next open.
  useEffect(() => {
    if (!ctx) {
      cancelCmdClose();
      setCmdAnchor(null);
    }
  }, [ctx]);
  // A grace timer still pending at unmount would fire setCmdAnchor on a gone
  // component — cancel it with the component.
  useEffect(() => () => cancelCmdClose(), []);

  // A closed menu renders nothing at all. `FileList` mounts this component
  // unconditionally, so without the guard every FileList render re-runs both
  // selectors, `applicableCommands` and the flyout effects for a menu nobody
  // can see. The guard sits *after* every hook on purpose: returning above
  // them would change the hook order between the closed and open renders
  // (docs/09 §26). Nothing visual is lost — the Menu uses the no-op transition
  // slot (`noTransitionMenuSlotProps` below), so there is no exit animation to
  // cut short.
  if (ctx === null) return null;

  return (
    <>
    <Menu
      open={ctx !== null}
      onClose={onClose}
      anchorReference="anchorPosition"
      anchorPosition={
        ctx ? { top: ctx.y, left: ctx.x } : undefined
      }
      // H.27 P0-1: same no-op transition / backdrop as KanbanEntryMenu
      // (see MenuNoTransition.tsx for the jsdom `reflow` crash + (0,0)
      // flash rationale). Without this slot the menu crashes under
      // jsdom and may flash at (0,0) on the first right-click in prod.
      slotProps={{
        paper: { sx: { minWidth: 200 } },
        ...noTransitionMenuSlotProps,
      }}
      slots={noTransitionMenuSlots}
    >
      <EntryMenuItems
        ctx={ctx}
        t={t}
        isInBulkContext={isInBulkContext}
        onClose={onClose}
        readOnly={readOnly}
        tagsByName={tagsByName}
        showError={showError}
        currentDirectoryPath={currentDirectoryPath}
        setCreateKind={setCreateKind}
        refresh={refresh}
        refreshTree={refreshTree}
        revealCurrentDir={revealCurrentDir}
        newExcalidrawAvailable={newExcalidrawAvailable}
        handleNewExcalidraw={handleNewExcalidraw}
        newDrawioAvailable={newDrawioAvailable}
        handleNewDrawio={handleNewDrawio}
        handleBulkMove={handleBulkMove}
        handleBulkDelete={handleBulkDelete}
        openPackageDialog={openPackageDialog}
        onInvertSelection={onInvertSelection}
        handleOpen={handleOpen}
        openWithExtension={openWithExtension}
        openNative={openNative}
        setViewMode={setViewMode}
        revealEntry={revealEntry}
        copyPath={copyPath}
        setFolderThumbnail={setFolderThumbnail}
        setFolderBackground={setFolderBackground}
        clearFolderThumbnail={clearFolderThumbnail}
        clearFolderBackground={clearFolderBackground}
        removeAllTags={removeAllTags}
        onAddTag={onAddTag}
        onRemoveTag={onRemoveTag}
        clipboardEntry={clipboardEntry}
        clipboardEntries={clipboardEntries}
        selectedEntries={props.selectedEntries}
        canPaste={canPaste}
        copyToClipboard={copyToClipboard}
        pasteFromClipboard={pasteFromClipboard}
        handleMove={handleMove}
        setRenameTarget={setRenameTarget}
        handleDelete={handleDelete}
        registry={registry}
        userDefaults={userDefaults}
        enabledOverrides={enabledOverrides}
        getCompatibleExtensions={getCompatibleExtensions}
        tagColors={tagColors}
        tagGroups={tagGroups}
        currentTags={currentTags}
        applicableCommands={applicableCommands}
        runFolderImageAction={runFolderImageAction}
        setCmdAnchor={setCmdAnchor}
        cancelCmdClose={cancelCmdClose}
        scheduleCmdClose={scheduleCmdClose}
      />
    </Menu>
    {/* Commands flyout — sibling Menu anchored to the right edge of the
        "Commands" item (same idiom as GanttEntryMenu's stage/priority
        submenus, but hover-open via the anchor's onMouseEnter). Each row
        carries the command template as a native tooltip for disambiguation. */}
    <Menu
      open={cmdAnchor !== null}
      onClose={() => setCmdAnchor(null)}
      anchorEl={cmdAnchor}
      anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
      transformOrigin={{ vertical: 'top', horizontal: 'left' }}
      slotProps={{
        // The flyout's Modal root is a fixed inset-0 layer that would cover
        // the parent menu and steal hover from the "Commands" item —
        // causing a phantom mouseLeave → timer-close → phantom mouseEnter
        // reopen loop (visible as constant flickering). pointer-events:none
        // on the root keeps hover on the parent menu; the paper re-enables
        // its own events so the flyout stays interactive. Click-away falls
        // through to the parent menu's backdrop, which closes both.
        root: { sx: { pointerEvents: 'none' } },
        paper: {
          onMouseEnter: cancelCmdClose,
          onMouseLeave: () => setCmdAnchor(null),
          sx: { minWidth: 180, pointerEvents: 'auto' },
        },
        ...noTransitionMenuSlotProps,
      }}
      slots={noTransitionMenuSlots}
    >
      {applicableCommands.map((c) => (
        <MenuItem
          key={c.id}
          title={c.template}
          onClick={() => {
            if (ctxEntry) onRunCommand(ctxEntry, c);
            onClose();
          }}
        >
          <ListItemIcon>
            <TerminalIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{c.label}</ListItemText>
        </MenuItem>
      ))}
    </Menu>
    </>
  );
}
