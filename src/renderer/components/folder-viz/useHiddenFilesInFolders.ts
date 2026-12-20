import { useCallback, useState } from 'react';
import type { FolderVizNode } from '../../domain/folderviz';

/**
 * Folders whose file children are hidden (plan §H.20 E re-scoped). The user
 * toggles via:
 *   - right-click → "折叠" / "展开" on a directory node (per-folder)
 *   - toolbar 全部展开 / 全部折叠 (global: clear / fill the set)
 * Paths are absolute so the set survives Provider refreshes in the same
 * session; it's lost on component unmount (FileList re-creates the view
 * on directory change anyway).
 */
export function useHiddenFilesInFolders(tree: FolderVizNode | null): {
  hiddenFilesInFolders: Set<string>;
  /** Per-folder toggle: adds the path (collapses its files) or removes it. */
  toggleFolderFiles: (path: string) => void;
  /** Global "show all files" — toolbar 全部展开: clears the whole set. */
  expandAllFiles: () => void;
  /** Global "hide all files in the entire tree" — toolbar 全部折叠: adds
   *  every directory of the source `tree` (not the ECharts data, which may
   *  already be filtered) to the set. */
  collapseAllFiles: () => void;
} {
  const [hiddenFilesInFolders, setHiddenFilesInFolders] = useState<Set<string>>(
    () => new Set()
  );

  // Per-folder "hide files inside this folder" toggle (plan §H.20 E
  // re-scoped). Single toggle: either adds the folder path to
  // `hiddenFilesInFolders` (collapses files) or removes it (expands files
  // back). The decoration pass in `buildEchartsData` drops the file children
  // of any path in the set.
  const toggleFolderFiles = useCallback((target: string) => {
    setHiddenFilesInFolders((prev) => {
      const next = new Set(prev);
      if (next.has(target)) next.delete(target);
      else next.add(target);
      return next;
    });
  }, []);

  // Global "show all files" — toolbar 全部展开 button. Clears the entire
  // hidden set, regardless of per-folder toggles.
  const expandAllFiles = useCallback(() => {
    setHiddenFilesInFolders(new Set());
  }, []);

  const collapseAllFiles = useCallback(() => {
    if (!tree) return;
    const paths = new Set<string>();
    const walk = (node: FolderVizNode): void => {
      if (node.isDirectory) {
        paths.add(node.path);
        if (node.children) for (const c of node.children) walk(c);
      }
    };
    walk(tree);
    setHiddenFilesInFolders(paths);
  }, [tree]);

  return { hiddenFilesInFolders, toggleFolderFiles, expandAllFiles, collapseAllFiles };
}
