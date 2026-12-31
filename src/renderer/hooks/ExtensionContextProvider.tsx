import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { DirEntry } from '../../shared/ipc-types';
import type {
  ExtensionManifest,
  ExtensionRegistry,
  ExtensionEncoding,
} from '../../shared/extension-types';
import { ipcApi } from '-/services/ipc-api';
import { notifyApp } from '-/services/app-notice';
import { errorMessage } from '-/services/errors';
import { registerExtensionSaveFlush } from '-/services/extension-save-flush';
import ConfirmDiscardDialog, {
  ConfirmDiscardChoice,
} from '-/components/ConfirmDiscardDialog';
import { basename, isSameOrDescendant, joinPath } from '-/services/path-util';
import { useCurrentLocationContext } from '-/hooks/CurrentLocationContextProvider';
import { selectExtension } from '-/services/extension-dispatch';
import { useDispatch, useSelector, useStore } from 'react-redux';
import { RootState } from '-/reducers';
import { markMilestone } from '-/reducers/settings';
import {
  loadExtensionRegistry,
  clearFileEditState,
} from '-/reducers/extensions';

import { isImageFile } from '../../shared/whale-meta';
import {
  MAX_TABS,
  findTabForFile,
  isTabDirty,
  makeTabId,
  pickLruEvict,
  sameFile,
  syncLocationReadOnly,
} from './extension-tabs';
import { saveForExtensionClose } from './extension-save-close';
import { readExtensionFileContent } from './extension-file-content';

export interface ActiveExtensionView {
  manifest: ExtensionManifest;
  filePath: string;
  fileContent: string;
  encoding: ExtensionEncoding;
  readOnly: boolean;
  /** File size in bytes, populated by `readExtensionFileContent` and forwarded to the
   *  extension via `FileContentMessage.size`. Optional — extensions that
   *  don't need it can ignore it. */
  fileSize?: number;
}

/** A single open tab. Carries everything `ExtensionHost` needs to render the
 *  file plus tab-specific bookkeeping (`title`, `lastAccessed` for LRU). Kept
 *  mounted (display:none) while inactive so switching back is instant and
 *  doesn't reload the file — see ExtensionViewPanel's layering. */
export interface ExtensionTab {
  /** `${filePath}::${manifestId}` — dedup key + React key. */
  id: string;
  /** Location whose permissions governed this tab when it was opened. */
  locationId: string | null;
  filePath: string;
  manifestId: string;
  manifest: ExtensionManifest;
  fileContent: string;
  encoding: ExtensionEncoding;
  readOnly: boolean;
  fileSize?: number;
  title: string;
  lastAccessed: number;
  /** True while the file read is still in flight. The tab is already
   *  active so the host (and its cold iframe boot) starts immediately; the
   *  placeholder `fileContent` must not be posted until the real bytes land. */
  contentPending?: boolean;
}

export interface ExtensionContextValue {
  registry: ExtensionRegistry | null;
  userDefaults: Record<string, string>;
  enabledOverrides: Record<string, boolean>;
  /** Derived from the active tab. Retained for consumers that haven't
   *  migrated to `tabs`/`activeTabId` yet. */
  activeView: ActiveExtensionView | null;
  error: string | null;
  tabs: ExtensionTab[];
  activeTabId: string | null;
  openFile: (entry: DirEntry, preferredManifest?: ExtensionManifest) => Promise<void>;
  openWithExtension: (entry: DirEntry, manifest: ExtensionManifest) => Promise<void>;
  /** Unified "open this entry" for any UI (directory tree, etc.) without
   *  direct access to the lightbox. Images dispatch a `whale:open-lightbox`
   *  CustomEvent (FileList → MediaLightbox); other files open in a tab, or
   *  the OS default app if no extension matches. */
  openEntryInTab: (entry: DirEntry) => Promise<void>;
  /** Reveal the directory without closing any editor or discarding its buffer. */
  showFileBrowser: () => void;
  activateTab: (tabId: string) => void;
  closeTab: (tabId: string) => Promise<'closed' | 'cancelled'>;
  /** Re-read the active tab's file and make its editor take the disk content
   *  even if the buffer is dirty (revision restore, after the user confirmed
   *  the unsaved changes are expendable). Never rejects: a failed reload is
   *  reported through `notifyApp`, since the on-disk file has already changed. */
  reloadContent: () => Promise<void>;
  /** Per-tab counter `reloadContent` bumps to force a re-post of unchanged
   *  content. `ExtensionHost` turns a new value into `fileContent.force` so a
   *  dirty editor replaces its buffer instead of ignoring the message. */
  reloadTokens: Record<string, number>;
  /** Close the active tab, prompting to save if it has unsaved edits.
   *  Resolves 'cancelled' if the user aborted (keep the tab open). Alias for
   *  `closeTab(activeTabId)`; kept for legacy callers. */
  requestCloseCurrent: () => Promise<'closed' | 'cancelled'>;
  /** Close the active tab (with dirty check). Kept for legacy callers. */
  closeView: () => void;
  /** Register a tab's save function (used by closeTab's "Save" branch).
   *  ExtensionHost sets it on mount, clears on unmount. */
  registerSaveCurrent: (
    tabId: string,
    fn: (() => Promise<boolean>) | null
  ) => void;
  /** Replace the tab's cached content after an in-editor save succeeds.
   *  A tab that gets unmounted by the iframe mount policy (or rebuilt on
   *  activation) is restored from this cache, so it must hold the saved bytes
   *  rather than the bytes the file was opened with. */
  markTabSavedContent: (tabId: string, content: string) => void;
}

const ExtensionContext = createContext<ExtensionContextValue | null>(null);

/**
 * The half of {@link ExtensionContextValue} that keeps its identity while
 * tabs come and go: registry preferences plus the callbacks that only read
 * tab state through refs. List-only consumers (FileList and its context menu)
 * take this half so opening or switching a tab does not re-render them.
 */
export type ExtensionActions = Pick<
  ExtensionContextValue,
  | 'registry'
  | 'userDefaults'
  | 'enabledOverrides'
  | 'openFile'
  | 'openWithExtension'
  | 'openEntryInTab'
  | 'showFileBrowser'
  | 'activateTab'
  | 'registerSaveCurrent'
  | 'markTabSavedContent'
>;

/** The half that follows the tab list, plus the callbacks bound to the active
 *  tab: `closeTab` restores the tab viewed before a prompt, `reloadContent`
 *  targets the active one. */
export type ExtensionTabs = Omit<ExtensionContextValue, keyof ExtensionActions>;

const ExtensionActionsContext = createContext<ExtensionActions | null>(null);
const ExtensionTabsContext = createContext<ExtensionTabs | null>(null);
const ExtensionHasActiveViewContext = createContext<boolean | null>(null);

function useContextValue<T>(context: React.Context<T | null>, hook: string): T {
  const ctx = useContext(context);
  if (!ctx) {
    throw new Error(`${hook} must be used within ExtensionContextProvider`);
  }
  return ctx;
}

export function useExtensionContext(): ExtensionContextValue {
  return useContextValue(ExtensionContext, 'useExtensionContext');
}

/** Actions and registry preferences only; stable across tab switches. */
export function useExtensionActions(): ExtensionActions {
  return useContextValue(ExtensionActionsContext, 'useExtensionActions');
}

// Search controls can also run outside the editor shell. In that case there
// is no editor to move out of the way before dispatching a navigation.
const noEditor = () => undefined;
export function useShowFileBrowser(): () => void {
  return useContext(ExtensionActionsContext)?.showFileBrowser ?? noEditor;
}

/** Tab list, active tab and the callbacks bound to it. */
export function useExtensionTabs(): ExtensionTabs {
  return useContextValue(ExtensionTabsContext, 'useExtensionTabs');
}

/** Whether any extension tab is active. Changes only when the editor becomes
 *  visible or hidden, so layout shells can toggle the panel without
 *  re-rendering on every tab switch. */
export function useExtensionHasActiveView(): boolean {
  const hasActiveView = useContext(ExtensionHasActiveViewContext);
  if (hasActiveView === null) {
    throw new Error(
      'useExtensionHasActiveView must be used within ExtensionContextProvider'
    );
  }
  return hasActiveView;
}

interface ExtensionContextProviderProps {
  children: ReactNode;
}

export function ExtensionContextProvider({
  children,
}: ExtensionContextProviderProps) {
  const dispatch = useDispatch();
  const store = useStore<RootState>();
  const { t } = useTranslation();
  const { currentLocation } = useCurrentLocationContext();
  const registry = useSelector((s: RootState) => s.extensions.registry);
  const userDefaults = useSelector((s: RootState) => s.extensions.userDefaults);
  const enabledOverrides = useSelector(
    (s: RootState) => s.extensions.enabledOverrides
  );

  const [tabs, setTabs] = useState<ExtensionTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  // Mirror `tabs` into a ref so async open/close handlers can read the latest
  // list without depending on it in their deps (which would re-create them on
  // every tab change and race in-flight reads). Same pattern DirectoryTree
  // uses for childrenByPath.
  const tabsRef = useRef(tabs);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  // Tab ids whose content read is still in flight — see openWithExtension.
  // The token is checked when the read settles so a tab closed (or evicted)
  // mid-read can't write its bytes into a later tab reusing the id.
  const pendingOpensRef = useRef(new Map<string, symbol>());
  // Latest active tab id for async handlers without re-creating callbacks.
  const activeTabIdRef = useRef(activeTabId);
  useEffect(() => {
    activeTabIdRef.current = activeTabId;
  }, [activeTabId]);

  // A permission change belongs to one location only. Tabs from other roots
  // can remain open in the background and must keep their own readOnly state.
  useEffect(() => {
    const locationId = currentLocation?.id ?? null;
    const readOnly = currentLocation?.isReadOnly ?? false;
    setTabs((prev) => syncLocationReadOnly(prev, locationId, readOnly));
  }, [currentLocation?.id, currentLocation?.isReadOnly]);

  const [error, setError] = useState<string | null>(null);
  // Bumped per tab by `reloadContent` so `ExtensionHost` can force a re-post of
  // content that looks unchanged (see `reloadTokens` in the context type).
  const [reloadTokens, setReloadTokens] = useState<Record<string, number>>({});

  // Load registry once on mount. A missing registry file is a legitimate
  // "no extensions" build (Main resolves `null`); a present-but-unreadable
  // registry rejects — surface that instead of silently pretending the user has
  // no extensions installed.
  useEffect(() => {
    let mounted = true;
    ipcApi
      .loadExtensionRegistry()
      .then((reg) => {
        if (mounted) dispatch(loadExtensionRegistry(reg));
      })
      .catch((e: unknown) => {
        if (!mounted) return;
        dispatch(loadExtensionRegistry(null));
        const message = t('extensionRegistryError');
        setError(message);
        notifyApp(message);
        console.error('[extensions] failed to load registry:', e);
      });
    return () => {
      mounted = false;
    };
  }, [dispatch, t]);

  // §unsaved-close — read dirty flags so we can prompt before closing a tab.
  const editStateMap = useSelector((s: RootState) => s.extensions.editState);
  // editStateMap mirror: read inside callbacks without re-creating them on
  // every dirty-flag toggle (which would churn the context value and force
  // every consumer to re-render).
  const editStateMapRef = useRef(editStateMap);
  useEffect(() => {
    editStateMapRef.current = editStateMap;
  }, [editStateMap]);

  // Per-tab save functions, registered by each ExtensionHost on mount. Keyed
  // by tab id (not a single ref) so multiple tabs can each save correctly — a
  // single ref would let a newly-mounted tab clobber the previous one's
  // handler and the wrong file would save on close.
  const saveHandlersRef = useRef<Map<string, () => Promise<boolean>>>(
    new Map()
  );
  const registerSaveCurrent = useCallback(
    (tabId: string, fn: (() => Promise<boolean>) | null) => {
      if (fn) saveHandlersRef.current.set(tabId, fn);
      else saveHandlersRef.current.delete(tabId);
    },
    []
  );

  // Keep the tab's cached content in step with what is on disk after an
  // in-editor save. Tab iframes are no longer all kept alive (see
  // extension-host/tab-mount-policy): an unmounted tab is rebuilt from
  // `tab.fileContent`, and without this the rebuild would resurrect the bytes
  // the file was opened with — the next save would then silently write stale
  // content over the file. No-ops when the tab is already gone (closed mid-save)
  // or the content is unchanged.
  const markTabSavedContent = useCallback((tabId: string, content: string) => {
    setTabs((prev) => {
      const index = prev.findIndex((tab) => tab.id === tabId);
      if (index === -1 || prev[index].fileContent === content) return prev;
      const next = prev.slice();
      next[index] = { ...next[index], fileContent: content };
      return next;
    });
  }, []);

  // §unsaved-close — flush every dirty tab when the WINDOW closes. Main sends
  // `app:request-flush` and destroys the window after a grace period; without
  // this the editor buffers (which live in the extension iframe, not redux)
  // were discarded silently. Saves run in parallel and are capped at 5s so the
  // ack still lands inside main's 8s fallback; a failed save keeps the dirty
  // flag set and is logged by the registry.
  const flushDirtyTabs = useCallback(async () => {
    const dirtyTabs = tabsRef.current.filter(
      (t) => isTabDirty(store.getState().extensions.editState, t.id)
    );
    await Promise.all(
      dirtyTabs.map(async (tab) => {
        const save = saveHandlersRef.current.get(tab.id);
        if (!save) return;
        let timedOut = false;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            timedOut = true;
            resolve();
          }, 5000);
          void save()
            .catch(() => false)
            .finally(() => {
              clearTimeout(timer);
              resolve();
            });
        });
        // A save that never acked is dropped when the window goes away, with no
        // other owner to report it: a registered handler only reports its own
        // failures, and `flushExtensionEditors` swallows the rest.
        if (timedOut) notifyApp(t('extensionSaveCloseFailed'));
      })
    );
  }, [store, t]);

  useEffect(() => {
    registerExtensionSaveFlush(flushDirtyTabs);
    return () => registerExtensionSaveFlush(null);
  }, [flushDirtyTabs]);

  // Reentry guard: while the discard dialog is open, a second close/switch
  // attempt (e.g. user double-clicks another file) is treated as 'cancelled'
  // so it can't open a second dialog or race the in-flight save.
  const closeInProgressRef = useRef(false);

  // Drive ConfirmDiscardDialog from a Promise: confirmDiscard resolves with
  // the user's choice once onChoose fires (ESC / backdrop → 'cancel' via the
  // Dialog's onClose, so the Promise never hangs).
  const [confirmState, setConfirmState] = useState<{
    fileName: string;
    resolve: (c: ConfirmDiscardChoice) => void;
  } | null>(null);
  const confirmDiscard = useCallback((fileName: string) => {
    return new Promise<ConfirmDiscardChoice>((resolve) => {
      setConfirmState({ fileName, resolve });
    });
  }, []);
  const resolveConfirm = useCallback(
    (choice: ConfirmDiscardChoice) => {
      confirmState?.resolve(choice);
      setConfirmState(null);
    },
    [confirmState]
  );

  // The active tab + a backwards-compatible `activeView` projection for
  // consumers that still read the single-view shape.
  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? null,
    [tabs, activeTabId]
  );
  const activeView = useMemo<ActiveExtensionView | null>(() => {
    if (!activeTab) return null;
    return {
      manifest: activeTab.manifest,
      filePath: activeTab.filePath,
      fileContent: activeTab.fileContent,
      encoding: activeTab.encoding,
      readOnly: activeTab.readOnly,
      fileSize: activeTab.fileSize,
    };
  }, [activeTab]);

  const showFileBrowser = useCallback(() => {
    // A pending read can settle before effects run. Its failure handler must
    // not resurrect the last editor after a result has already been picked.
    activeTabIdRef.current = null;
    setActiveTabId(null);
  }, []);

  const activateTab = useCallback((tabId: string) => {
    activeTabIdRef.current = tabId;
    setActiveTabId(tabId);
    setTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, lastAccessed: Date.now() } : t))
    );
  }, []);

  // Close a tab, prompting to save if it has unsaved edits. Resolves
  // 'cancelled' if the user aborted (tab stays open). On close: drop the tab,
  // clear its edit state, and move focus to the nearest surviving tab.
  const closeTab = useCallback(
    async (tabId: string): Promise<'closed' | 'cancelled'> => {
      if (closeInProgressRef.current) return 'cancelled';
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab) return 'closed';
      const previousActiveTabId = activeTabId;
      const dirty = isTabDirty(
        store.getState().extensions.editState,
        tab.id
      );
      if (dirty) {
        closeInProgressRef.current = true;
        // A user may reveal a search result while the save is in flight.
        // Restore the temporary focus only if they haven't moved elsewhere.
        const restoreFocus = () => {
          setActiveTabId((id) => (id === tabId ? previousActiveTabId : id));
        };
        try {
          // Focus the tab being closed so the user sees which document
          // they're being asked to save.
          setActiveTabId(tabId);
          const choice = await confirmDiscard(basename(tab.filePath));
          if (choice === 'cancel') {
            restoreFocus();
            return 'cancelled';
          }
          if (choice === 'save') {
            const save = saveHandlersRef.current.get(tabId);
            const ok = await saveForExtensionClose(
              save,
              () => {
                // Only a missing handler lacks a host that can report why the
                // save could not run. A registered handler owns its own notice.
                notifyApp(t('extensionSaveCloseFailed'));
              },
              {
                // Read the store, not the effect-mirrored ref: a successful
                // host dispatch may not have rendered through useSelector yet.
                isDirty: () =>
                  isTabDirty(store.getState().extensions.editState, tab.id),
                notifyStillDirty: () => {
                  // The host returned success, so this post-save race is owned
                  // by the provider and needs exactly one close-specific notice.
                  notifyApp(t('extensionSaveCloseFailed'));
                },
              }
            );
            if (!ok) {
              // Restoring focus is independent from notification ownership:
              // registered failures already notified in ExtensionHost.
              restoreFocus();
              return 'cancelled';
            }
          }
          // 'discard' or successful save — fall through to close.
        } finally {
          closeInProgressRef.current = false;
        }
      }
      const idx = tabsRef.current.findIndex((t) => t.id === tabId);
      const remaining = tabsRef.current.filter((t) => t.id !== tabId);
      // Keep the ref authoritative for callers that act right after this
      // resolves. Rename closes the old-path tab and immediately opens the new
      // path; a stale ref would make openWithExtension think the old tab still
      // exists and just re-activate it (leaving the renamed file unopened).
      tabsRef.current = remaining;
      // A read still in flight for this tab must not resurrect it later.
      pendingOpensRef.current.delete(tabId);
      setTabs(remaining);
      // display:none keeps inactive tabs mounted, so ExtensionHost's unmount
      // cleanup only fires now (when the tab leaves the list). Clear edit
      // state explicitly too — the unmount handler does the same and the
      // reducer delete is idempotent.
      dispatch(clearFileEditState(tabId));
      // Drop the tab's force-reload counter too: tab ids are never reused, so
      // keeping it would just grow the map.
      setReloadTokens((prev) => {
        if (!(tabId in prev)) return prev;
        const next = { ...prev };
        delete next[tabId];
        return next;
      });
      setActiveTabId((prev) => {
        if (prev !== tabId) return prev; // closed a background tab — keep focus
        if (remaining.length === 0 || previousActiveTabId === null) return null;
        // A dirty background tab was focused only for its confirmation. After
        // a successful Save/Discard, return to the document the user had been
        // viewing instead of unexpectedly selecting the closed tab's neighbor.
        if (
          previousActiveTabId !== tabId &&
          remaining.some((t) => t.id === previousActiveTabId)
        ) {
          return previousActiveTabId;
        }
        // Favor the tab that took the closed tab's slot (right neighbor),
        // else the left neighbor.
        const nextIdx = Math.min(idx, remaining.length - 1);
        return remaining[nextIdx].id;
      });
      return 'closed';
    },
    [activeTabId, confirmDiscard, dispatch, store, t]
  );

  const openWithExtension = useCallback(
    async (entry: DirEntry, manifest: ExtensionManifest) => {
      // Getting-started checklist (docs/10 §18): opening a file is a
      // milestone no other slice records.
      dispatch(markMilestone('open-file'));
      const tabId = makeTabId(entry.path, manifest.id);
      // Dedup: this file is already open in this extension — just focus it
      // (and bump its LRU timestamp) instead of reloading. No dirty check:
      // background tabs are kept alive, so activating one loses nothing.
      const existing = tabsRef.current.find((t) => t.id === tabId);
      if (existing) {
        activateTab(tabId);
        return;
      }
      // In-flight dedup: a double click (or key + click) fires two opens before
      // `readExtensionFileContent` resolves, and both pushed the same tab id —
      // two tabs for one document, each with its own editor state.
      if (pendingOpensRef.current.has(tabId)) return;
      const token = Symbol(tabId);
      pendingOpensRef.current.set(tabId, token);
      setError(null);
      const previousActiveTabId = activeTabIdRef.current;
      const newTab: ExtensionTab = {
        id: tabId,
        locationId: currentLocation?.id ?? null,
        filePath: entry.path,
        manifestId: manifest.id,
        manifest,
        // Placeholder while the read is in flight: the host mounts right away
        // so the extension's cold iframe boot overlaps the read. `contentPending`
        // keeps the placeholder from being posted as the document.
        fileContent: '',
        encoding: 'utf8',
        readOnly: currentLocation?.isReadOnly ?? false,
        title: basename(entry.path),
        lastAccessed: Date.now(),
        contentPending: true,
      };
      const dirtyTabIds = new Set(
        Object.entries(store.getState().extensions.editState)
          .filter(([, v]) => v?.dirty)
          .map(([k]) => k)
      );
      const inserted = [
        newTab,
        ...tabsRef.current.filter((t) => t.id !== tabId),
      ];
      let nextTabs = inserted;
      if (inserted.length > MAX_TABS) {
        const evictId = pickLruEvict(inserted, newTab.id, dirtyTabIds);
        if (evictId) {
          nextTabs = inserted.filter((t) => t.id !== evictId);
          // An evicted read in flight must not write into a later tab.
          pendingOpensRef.current.delete(evictId);
        }
      }
      tabsRef.current = nextTabs;
      setTabs(nextTabs);
      setActiveTabId(tabId);
      activeTabIdRef.current = tabId;
      try {
        const { content, encoding, size } = await readExtensionFileContent(entry.path);
        if (pendingOpensRef.current.get(tabId) !== token) return;
        pendingOpensRef.current.delete(tabId);
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  fileContent: content,
                  encoding,
                  fileSize: size,
                  contentPending: false,
                }
              : t
          )
        );
      } catch (e) {
        if (pendingOpensRef.current.get(tabId) !== token) return;
        pendingOpensRef.current.delete(tabId);
        // Drop the placeholder tab and return to whatever was being viewed
        // before this open (unless the user has since focused another tab).
        const remaining = tabsRef.current.filter((t) => t.id !== tabId);
        tabsRef.current = remaining;
        setTabs(remaining);
        if (activeTabIdRef.current === tabId) {
          const restored = previousActiveTabId
            ? remaining.find((t) => t.id === previousActiveTabId)
            : undefined;
          const nextActive =
            previousActiveTabId === null
              ? null
              : restored?.id ?? remaining[remaining.length - 1]?.id ?? null;
          activeTabIdRef.current = nextActive;
          setActiveTabId(nextActive);
        }
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [dispatch, currentLocation, activateTab, store]
  );

  const openFile = useCallback(
    async (entry: DirEntry, preferredManifest?: ExtensionManifest) => {
      if (preferredManifest) {
        await openWithExtension(entry, preferredManifest);
        return;
      }
      const manifest = selectExtension(entry, {
        registry,
        userDefaults,
        enabledOverrides,
      });
      if (manifest) {
        await openWithExtension(entry, manifest);
      }
    },
    [registry, userDefaults, enabledOverrides, openWithExtension]
  );

  /** Unified "open this entry" used by the directory tree (and any other UI
   *  without direct access to the lightbox). Images are routed to MediaLightbox
   *  via a CustomEvent FileList listens for; everything else opens in a tab,
   *  or the OS default app when no extension matches. */
  const openEntryInTab = useCallback(
    async (entry: DirEntry) => {
      // Directories are navigated by the tree itself; never reach here.
      if (entry.isDirectory) return;
      dispatch(markMilestone('open-file'));
      if (isImageFile(entry.name)) {
        window.dispatchEvent(
          new CustomEvent('whale:open-lightbox', { detail: entry })
        );
        return;
      }
      const manifest = selectExtension(entry, {
        registry,
        userDefaults,
        enabledOverrides,
      });
      if (manifest) {
        await openWithExtension(entry, manifest);
      } else {
        await ipcApi.openNative(entry.path);
      }
    },
    [dispatch, registry, userDefaults, enabledOverrides, openWithExtension]
  );

  const requestCloseCurrent = useCallback(async (): Promise<
    'closed' | 'cancelled'
  > => {
    if (!activeTabId) return 'closed';
    return closeTab(activeTabId);
  }, [activeTabId, closeTab]);

  const closeView = useCallback(() => {
    if (activeTabId) void closeTab(activeTabId);
  }, [activeTabId, closeTab]);

  const reloadContent = useCallback(async () => {
    const tab = activeTab;
    if (!tab || tab.contentPending) return;
    try {
      const { content, encoding, size } = await readExtensionFileContent(
        tab.filePath
      );
      setTabs((prev) =>
        prev.map((x) =>
          x.id === tab.id
            ? {
                ...x,
                fileContent: content,
                encoding,
                fileSize: size,
                contentPending: false,
              }
            : x
        )
      );
      // Same bytes as before still have to reach the iframe: the editor may be
      // dirty (revision restore overwrote the file with content identical to
      // what it already had in memory), and a plain content prop change would
      // look like "nothing changed" to the host.
      setReloadTokens((prev) => ({
        ...prev,
        [tab.id]: (prev[tab.id] ?? 0) + 1,
      }));
    } catch (e) {
      // The restore already hit the filesystem; the tab is now showing stale
      // content. Silent failure here would let the next save write the old
      // buffer back over the restored revision.
      notifyApp(t('revisionReloadFailed', { message: errorMessage(e) }));
      console.error('[extensions] failed to reload after revision restore:', e);
    }
  }, [activeTab, t]);

  /** Re-read a specific open tab's file from disk and push the fresh content to
   *  its editor (the `fileContent` prop change makes `ExtensionHost` re-post
   *  `fileContent` to the iframe, which reloads the editor). Used by the
   *  fs.watch external-change sync below. Skips tabs with unsaved edits so the
   *  user's work is never clobbered. No-op if no open tab matches `filePath`. */
  const reloadTabByPath = useCallback(
    async (filePath: string) => {
      const t = findTabForFile(tabsRef.current, filePath);
      if (!t || t.contentPending) return;
      // Don't clobber unsaved editor edits — the user's in-progress work wins
      // over a stale-on-disk reload. Query the matched tab's actual path: the
      // watcher may use different casing or separators from the open tab.
      if (isTabDirty(editStateMapRef.current, t.id)) return;
      try {
        const { content, encoding, size } = await readExtensionFileContent(t.filePath);
        setTabs((prev) =>
          prev.map((x) =>
            x.id === t.id
              ? {
                  ...x,
                  fileContent: content,
                  encoding,
                  fileSize: size,
                  contentPending: false,
                }
              : x
          )
        );
      } catch (e) {
        // Background fs.watch sync: the file may have been deleted or locked
        // between the event and this read. Log with a tag instead of throwing
        // into the watcher callback (nobody can await it).
        console.warn('[extension-reload] failed to reload', filePath, e);
      }
    },
    []
  );

  // External edit sync (docs/04 §10): when a location fs.watcher reports a
  // change to a file that's OPEN in an editor tab, reload that tab so the
  // editor reflects the on-disk content — e.g. an external MCP client
  // (docs/21) or an external editor / sync tool changing the .md you
  // currently have open. Tabs with unsaved edits are skipped (above).
  // A Whale-initiated save of the same file also trips the watcher, but the
  // re-read content then equals the editor's current text, so the reload is
  // benign (cursor preserved via CodeMirror's change mapping, no undo entry).
  useEffect(() => {
    const off = ipcApi.onDirChanged((ev) => {
      const open = tabsRef.current;
      if (open.length === 0) return;
      const blanket = ev.paths.length === 0; // watch overflow — anything may have changed
      const changedAbs = blanket
        ? null
        : ev.paths.map((rel) => joinPath(ev.rootPath, rel));
      for (const tab of open) {
        if (!isSameOrDescendant(ev.rootPath, tab.filePath)) continue;
        const touched =
          blanket || (changedAbs?.some((p) => sameFile(p, tab.filePath)) ?? false);
        if (touched) void reloadTabByPath(tab.filePath);
      }
    });
    return off;
  }, [reloadTabByPath]);

  // Memoize the context values: every member is already a stable useSelector
  // reference / useState value / useCallback, so without this wrapper ANY
  // provider render would mint a new object and force all consumers
  // (MainLayout → FileList et al.) to re-render.
  // The two halves are published on separate contexts so a tab switch (which
  // only changes the second one) leaves list-only consumers alone; the
  // combined value keeps `useExtensionContext` working for consumers that
  // need both. `hasActiveView` is a third, boolean context so the layout shell
  // only re-renders when the editor surface opens or closes — not on every
  // tab switch.
  const actions = useMemo<ExtensionActions>(
    () => ({
      registry,
      userDefaults,
      enabledOverrides,
      openFile,
      openWithExtension,
      openEntryInTab,
      showFileBrowser,
      activateTab,
      registerSaveCurrent,
      markTabSavedContent,
    }),
    [
      registry,
      userDefaults,
      enabledOverrides,
      openFile,
      openWithExtension,
      openEntryInTab,
      showFileBrowser,
      activateTab,
      registerSaveCurrent,
      markTabSavedContent,
    ]
  );
  const tabState = useMemo<ExtensionTabs>(
    () => ({
      activeView,
      error,
      tabs,
      activeTabId,
      closeTab,
      reloadContent,
      reloadTokens,
      requestCloseCurrent,
      closeView,
    }),
    [
      activeView,
      error,
      tabs,
      activeTabId,
      closeTab,
      reloadContent,
      reloadTokens,
      requestCloseCurrent,
      closeView,
    ]
  );
  const value = useMemo<ExtensionContextValue>(
    () => ({ ...actions, ...tabState }),
    [actions, tabState]
  );
  const hasActiveView = activeTab !== null;

  return (
    <ExtensionActionsContext.Provider value={actions}>
      <ExtensionTabsContext.Provider value={tabState}>
        <ExtensionHasActiveViewContext.Provider value={hasActiveView}>
          <ExtensionContext.Provider value={value}>
            {children}
            <ConfirmDiscardDialog
              open={confirmState !== null}
              fileName={confirmState?.fileName ?? ''}
              onChoose={resolveConfirm}
            />
          </ExtensionContext.Provider>
        </ExtensionHasActiveViewContext.Provider>
      </ExtensionTabsContext.Provider>
    </ExtensionActionsContext.Provider>
  );
}
