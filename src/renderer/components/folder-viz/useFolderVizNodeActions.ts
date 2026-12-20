import { useCallback, useState } from 'react';
import type { DirEntry } from '../../../shared/ipc-types';
import type { FileCellData } from '-/components/file-cell';
import { ipcApi } from '-/services/ipc-api';
import type { FolderVizChartParam } from './chart-option';

/** Per-node right-click anchor (plan §H.20 A). null = no menu open.
 *  Empty-canvas right-clicks never reach this state — see
 *  `handleNodeContextMenu`. */
export interface FolderVizNodeContext {
  x: number;
  y: number;
  path: string;
  isDirectory: boolean;
  name: string;
}

export interface FolderVizNodeActionsInput {
  navigateTo: (dirPath: string) => void;
  onOpen: FileCellData['onOpen'];
  /** Source `DirEntry`s by path — the only source of truth for `modified`,
   *  `size` and `extension` (plan §H.20 H). */
  entriesByPath: Map<string, DirEntry>;
  toggleFolderFiles: (path: string) => void;
  /** Surfaces transient IPC failures (reveal / thumbnail / native open). */
  notify: (message: string) => void;
}

/**
 * Everything the chart does with a node: the click (enter directory / open
 * file), the per-node right-click anchor and the menu actions behind it.
 */
export function useFolderVizNodeActions({
  navigateTo,
  onOpen,
  entriesByPath,
  toggleFolderFiles,
  notify,
}: FolderVizNodeActionsInput) {
  const [nodeCtx, setNodeCtx] = useState<FolderVizNodeContext | null>(null);

  const handleChartClick = useCallback(
    (params: FolderVizChartParam) => {
      const path: string | undefined = params.data?.path;
      const isDirectory: boolean | undefined = params.data?.isDirectory;
      if (!path) return;
      if (isDirectory) {
        navigateTo(path);
      } else {
        // Pull the full DirEntry from the source map (plan §H.20 H):
        // ECharts `params.data` only carries (name, value, path, isDirectory)
        // — `modified` and `extension` are gone. The original DirEntry is the
        // only source of truth for those.
        const original = entriesByPath.get(path);
        const name = original?.name ?? params.name ?? '';
        const ext =
          original?.extension ??
          (name.includes('.')
            ? name.slice(name.lastIndexOf('.') + 1).toLowerCase()
            : '');
        onOpen({
          name,
          path,
          isDirectory: false,
          isFile: true,
          size: original?.size ?? params.value ?? 0,
          modified: original?.modified ?? '',
          extension: ext,
        });
      }
    },
    [navigateTo, onOpen, entriesByPath]
  );

  // Right-click on a node → open the per-node context menu (plan §H.20 A).
  // Right-click on the empty canvas → swallow the event and show no menu
  // (plan §H.2 line 1069-1070: "新建文件/夹" only belongs to list/grid).
  const handleNodeContextMenu = useCallback((params: FolderVizChartParam) => {
    const evt = params.event?.event;
    if (evt?.preventDefault) evt.preventDefault();
    if (evt?.stopPropagation) evt.stopPropagation();
    const data = params.data;
    if (!data || !data.path) return;
    setNodeCtx({
      x: evt?.clientX ?? 0,
      y: evt?.clientY ?? 0,
      path: data.path,
      isDirectory: !!data.isDirectory,
      name: data.name ?? '',
    });
  }, []);

  const closeNodeMenu = useCallback(() => setNodeCtx(null), []);

  const handleEnterDir = useCallback(() => {
    if (nodeCtx?.isDirectory) navigateTo(nodeCtx.path);
    setNodeCtx(null);
  }, [nodeCtx, navigateTo]);

  const handleReveal = useCallback(() => {
    if (!nodeCtx) return;
    const target = nodeCtx.path;
    setNodeCtx(null);
    void ipcApi.revealPath(target).catch((e) => {
      notify(e instanceof Error ? e.message : String(e));
    });
  }, [nodeCtx, notify]);

  const handleSetThumb = useCallback(() => {
    if (!nodeCtx?.isDirectory) return;
    const target = nodeCtx.path;
    setNodeCtx(null);
    void (async () => {
      const src = await ipcApi.openImageFileDialog();
      if (!src) return;
      try {
        await ipcApi.setFolderThumbnail(target, src);
      } catch (e) {
        notify(e instanceof Error ? e.message : String(e));
      }
    })();
  }, [nodeCtx, notify]);

  // Per-folder "hide files inside this folder" toggle (plan §H.20 E
  // re-scoped): flips the right-clicked folder in `hiddenFilesInFolders`.
  const handleToggleFolderFiles = useCallback(() => {
    if (!nodeCtx?.isDirectory) return;
    const target = nodeCtx.path;
    setNodeCtx(null);
    toggleFolderFiles(target);
  }, [nodeCtx, toggleFolderFiles]);

  const handleOpenFile = useCallback(() => {
    if (!nodeCtx || nodeCtx.isDirectory) return;
    const { path } = nodeCtx;
    // Look up the original DirEntry so `modified`, `size`, and `extension`
    // reach `onOpen` instead of being placeholdered (plan §H.20 H).
    const original = entriesByPath.get(path);
    const name = original?.name ?? nodeCtx.name;
    const ext =
      original?.extension ??
      (name.includes('.')
        ? name.slice(name.lastIndexOf('.') + 1).toLowerCase()
        : '');
    onOpen({
      name,
      path,
      isDirectory: false,
      isFile: true,
      size: original?.size ?? 0,
      modified: original?.modified ?? '',
      extension: ext,
    });
    setNodeCtx(null);
  }, [nodeCtx, onOpen, entriesByPath]);

  // Files only — bypass extensions and open with the OS-registered handler
  // (shell.openPath). Mirrors FileList's `openWithDefaultApp` MenuItem.
  const handleOpenWithDefaultApp = useCallback(() => {
    if (!nodeCtx || nodeCtx.isDirectory) return;
    const target = nodeCtx.path;
    setNodeCtx(null);
    void ipcApi.openNative(target).catch((e) => {
      notify(e instanceof Error ? e.message : String(e));
    });
  }, [nodeCtx, notify]);

  return {
    nodeCtx,
    closeNodeMenu,
    handleChartClick,
    handleNodeContextMenu,
    handleEnterDir,
    handleReveal,
    handleSetThumb,
    handleToggleFolderFiles,
    handleOpenFile,
    handleOpenWithDefaultApp,
  };
}
