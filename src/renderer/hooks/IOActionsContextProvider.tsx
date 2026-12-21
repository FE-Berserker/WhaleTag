import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useConfirmOptional } from '-/components/ConfirmDialogProvider';
import { useSelector } from 'react-redux';

import { ipcApi } from '-/services/ipc-api';
import { joinPath, basename, parentDir } from '-/services/path-util';
import { notifyApp, type AppNoticeSeverity } from '-/services/app-notice';
import { normalizeSmartTags } from '../../shared/smart-tags';
import { DELETE_CANCELLED, TRASH_UNAVAILABLE } from '../../shared/trash';
import { RootState } from '-/reducers';
import { useCurrentLocationContext } from './CurrentLocationContextProvider';
import { useDirectoryContentContext } from './DirectoryContentContextProvider';
import { useDirectoryTreeRefresh } from './DirectoryTreeRefreshContextProvider';
import { describeImportFailure } from '../domain/import-failure';

/**
 * File operations scoped to the current directory. Every mutation runs, then
 * refreshes the listing. Failures REJECT up to the caller so it can surface an
 * error — we never optimistically update the UI on a failed IO (file-manager
 * mindset: the listing must reflect real disk state).
 * The one exception in spirit is `importExternalFiles`: several of its
 * callers drop files from a react-dnd handler that cannot await, so it
 * reports every failure itself (app notice host) before rejecting.
 *
 * Must sit BELOW both CurrentLocationContextProvider and
 * DirectoryContentContextProvider in the tree.
 */
export interface IOActionOptions {
  /** Batch callers suppress per-item refreshes and refresh once themselves. */
  refresh?: boolean;
  /** Batch callers suppress per-item tree refreshes and reconcile once themselves. */
  treeRefresh?: boolean;
  /**
   * Skip the Recycle Bin even when "delete to trash" is on — for callers that
   * already asked (`ipcApi.trashAvailable`) and confirmed the permanent delete
   * natively (`ipcApi.confirmPermanentDelete`, which registers the consent
   * main's gate consumes). Without it the bin-less volume would surface as a
   * second confirm per entry.
   */
  permanent?: boolean;
}

/** How a delete actually ended — decides the notice ("moved to trash" vs "deleted permanently"). */
export type DeleteOutcome = 'trash' | 'permanent';

/** Apply the two independent post-IO refresh policies; defaults preserve single-item behavior. */
export async function refreshAfterIOAction(
  refresh: () => Promise<void>,
  refreshTrees: (() => void) | undefined,
  options?: IOActionOptions
): Promise<void> {
  if (options?.treeRefresh !== false) refreshTrees?.();
  if (options?.refresh !== false) await refresh();
}

export interface IOActionsContextValue {
  /**
   * Stable bridge supplied by the real provider for all consumers: re-reads
   * one folder in the directory tree, or every folder the tree has loaded
   * when no path is given.
   */
  refreshTree: (path?: string) => void;
  renameEntry: (oldPath: string, newName: string) => Promise<void>;
  moveEntry: (
    oldPath: string,
    destDirPath: string,
    options?: IOActionOptions
  ) => Promise<void>;
  copyEntry: (sourcePath: string, newName: string) => Promise<void>;
  /**
   * Delete an entry. Resolves with how it ended: `'trash'` when it went to the
   * OS Recycle Bin, `'permanent'` when it was removed for good — because the
   * setting is off, the caller passed `permanent`, or the volume has no bin
   * and the user accepted the follow-up confirm. Callers must word their
   * notice from the outcome, not from the setting.
   *
   * A permanent delete rejects with `Error(DELETE_CANCELLED + ': …')` when the
   * user declined main's native prompt — which only happens to a caller that
   * did not confirm through `ipcApi.confirmPermanentDelete` first.
   */
  deleteEntry: (targetPath: string, options?: IOActionOptions) => Promise<DeleteOutcome>;
  createFolder: (name: string, parentDir?: string) => Promise<void>;
  createFile: (name: string, content?: string, parentDir?: string) => Promise<void>;
  createTaggedEntry: (
    kind: 'file' | 'folder',
    name: string,
    tag: string
  ) => Promise<void>;
  /**
   * Import OS files (dropped in from the file manager) into the current
   * directory and optionally stamp them with a tag. Returns the imported
   * paths in the order they were created (de-duped against any `ipcApi`
   * rename-on-clash renames).
   *
   * Used by Kanban / Matrix / Gantt drop targets so an external drop on a
   * specific column / quadrant applies THAT column's tag (the bug we just
   * fixed: native drops used to bubble up to FileList's generic
   * `nativeDropRef`, which lost the column context and fell back to a
   * today-period tag). FileList itself calls this too for drops on empty
   * areas (no column under the cursor) — pass `null` for the tag in that
   * case.
   */
  importExternalFiles: (
    files: File[],
    options?: { tagToApply?: string | null }
  ) => Promise<{ importedPaths: string[]; copied: number; errors: string[] }>;
  openNative: (targetPath: string) => Promise<void>;
}

const IOActionsContext = createContext<IOActionsContextValue | null>(null);

export function useIOActionsContext(): IOActionsContextValue {
  const ctx = useContext(IOActionsContext);
  if (!ctx) {
    throw new Error(
      'useIOActionsContext must be used within IOActionsContextProvider'
    );
  }
  return ctx;
}

/**
 * Pure helper for the native-file-import + optional-tag-stamp pipeline.
 * Extracted from the `importExternalFiles` useCallback above so unit
 * tests can exercise the algorithm without standing up the React provider
 * tree (and the act()/cleanup() inter-test quirks that brings in jsdom).
 *
 * Contract:
 *   - `tagToApply === null` (or undefined) means: import only, do NOT
 *     stamp any tag (Triage semantics).
 *   - `tagToApply` is a non-empty string means: stamp that tag verbatim
 *     on every imported path. Best-effort — a sidecar-write failure is
 *     swallowed so a successful import isn't rolled back.
 *   - `sources` are the dropped entries, handed to `importer` untouched (in
 *     the app they are the DOM `File` objects; the preload turns them into
 *     paths, so no path is ever built on this side). `sidecarWriter` and
 *     `importer` are injected so tests can swap in pure spies.
 *   - A failed sidecar write keeps the import but is logged and collected
 *     into `tagWriteFailures`, so the provider can warn the user instead of
 *     pretending the tag was stamped.
 *   - `onSuccess` runs after the tag loop, so the caller can refresh the
 *     directory listing (kept outside this helper so the helper stays
 *     synchronous-flow without React context).
 */
export interface ImportExternalCoreDeps<TSource = File> {
  sources: TSource[];
  destDir: string;
  /** When omitted/null/empty: import only, no tag stamping (Triage). */
  tagToApply?: string | null;
  importer: (
    sources: TSource[],
    destDir: string
  ) => Promise<{ copied: number; errors: string[]; importedPaths: string[] }>;
  sidecarWriter: (filePath: string, tags: string[]) => Promise<void>;
  onSuccess?: () => void;
}

export interface ImportExternalCoreResult {
  importedPaths: string[];
  copied: number;
  errors: string[];
  /** Paths whose sidecar tag write failed (the import itself succeeded). */
  tagWriteFailures: string[];
}

export async function importExternalCore<TSource = File>(
  deps: ImportExternalCoreDeps<TSource>
): Promise<ImportExternalCoreResult> {
  const result = await deps.importer(deps.sources, deps.destDir);
  const tagWriteFailures: string[] = [];
  if (deps.tagToApply) {
    const normalized = normalizeSmartTags([deps.tagToApply]);
    for (const p of result.importedPaths ?? []) {
      // Best-effort: a sidecar-write failure must not undo the
      // successful import. The imported files stay; the tag simply
      // doesn't get stamped on the broken one. The caller can re-apply
      // tags later via the sidecar command.
      try {
        await deps.sidecarWriter(p, normalized);
      } catch (error) {
        // Never silent: collect the path so the provider can tell the
        // user "N imported, M tag writes failed", and log for support.
        tagWriteFailures.push(p);
        console.warn('[IOActions] failed to write tags for', p, error);
      }
    }
  }
  deps.onSuccess?.();
  return { ...result, tagWriteFailures };
}

/** One message about how an import went, and how loudly it is shown. */
export interface ImportOutcomeNotice {
  message: string;
  severity: AppNoticeSeverity;
}

/**
 * Notices describing the outcome of an import of dropped files — pure, so
 * the policy is unit-testable without React or a DOM.
 *
 * Every outcome except a clean success is reported. A clean success is what
 * the user sees (the imported entries appear in the listing), and the list /
 * grid / gallery fallback announces it through FileList's own snackbar.
 * Before this existed, a failed copy onto a Kanban column, a Matrix
 * quadrant, a Gantt tray, the timeline or a calendar day produced no message
 * at all: the drop just didn't happen.
 *
 * `dropped` is how many `File` objects the user dropped. The preload only
 * forwards the ones that resolve to a path, so what was neither copied nor
 * failed was skipped for having no file behind it (an image dragged here
 * from a browser, a rich-text snippet).
 */
export function importOutcomeNotices(
  outcome: { dropped: number; copied: number; errors: readonly string[] },
  t: TFunction
): ImportOutcomeNotice[] {
  const { dropped, copied, errors } = outcome;
  const failed = errors.length;
  // Clamped: a main-process build that reports more outcomes than files
  // must not turn into a bogus "skipped" notice.
  const skipped = Math.max(0, dropped - copied - failed);
  const partial = copied > 0;
  const notices: ImportOutcomeNotice[] = [];
  if (failed > 0) {
    notices.push({
      // The first failure stands for the batch; said in words, not as the
      // errno and the two paths the main process reports (docs/19 P3-38).
      message: t(partial ? 'importPartial' : 'importFailed', {
        count: failed,
        reason: describeImportFailure(errors[0], t),
      }),
      severity: partial ? 'warning' : 'error',
    });
  }
  if (skipped > 0) {
    notices.push({
      message: t('importSkippedNoPath', { count: skipped }),
      severity: partial || failed > 0 ? 'warning' : 'error',
    });
  }
  return notices;
}

export interface ImportWithNoticesDeps<TResult> {
  /** How many `File` objects the user dropped. */
  dropped: number;
  /** The import itself. */
  run: () => Promise<TResult>;
  /** Where the notices go — `notifyApp` in the app. */
  notify: (message: string, severity: AppNoticeSeverity) => void;
  t: TFunction;
}

/**
 * Run an import and make sure nothing about it is silent: a rejection
 * (read-only location, a failed IPC call) is reported as an error and then
 * rethrown — callers that await still see it — and the result's outcome is
 * reported through {@link importOutcomeNotices}. `run` and `notify` are
 * injected for the same reason as in `importExternalCore`.
 */
export async function runImportWithNotices<
  TResult extends { copied: number; errors: string[] },
>(deps: ImportWithNoticesDeps<TResult>): Promise<TResult> {
  let result: TResult;
  try {
    result = await deps.run();
  } catch (error) {
    deps.notify(
      error instanceof Error ? error.message : String(error),
      'error'
    );
    throw error;
  }
  for (const notice of importOutcomeNotices(
    { dropped: deps.dropped, copied: result.copied, errors: result.errors },
    deps.t
  )) {
    deps.notify(notice.message, notice.severity);
  }
  return result;
}

export interface CreateTaggedEntryCoreDeps {
  kind: 'file' | 'folder';
  targetPath: string;
  tag: string;
  /** Creates the empty entry; rejects when the creation itself fails. */
  creator: (kind: 'file' | 'folder', targetPath: string) => Promise<void>;
  sidecarWriter: (filePath: string, tags: string[]) => Promise<void>;
}

/**
 * Create an empty file / folder and stamp it with one tag — the "new with
 * tag" action behind the Kanban / Matrix / Gantt columns and the list
 * toolbar.
 *
 * The entry is the primary effect and the tag is best-effort, exactly like
 * `importExternalCore`: the entry is already on disk when the sidecar write
 * runs, so rejecting there would skip the refresh (the new entry invisible
 * in the listing) and make a retry fail with "already exists". Resolves with
 * `false` when the tag write failed — after logging — so the caller can warn
 * the user; only a failed creation rejects. `creator` and `sidecarWriter`
 * are injected for the same reason as in `importExternalCore`.
 */
export async function createTaggedEntryCore(
  deps: CreateTaggedEntryCoreDeps
): Promise<boolean> {
  await deps.creator(deps.kind, deps.targetPath);
  try {
    await deps.sidecarWriter(deps.targetPath, normalizeSmartTags([deps.tag]));
  } catch (error) {
    console.warn('[IOActions] failed to write tags for', deps.targetPath, error);
    return false;
  }
  return true;
}

export function IOActionsContextProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { currentDirectoryPath, currentLocation } = useCurrentLocationContext();
  const { refresh } = useDirectoryContentContext();
  const { refreshTree } = useDirectoryTreeRefresh();
  const { t } = useTranslation();
  // Optional: bare-mounted in component tests → window.confirm fallback.
  const confirm = useConfirmOptional();
  const deleteToTrash = useSelector(
    (s: RootState) => s.settings?.deleteToTrash ?? true
  );

  const runAndRefresh = useCallback(
    async <T,>(
      op: () => Promise<T>,
      options?: IOActionOptions,
      refreshTrees?: () => void
    ): Promise<T> => {
      // Read-only locations short-circuit every write — never a silent no-op.
      if (currentLocation?.isReadOnly) {
        throw new Error(t('readOnlyLocation'));
      }
      const result = await op(); // rejects on failure -> caller shows error, no optimistic update
      await refreshAfterIOAction(refresh, refreshTrees, options);
      return result;
    },
    [refresh, currentLocation, t]
  );

  const renameEntry = useCallback(
    (oldPath: string, newName: string) =>
      runAndRefresh(async () => {
        await ipcApi.rename(oldPath, joinPath(currentDirectoryPath, newName));
        refreshTree(currentDirectoryPath);
      }),
    [currentDirectoryPath, runAndRefresh, refreshTree]
  );

  const moveEntry = useCallback(
    (oldPath: string, destDirPath: string, options?: IOActionOptions) =>
      runAndRefresh(
        async () => {
          await ipcApi.move(oldPath, joinPath(destDirPath, basename(oldPath)));
        },
        options,
        () => {
          refreshTree(parentDir(oldPath));
          refreshTree(destDirPath);
        }
      ),
    [runAndRefresh, refreshTree]
  );

  const copyEntry = useCallback(
    (sourcePath: string, newName: string) =>
      runAndRefresh(async () => {
        await ipcApi.copy(sourcePath, joinPath(currentDirectoryPath, newName));
        refreshTree(currentDirectoryPath);
      }),
    [currentDirectoryPath, runAndRefresh, refreshTree]
  );

  const deleteEntry = useCallback(
    (targetPath: string, options?: IOActionOptions) =>
      runAndRefresh(
        async (): Promise<DeleteOutcome> => {
          if (!deleteToTrash || options?.permanent) {
            // Callers confirm a permanent delete natively up front
            // (`ipcApi.confirmPermanentDelete`); main prompts again for any
            // path that arrives here without one, so nothing is erased
            // unattended even if a caller forgets.
            await ipcApi.deletePath(targetPath, false);
            return 'permanent';
          }
          // Trash was asked for. If it fails, main re-throws instead of
          // silently escalating to a permanent delete, so the user is asked —
          // never silent. Two causes:
          //  - the volume has no Recycle Bin at all (main refuses up front
          //    with TRASH_UNAVAILABLE — Windows network shares and removable
          //    drives, where shell.trashItem would otherwise delete for good
          //    and still resolve);
          //  - shell.trashItem itself failed.
          // Callers that already know (trashAvailable) confirm natively up
          // front and arrive here with `permanent`; this is the fallback for
          // a trash move that failed unexpectedly.
          try {
            await ipcApi.deletePath(targetPath, true);
            return 'trash';
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            if (
              !(await confirm({
                message: message.startsWith(TRASH_UNAVAILABLE)
                  ? t('confirmDeleteTrashUnavailable', {
                      name: basename(targetPath),
                    })
                  : t('confirmDeleteTrashFailed', {
                      name: basename(targetPath),
                    }),
                confirmLabel: t('delete'),
                danger: true,
              }))
            ) {
              throw e;
            }
            // The permanent delete itself is gated by main's native prompt
            // (no consent was registered for this path); declining it means
            // the entry stays, which is the same outcome as declining above.
            try {
              await ipcApi.deletePath(targetPath, false);
            } catch (deleteError) {
              if (
                deleteError instanceof Error &&
                deleteError.message.startsWith(DELETE_CANCELLED)
              ) {
                throw e;
              }
              throw deleteError;
            }
            return 'permanent';
          }
        },
        options,
        () => refreshTree(parentDir(targetPath))
      ),
    [runAndRefresh, deleteToTrash, refreshTree, t, confirm]
  );

  const createFolder = useCallback(
    (name: string, parentDir?: string) =>
      runAndRefresh(async () => {
        const parent = parentDir ?? currentDirectoryPath;
        await ipcApi.createDirectory(joinPath(parent, name));
        refreshTree(parent);
      }),
    [currentDirectoryPath, runAndRefresh, refreshTree]
  );

  const createFile = useCallback(
    (name: string, content = '', parentDir?: string) => {
      const parent = parentDir ?? currentDirectoryPath;
      return runAndRefresh(
        () => ipcApi.createTextFile(joinPath(parent, name), content),
        undefined,
        // The tree lists files too: it must hear about the new entry from
        // here rather than whenever the watcher's next flush lands.
        () => refreshTree(parent)
      );
    },
    [currentDirectoryPath, runAndRefresh, refreshTree]
  );

  // Create an empty file / folder and stamp it with one tag. See
  // `createTaggedEntryCore` for why a failed tag write does not reject.
  const createTaggedEntry = useCallback(
    (kind: 'file' | 'folder', name: string, tag: string) =>
      runAndRefresh(async () => {
        const targetPath = joinPath(currentDirectoryPath, name);
        const stamped = await createTaggedEntryCore({
          kind,
          targetPath,
          tag,
          creator: async (entryKind, entryPath) => {
            if (entryKind === 'folder') {
              await ipcApi.createDirectory(entryPath);
            } else {
              await ipcApi.createTextFile(entryPath, '');
            }
            // Either kind is a new row of the directory tree.
            refreshTree(currentDirectoryPath);
          },
          sidecarWriter: (filePath, tags) =>
            ipcApi.writeSidecar(filePath, { tags }),
        });
        if (!stamped) notifyApp(t('createdTagWriteFailed'), 'warning');
      }),
    [currentDirectoryPath, runAndRefresh, refreshTree, t]
  );

  // Native (OS file manager) → Whale directory import. The single entry
  // point used by:
  //   1. FileList's `nativeDropRef` for drops on empty view areas.
  //   2. KanbanView / MatrixView / GanttView / Calendar per-column drop
  //      targets, where `tagToApply` is the column / quadrant / triage tag
  //      and the column owns the tag decision (no longer lost when the drop
  //      bubbles up to FileList's outer drop ref — that was the original
  //      bug).
  // Nothing about an import is silent (docs/19 P3-37): those column targets
  // call this from a react-dnd `drop` handler that cannot await, so every
  // failure is reported HERE — on the app notice host — before the rejection
  // is passed on. Read-only locations never import: reported and rejected
  // like any other failure (`canDrop` normally keeps the drop away from them
  // in the first place).
  const importExternalFiles = useCallback(
    async (
      files: File[],
      options?: { tagToApply?: string | null }
    ): Promise<{
      importedPaths: string[];
      copied: number;
      errors: string[];
    }> => {
      if (!files?.length) {
        return { importedPaths: [], copied: 0, errors: [] };
      }
      return runImportWithNotices({
        dropped: files.length,
        notify: notifyApp,
        t,
        run: async () => {
          if (currentLocation?.isReadOnly) {
            throw new Error(t('readOnlyLocationDrop'));
          }
          const result = await importExternalCore({
            sources: files,
            destDir: currentDirectoryPath,
            tagToApply: options?.tagToApply ?? null,
            // importExternalCore keeps the import when a sidecar write fails
            // (best-effort), but reports which paths failed so we can warn the
            // user that the files landed without their tag.
            sidecarWriter: (filePath, tags) =>
              ipcApi.writeSidecar(filePath, { tags }),
            // The File objects go straight to the preload, which resolves them
            // to paths itself — this layer never sees or sends a source path.
            importer: ipcApi.importExternalFiles,
            onSuccess: () => {
              // Imported entries are new tree rows too.
              refreshTree(currentDirectoryPath);
              void refresh();
            },
          });
          if (result.tagWriteFailures.length > 0) {
            notifyApp(
              t('importTagWriteFailed', {
                count: result.tagWriteFailures.length,
                failed: result.tagWriteFailures.length,
              }),
              'warning'
            );
          }
          return result;
        },
      });
    },
    [currentDirectoryPath, currentLocation?.isReadOnly, refresh, refreshTree, t]
  );

  const openNative = useCallback(
    (targetPath: string) => ipcApi.openNative(targetPath),
    []
  );

  const value = useMemo(
    () => ({
      refreshTree,
      renameEntry,
      moveEntry,
      copyEntry,
      deleteEntry,
      createFolder,
      createFile,
      createTaggedEntry,
      importExternalFiles,
      openNative,
    }),
    [
      refreshTree,
      renameEntry,
      moveEntry,
      copyEntry,
      deleteEntry,
      createFolder,
      createFile,
      createTaggedEntry,
      importExternalFiles,
      openNative,
    ]
  );

  return (
    <IOActionsContext.Provider value={value}>
      {children}
    </IOActionsContext.Provider>
  );
}
