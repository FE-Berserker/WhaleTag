import { useEffect, useRef, useState } from 'react';

/** Right-click on a file row or a folder row. File rows and folder rows share
 *  one menu, but most items are folder-only (Open = navigate, New folder/file,
 *  Package). Without the flag right-clicking a file offered "New folder inside
 *  a file". */
export interface TreeMenuState {
  x: number;
  y: number;
  path: string;
  isDirectory: boolean;
}

/** Right-click on the empty area of the tree body (not on a folder row) —
 *  surfaces a "New Folder" action that creates inside the current directory. */
export interface TreeEmptyMenuState {
  x: number;
  y: number;
}

/** State of the two context menus plus the tree root ref, and the two
 *  document-level listeners that close the menus when the click lands outside
 *  the tree. */
export function useTreeContextMenus() {
  const [ctxMenu, setCtxMenu] = useState<TreeMenuState | null>(null);
  const [emptyCtxMenu, setEmptyCtxMenu] = useState<TreeEmptyMenuState | null>(
    null
  );
  // Root container ref — used by the document-level contextmenu listener to
  // decide whether a right-click landed inside the tree (where the row /
  // empty-area `onContextMenu` handlers take over) or outside (where we need
  // to dismiss any open menu).
  const rootRef = useRef<HTMLDivElement | null>(null);

  // MUI <Menu> with anchorReference="anchorPosition" + a non-focusable Box
  // trigger loses its built-in click-away: focus never leaves the trigger, so
  // the internal focusout-based close never fires. Add a document-level
  // mousedown so a left-click anywhere outside the menu paper always closes it.
  useEffect(() => {
    if (emptyCtxMenu === null) return;
    const handleMouseDown = (e: MouseEvent) => {
      // Right-click is handled by onContextMenu (it re-opens / re-positions the
      // menu), middle-click is rare; only respond to left-click.
      if (e.button !== 0) return;
      const target = e.target as HTMLElement;
      if (target.closest('[role="menu"]')) return;
      setEmptyCtxMenu(null);
    };
    document.addEventListener('mousedown', handleMouseDown);
    return () => document.removeEventListener('mousedown', handleMouseDown);
  }, [emptyCtxMenu]);

  // Right-click outside the directory tree (e.g. on the location list / file
  // list / app bar) used to leave both the per-folder and empty-area menus
  // stuck open, because MUI's built-in close only fires on left-click
  // (backdrop) and Escape. Mirror the mousedown handler with a contextmenu
  // listener that closes both menus when the right-click lands outside the
  // tree root and outside the menu paper itself.
  useEffect(() => {
    if (ctxMenu === null && emptyCtxMenu === null) return;
    const handleContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('[role="menu"]')) return;
      if (rootRef.current && rootRef.current.contains(target)) return;
      setCtxMenu(null);
      setEmptyCtxMenu(null);
    };
    document.addEventListener('contextmenu', handleContextMenu);
    return () => document.removeEventListener('contextmenu', handleContextMenu);
  }, [ctxMenu, emptyCtxMenu]);

  return {
    rootRef,
    ctxMenu,
    setCtxMenu,
    emptyCtxMenu,
    setEmptyCtxMenu,
  };
}
