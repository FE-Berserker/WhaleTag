import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';

/**
 * Decouples the directory tree's refresh from the rest of the app.
 *
 * DirectoryTree registers ONE callback (at most one tree is mounted);
 * everything that changed folder contents calls `refreshTree`, so the
 * sidebar tree updates together with the file list instead of waiting for
 * the fs.watch echo (≥ 0.8 s later, and unbounded under sustained churn):
 *
 *  - `refreshTree(path)` — re-reads that folder's children. Folders the tree
 *    has not loaded are skipped: they read fresh on first expand anyway.
 *  - `refreshTree()` — refreshes expanded branches. Hidden/collapsed ones
 *    are marked stale and re-read when shown.
 *
 * The tree resolves `path` separator/case tolerantly, so callers pass
 * whatever spelling they hold (entry paths, dialog results, navigation state).
 */
export type DirectoryTreeRefreshCallback = (dirPath?: string) => void;

interface DirectoryTreeRefreshContextValue {
  registerRefreshTree: (cb: DirectoryTreeRefreshCallback) => void;
  unregisterRefreshTree: () => void;
  refreshTree: (dirPath?: string) => void;
}

const DirectoryTreeRefreshContext =
  createContext<DirectoryTreeRefreshContextValue | null>(null);

export function DirectoryTreeRefreshContextProvider({
  children,
}: {
  children: ReactNode;
}) {
  const callbackRef = useRef<DirectoryTreeRefreshCallback | null>(null);

  const registerRefreshTree = useCallback((cb: DirectoryTreeRefreshCallback) => {
    callbackRef.current = cb;
  }, []);

  const unregisterRefreshTree = useCallback(() => {
    callbackRef.current = null;
  }, []);

  const refreshTree = useCallback((dirPath?: string) => {
    callbackRef.current?.(dirPath);
  }, []);

  const value = useMemo(
    () => ({
      registerRefreshTree,
      unregisterRefreshTree,
      refreshTree,
    }),
    [registerRefreshTree, unregisterRefreshTree, refreshTree]
  );

  return (
    <DirectoryTreeRefreshContext.Provider value={value}>
      {children}
    </DirectoryTreeRefreshContext.Provider>
  );
}

export function useDirectoryTreeRefresh(): DirectoryTreeRefreshContextValue {
  const ctx = useContext(DirectoryTreeRefreshContext);
  if (!ctx) {
    throw new Error(
      'useDirectoryTreeRefresh must be used within DirectoryTreeRefreshContextProvider'
    );
  }
  return ctx;
}
