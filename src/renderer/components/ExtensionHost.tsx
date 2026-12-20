import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import {
  Box,
  Button,
  IconButton,
  Toolbar,
  Tooltip,
  Typography,
  CircularProgress,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlineOutlined';
import SaveIcon from '@mui/icons-material/Save';
import HistoryIcon from '@mui/icons-material/History';
import DriveFileRenameOutlineIcon from '@mui/icons-material/DriveFileRenameOutline';
import { useTranslation } from 'react-i18next';
import type {
  ExtensionManifest,
} from '../../shared/extension-types';
import type { DirEntry } from '../../shared/ipc-types';
import {
  ExtensionMessage,
  HostMessage,
  extensionOrigin,
  isSaveAckCurrent,
  isValidEnvelope,
} from '../../shared/extension-types';
import { ipcApi } from '-/services/ipc-api';
import { notifyApp } from '-/services/app-notice';
import { errorMessage } from '-/services/errors';
import { basename, parentDir } from '-/services/path-util';
import { isImageFile } from '../../shared/whale-meta';
import { useExtensionContext } from '-/hooks/ExtensionContextProvider';
import { useDirectoryUI } from '-/hooks/DirectoryContentContextProvider';
import { useDirectoryTreeRefresh } from '-/hooks/DirectoryTreeRefreshContextProvider';
import { createRpcHandler } from './extension-host/rpc-cases';
import { createPendingRequestRegistry } from '../../shared/extension-requests';
import PromptDialog from '-/components/PromptDialog';
import { RootState } from '-/reducers';
import {
  setFileEditState,
  clearFileEditState,
} from '-/reducers/extensions';

/** How long the extension iframe may take to post `ready` before the host
 *  shows a retry-able failure instead of an indefinite spinner. */
const READY_TIMEOUT_MS = 12_000;

/** How long a dropped-file embed may stay unanswered before the host forgets
 *  the request. Thumbnail generation can take a few seconds for big files
 *  (folder thumbnails render a grid), so this is deliberately generous;
 *  expiring only means "a reply that finally arrives is no longer matched". */
const EMBED_REQUEST_TIMEOUT_MS = 60_000;

/** Upper bound on remembered `requestFile` ids per tab. The set only exists to
 *  drop a replayed message, so a short window is plenty. */
const MAX_TRACKED_FILE_REQUESTS = 32;

interface ExtensionHostProps {
  /** Identity of the tab hosting this view; used to key the per-tab save
   *  handler so `closeTab(tabId)` saves the right file. */
  tabId: string;
  manifest: ExtensionManifest;  filePath: string;
  fileContent: string;
  encoding: 'utf8' | 'base64';
  readOnly: boolean;
  /** File size in bytes, forwarded into the `fileContent` envelope as `size`
   *  so the extension can show it in its status bar. Optional — older hosts
   *  may not supply it. */
  fileSize?: number;
  /** Sibling paths the extension can navigate to without asking the user to
   *  close + reopen (e.g. image-viewer's prev/next within the current dir).
   *  When provided, the host sends a `siblings` envelope to the extension on
   *  every file change, and the extension's `requestFile` messages are
   *  handed to `onRequestFile`, which opens the target in its own tab (or
   *  focuses it if already open) — nothing is echoed back into this iframe,
   *  which just becomes a background tab. An empty array is sent as-is so the
   *  viewer can disable its prev/next buttons; `undefined` means "this tab
   *  does not do sibling navigation" and is never sent. Omit for extensions
   *  that don't navigate. */
  siblings?: string[];
  /** Bumped when the tab's content was replaced on purpose (revision restore).
   *  The next `fileContent` envelope carries `force: true` so an editor that
   *  keeps unsaved edits on same-path reloads still replaces its buffer. */
  reloadToken?: number;
  theme: 'light' | 'dark';
  onRequestRevisionHistory: () => void;
  /** Open the extension's requested sibling file (fulfils the extension's
   *  `requestFile` message). The view panel keeps the same manifest +
   *  read-only flag and opens the path as a tab of its own — focusing an
   *  already-open one instead — so this iframe is left as it was and only
   *  ever hears about a new position through `siblings`/`fileContent`. */
  onRequestFile?: (path: string) => void;
}

/** Map a filename's extension to the standard IANA MIME type for the image
 *  formats we embed as full-resolution originals (vs. thumbnails). Only
 *  called for known-image extensions — `isImageFile(name)` should be true. */
function mimeFromName(name: string): string {
  const dot = name.lastIndexOf('.');
  const ext = (dot >= 0 ? name.slice(dot + 1) : '').toLowerCase();
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'bmp':
      return 'image/bmp';
    case 'avif':
      return 'image/avif';
    case 'tiff':
    case 'tif':
      return 'image/tiff';
    case 'ico':
      return 'image/x-icon';
    case 'svg':
      return 'image/svg+xml';
    default:
      return 'application/octet-stream';
  }
}

/** Read an original image for embedding without shipping a byte array to the
 *  renderer or rebuilding its base64 representation one character at a time. */
export async function readImageFileAsDataUrl(filePath: string): Promise<string> {
  const base64 = await ipcApi.readFileBase64(filePath);
  return `data:${mimeFromName(basename(filePath))};base64,${base64}`;
}

/** SVG data-URL "document" icon with the file extension, used when a dropped
 *  file has no real thumbnail (e.g. plain text). */
function genericFileIcon(name: string): string {
  const dot = name.lastIndexOf('.');
  const ext = (dot >= 0 ? name.slice(dot + 1) : '').slice(0, 4).toUpperCase();
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="150">` +
    `<rect x="1" y="1" width="118" height="148" rx="8" fill="#eef0f5" stroke="#9aa0b4"/>` +
    `<path d="M82 4 L116 38 L82 38 Z" fill="#c5cad8"/>` +
    `<text x="60" y="98" font-family="sans-serif" font-size="20" font-weight="600" ` +
    `fill="#5a6072" text-anchor="middle">${ext}</text></svg>`;
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

export default function ExtensionHost({
  tabId,
  manifest,
  filePath,
  fileContent,
  encoding,
  readOnly,
  fileSize,
  siblings,
  reloadToken,
  theme,
  onRequestRevisionHistory,
  onRequestFile,
}: ExtensionHostProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const dispatch = useDispatch();
  const {
    openWithExtension,
    requestCloseCurrent,
    registerSaveCurrent,
    markTabSavedContent,
    closeTab,
  } = useExtensionContext();
  const { refresh } = useDirectoryUI();
  const { refreshTree } = useDirectoryTreeRefresh();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  // Latest value for the initial fileContent envelope without making readOnly
  // a reason to resend the document on every permission toggle.
  const fileContentReadOnlyRef = useRef(readOnly);
  fileContentReadOnlyRef.current = readOnly;
  // Latest document version reported by revision-aware extensions. A ref is
  // required here: an async save must compare against edits made after its
  // handler's React closure was created.
  const latestRevisionRef = useRef<number | undefined>(undefined);
  // The fs.watch readback of our own successful write must not reload the
  // editor: the iframe already has these exact bytes, and reloading can close
  // an in-progress dialog. A genuinely different external edit still flows.
  const lastWrittenContentRef = useRef<string | null>(null);
  const [ready, setReady] = useState(false);
  // Boot watchdog: the iframe must post `ready` within READY_TIMEOUT_MS of
  // mount, else show a retry-able failure instead of a permanent blank area
  // (extension crash / CSP block / protocol error all look identical from
  // the outside). `retryKey` remounts the iframe for a fresh boot.
  const [loadFailed, setLoadFailed] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  // Subscribe to the primitive boolean, not to `editState[tabId]`: the
  // selector used to return the entry object, which the reducer replaces on
  // every keystroke report — so every keypress re-rendered the whole host even
  // when the dirty flag had not changed.
  const dirty = useSelector(
    (s: RootState) => s.extensions.editState[tabId]?.dirty === true
  );
  // Mirror for the message listener: compare against the latest value without
  // re-subscribing the listener on each dirty toggle.
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  // Correlation state for the two request/reply pairs this host answers.
  // `fileEmbed` replies are matched by the id the extension sent; `requestFile`
  // ids only guard against a replayed message (its answer opens a new tab, see
  // `RequestFileMessage`). Refs, not state: the message listener must not be
  // re-subscribed when these change.
  const embedRequestsRef = useRef<ReturnType<
    typeof createPendingRequestRegistry<string>
  > | null>(null);
  if (embedRequestsRef.current === null) {
    embedRequestsRef.current = createPendingRequestRegistry<string>({
      timeoutMs: EMBED_REQUEST_TIMEOUT_MS,
      onTimeout: (id) => {
        console.warn(
          '[ExtensionHost] dropped an unanswered fileEmbed request:',
          id
        );
      },
    });
  }
  // The sibling list this host last published, so a late `requestFile` can be
  // checked against what the extension was actually allowed to navigate to.
  const publishedSiblingsRef = useRef<string[] | null>(null);
  const handledFileRequestsRef = useRef<Set<string>>(new Set());
  // Bumped by the provider after a deliberate content replacement (revision
  // restore). Only a *change* forces the reload — an ordinary external edit
  // must never clobber a dirty buffer.
  const lastReloadTokenRef = useRef(reloadToken);

  // Boot-watchdog timer: pending until `ready` (or the user retried into a
  // failure); remounting the iframe (retryKey bump) re-arms it.
  useEffect(() => {
    if (ready || loadFailed) return;
    const timer = setTimeout(() => setLoadFailed(true), READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [ready, loadFailed, retryKey]);

  const retryExtensionLoad = () => {
    latestRevisionRef.current = undefined;
    lastWrittenContentRef.current = null;
    setReady(false);
    setLoadFailed(false);
    setRetryKey((k) => k + 1);
  };

  const postToExtension = useCallback(
    (message: HostMessage) => {
      const iframe = iframeRef.current;
      if (!iframe?.contentWindow) return;
      iframe.contentWindow.postMessage(
        {
          protocolVersion: 1,
          source: 'host',
          message,
        },
        // The extension's own origin, not '*': a frame that has navigated
        // elsewhere (or never was the extension) must not be handed host
        // messages — file contents and sibling lists travel this way.
        extensionOrigin(manifest.id)
      );
    },
    [manifest.id]
  );

  // docs/07 §9: the `request* → reply` RPC cases live in
  // `extension-host/rpc-cases.ts` (one forwardRpc helper + reply
  // constructors); the switch below keeps only the component-state cases.
  const handleRpc = useMemo(() => createRpcHandler(postToExtension), [
    postToExtension,
  ]);

  useEffect(() => {
    latestRevisionRef.current = undefined;
    lastWrittenContentRef.current = null;
  }, [filePath]);

  useEffect(() => {
    if (!ready) return;
    // A sizeable restore (restoreRevision → reloadContent({ force: true }))
    // may read back bytes identical to the tab's last snapshot, in which case
    // no content change is observed — but the editor still holds unsaved edits
    // and must be told to drop them. `force` therefore rides on a token bump,
    // not on the content difference.
    const force =
      reloadToken !== undefined && reloadToken !== lastReloadTokenRef.current;
    if (fileContent === lastWrittenContentRef.current && !force) return;
    lastReloadTokenRef.current = reloadToken;
    if (fileContent !== lastWrittenContentRef.current) {
      // A real external edit invalidates the self-write snapshot. Without this,
      // B(self-save) -> C(external) -> B(external) would skip the last B.
      lastWrittenContentRef.current = null;
    }
    postToExtension({
      type: 'fileContent',
      path: filePath,
      content: fileContent,
      encoding,
      readOnly: fileContentReadOnlyRef.current,
      size: fileSize,
      // §18.2.3 — supply the file's directory so the extension can
      // resolve `<img src="./relative.png">` into streamable
      // `whale-file://` URLs. `parentDir` handles the trailing-separator
      // / no-separator / Windows-drive cases identically to the rest
      // of the path utilities (see src/renderer/services/path-util.ts).
      // Optional in the message type; older hosts can omit it.
      dirPath: parentDir(filePath),
      // Only present when the host deliberately replaced the document;
      // extensions treat it as "discard your buffer and reload".
      ...(force ? { force: true as const } : {}),
    });
  }, [
    ready,
    filePath,
    fileContent,
    encoding,
    fileSize,
    reloadToken,
    postToExtension,
  ]);

  // Read-only is view state, not a new document. Sending fileContent again on
  // this transition would make editors reload the last disk snapshot and wipe
  // edits that are still being saved (or edited).
  useEffect(() => {
    if (ready) {
      postToExtension({ type: 'setReadOnly', readOnly });
    }
  }, [ready, readOnly, postToExtension]);

  // Sibling list (image-viewer's prev/next target set). Sent on every file
  // change so the extension can light up its navigation UI immediately.
  // `undefined` means this tab does not do sibling navigation; an EMPTY array
  // is a real answer ("nothing to navigate to") and must be delivered —
  // skipping it left the viewer's prev/next buttons in their previous,
  // still-enabled state after the directory emptied out.
  useEffect(() => {
    if (!ready) return;
    if (!siblings) return;
    publishedSiblingsRef.current = siblings;
    postToExtension({
      type: 'siblings',
      current: filePath,
      paths: siblings,
    });
  }, [ready, filePath, siblings, postToExtension]);

  useEffect(() => {
    if (ready) {
      postToExtension({ type: 'setTheme', theme });
    }
  }, [theme, ready, postToExtension]);

  useEffect(() => {
    if (ready) {
      postToExtension({ type: 'setLocale', locale });
    }
  }, [locale, ready, postToExtension]);

  useEffect(() => {
    const handledFileRequests = handledFileRequestsRef.current;
    return () => {
      // Unmounting the host orphans any in-flight embed request: the iframe
      // that asked for it is gone, so the ids must not survive into a remount
      // (where they could swallow a fresh request's reply).
      embedRequestsRef.current?.clear();
      handledFileRequests.clear();
      publishedSiblingsRef.current = null;
      dispatch(clearFileEditState(tabId));
    };
  }, [dispatch, tabId]);

  // The write currently in flight (serialized: a second save chains after it
  // instead of being refused, so a close requested mid-save still lands).
  const saveInFlightRef = useRef<Promise<boolean> | null>(null);
  // Everyone waiting for "the document on disk is current": each `saveCurrent`
  // caller adds one entry, the next completed write answers them all. A single
  // slot used to mean a second caller (close during a flush, a batch refresh)
  // silently replaced the first, which then waited out its 15 s timeout and
  // reported a failure for a save that had succeeded.
  const saveWaitersRef = useRef(
    new Set<{ resolve: (ok: boolean) => void; timer: ReturnType<typeof setTimeout> }>()
  );
  // A `requestSave` is out with the extension and not yet answered.
  const saveRequestedRef = useRef(false);
  // Counts `handleSave` calls: lets a write tell whether a newer save has
  // been queued behind it.
  const saveSeqRef = useRef(0);

  // Unmount only (the effect above re-runs whenever `dispatch` changes, and a
  // waiter must survive a re-render): nobody will answer the waiters once the
  // iframe is gone. Resolve them as failed (and stop their timers) rather than
  // leaving 15 s timeouts to fire notices into the next view.
  useEffect(
    () => () => {
      for (const waiter of saveWaitersRef.current) {
        clearTimeout(waiter.timer);
        waiter.resolve(false);
      }
      saveWaitersRef.current.clear();
    },
    []
  );

  /**
   * Resolve every waiter with `ok` and stop their timers — but only once the
   * write queue has drained: a waiter stands for "the bytes the extension
   * handed over are on disk", and a save queued behind this one still has
   * bytes outstanding. The last write in the chain is the one that settles.
   */
  const settleSaveWaiters = useCallback((ok: boolean) => {
    if (saveInFlightRef.current) return;
    for (const waiter of saveWaitersRef.current) {
      clearTimeout(waiter.timer);
      waiter.resolve(ok);
    }
    saveWaitersRef.current.clear();
  }, []);

  const handleSave = useCallback(
    async (content: string, revision?: number): Promise<boolean> => {
      if (readOnly) {
        notifyApp(
          t('extensionSaveError', { message: t('readOnlyLocation') })
        );
        return false;
      }
      setSaving(true);
      const mySeq = ++saveSeqRef.current;
      const write = async (): Promise<boolean> => {
        try {
          await ipcApi.writeFileWithRevision(filePath, content);
          lastWrittenContentRef.current = content;
          // The tab may be unmounted later by the iframe mount policy and
          // rebuilt from this cache; keep it at the bytes now on disk (also
          // when the ack is stale — the write itself still landed).
          markTabSavedContent(tabId, content);
          postToExtension({ type: 'savingFile', path: filePath, revision });
          const ackCurrent = isSaveAckCurrent(revision, latestRevisionRef.current);
          dispatch(
            setFileEditState(tabId, {
              // An older write still completed successfully, but it must not
              // clear dirty for edits reported while that write was pending.
              ...(ackCurrent ? { dirty: false } : {}),
              saving: false,
            })
          );
          // A save queued behind this one carries the newer bytes, so an
          // "outdated" report here would only be noise about a state that is
          // about to be fixed; the last write in the chain reports.
          if (!ackCurrent && saveSeqRef.current === mySeq) {
            // The bytes on disk are already outdated. Report the save as failed
            // so a close or window flush cannot discard the newer editor state.
            notifyApp(
              t('extensionSaveError', { message: t('extensionSaveOutdated') })
            );
          }
          return ackCurrent;
        } catch (e) {
          dispatch(
            setFileEditState(tabId, {
              dirty: true,
              saving: false,
            })
          );
          notifyApp(
            t('extensionSaveError', {
              message: e instanceof Error ? e.message : String(e),
            })
          );
          return false;
        }
      };
      // Serialize writes: the previous write's outcome is not this one's, so
      // chain after it whether it resolved or rejected.
      const previous = saveInFlightRef.current;
      const next = previous ? previous.then(write, write) : write();
      saveInFlightRef.current = next;
      try {
        return await next;
      } finally {
        if (saveInFlightRef.current === next) {
          saveInFlightRef.current = null;
          setSaving(false);
        }
      }
    },
    [dispatch, filePath, postToExtension, readOnly, tabId, t, markTabSavedContent]
  );

  // §unsaved-close — waiters for the in-flight `requestSave` round-trip. Added
  // by `saveCurrent`, resolved by the `parentSaveDocument` case in onMessage
  // once the extension hands back its latest content and `handleSave` writes
  // it. Waiters + timeout, without a second message listener.

  // Ask the extension to save its current document and wait for the write to
  // land. Exposed to `requestCloseCurrent` (in the context provider, where
  // closeView/setActiveView live) via the registered ref. Returns false on
  // read-only, timeout (15s — covers large-file writes + revision backup), or
  // write failure; the caller then keeps the view open.
  const saveCurrent = useCallback(async (): Promise<boolean> => {
    if (loadFailed) {
      notifyApp(t('extensionSaveError', { message: t('extLoadFailed') }));
      return false;
    }
    if (readOnly) {
      notifyApp(
        t('extensionSaveError', { message: t('readOnlyLocation') })
      );
      return false;
    }
    return new Promise<boolean>((resolve) => {
      const waiter = {
        resolve,
        timer: setTimeout(() => {
          saveWaitersRef.current.delete(waiter);
          if (saveWaitersRef.current.size === 0) {
            // Nothing else is waiting: the outstanding request is dead too.
            saveRequestedRef.current = false;
          }
          // This host owns the failure notice; the close provider only
          // restores focus for a registered handler that returned false.
          notifyApp(
            t('extensionSaveError', { message: t('extensionSaveTimeout') })
          );
          resolve(false);
        }, 15000),
      };
      saveWaitersRef.current.add(waiter);
      // If a save is already in flight or already requested (toolbar Save
      // clicked a moment ago, or another close caller), don't fire a second
      // requestSave — the pending parentSaveDocument will answer this waiter
      // too. Otherwise ask the extension to save.
      if (!saveInFlightRef.current && !saveRequestedRef.current) {
        saveRequestedRef.current = true;
        postToExtension({ type: 'requestSave', path: filePath });
      }
    });
  }, [postToExtension, filePath, loadFailed, readOnly, t]);

  // Register this tab's saveCurrent into the context so closeTab(tabId) can
  // trigger a save before closing. Keyed by tab id; cleared on unmount.
  useEffect(() => {
    registerSaveCurrent(tabId, saveCurrent);
    return () => {
      registerSaveCurrent(tabId, null);
    };
  }, [registerSaveCurrent, saveCurrent, tabId]);

  // Rename the open file: rename on disk, then reopen under the new path so the
  // editor, toolbar title, and subsequent saves all use it. Blocked while dirty
  // (reopening reloads from disk, which would drop unsaved edits). Both the
  // refusal and a failed rename are notices on the same channel as the save
  // failures: this host owns them, not a blocking alert.
  const handleRename = useCallback(
    async (rawName: string) => {
      setRenameOpen(false);
      const newName = rawName.trim();
      if (!newName || newName === basename(filePath)) return;
      if (dirty) {
        notifyApp(t('saveBeforeRename'), 'warning');
        return;
      }
      const sep = Math.max(
        filePath.lastIndexOf('/'),
        filePath.lastIndexOf('\\')
      );
      const dir = filePath.slice(0, sep);
      const sepChar = sep >= 0 ? filePath[sep] : '/';
      const newPath = `${dir}${sepChar}${newName}`;
      try {
        await ipcApi.rename(filePath, newPath);
        // This tab still points at the OLD path. Close it before opening the
        // renamed file: a surviving stale tab leaves two tabs for one document
        // and its next save would hit the main process's ENOENT guard
        // (writeFileWithRevision refuses to recreate a vanished path) instead
        // of doing anything useful. Dirty was rejected above, so the close
        // path normally takes the no-confirm branch.
        await closeTab(tabId);
        const dot = newName.lastIndexOf('.');
        const entry: DirEntry = {
          name: newName,
          path: newPath,
          isDirectory: false,
          isFile: true,
          size: 0,
          modified: new Date().toISOString(),
          extension: dot > 0 ? newName.slice(dot + 1).toLowerCase() : '',
        };
        await openWithExtension(entry, manifest);
        await refresh().catch(() => undefined);
        refreshTree(dir);
      } catch (e) {
        notifyApp(t('operationFailed', { message: errorMessage(e) }));
      }
    },
    [closeTab, dirty, filePath, manifest, openWithExtension, refresh, refreshTree, tabId, t]
  );

  // A file (or folder) was dropped into the editor. For images we embed the
  // ORIGINAL file bytes (so the inserted cell shows the full-resolution
  // image, like the excalidraw extension). For everything else we use the
  // 256x256 thumbnail pipeline. Folders use the folder-thumbnail pipeline
  // (`<dir>/.whale/wst.jpg`).
  //
  // `requestId` (when the extension sends one) is registered before the async
  // pipeline starts and echoed on the reply, so an editor with several drops
  // in flight can tell which reply belongs to which drop. A duplicate id is
  // refused, and a request that expired while its thumbnail was being built
  // produces no reply at all instead of an uncorrelatable one.
  const handleRequestFileEmbed = useCallback(
    async (p: string, isDirectory: boolean, requestId?: string) => {
      const pending = embedRequestsRef.current;
      if (requestId && pending && !pending.begin(requestId, p)) {
        console.warn(
          '[ExtensionHost] duplicate fileEmbed request id ignored:',
          requestId
        );
        return;
      }
      const name = basename(p);
      const isImage = !isDirectory && isImageFile(name);
      let imageDataUrl: string | null;
      try {
        if (isDirectory) {
          imageDataUrl = await ipcApi.loadFolderThumbnail(p);
        } else if (isImage) {
          // Image: embed the original file bytes (base64) instead of a
          // thumbnail. Main reads and encodes the file so the IPC payload is
          // one string. The MIME type still comes from the filename extension.
          imageDataUrl = await readImageFileAsDataUrl(p);
        } else {
          // Cached thumbnail, else generate it and load it — one IPC.
          imageDataUrl = await ipcApi.getThumbnail(p);
        }
      } catch (err) {
        console.warn('[extHost] embed gen failed, using generic icon:', err);
        imageDataUrl = null;
      }
      if (requestId && pending) {
        // Expired while generating: the editor already timed the id out, so a
        // reply now would be treated as uncorrelated. Drop it quietly.
        if (!pending.has(requestId)) return;
        pending.settle(requestId);
      }
      postToExtension({
        type: 'fileEmbed',
        path: p,
        name,
        thumbnailDataUrl: imageDataUrl ?? genericFileIcon(name),
        ...(requestId ? { requestId } : {}),
      });
    },
    [postToExtension]
  );

  // Forward directory-tree drags (dispatched as window CustomEvents) into the
  // iframe so the editor knows the dragged file's path on drop.
  useEffect(() => {
    const onStart = (e: Event) => {
      const detail = (e as CustomEvent<{
        path: string;
        name: string;
        isDirectory?: boolean;
      }>).detail;
      if (!detail) return;
      const isDirectory = !!detail.isDirectory;
      postToExtension({
        type: 'externalDrag',
        active: true,
        path: detail.path,
        name: detail.name,
        isImage: !isDirectory && isImageFile(detail.name),
        isDirectory,
      });
    };
    const onEnd = () => postToExtension({ type: 'externalDrag', active: false });
    window.addEventListener('whale:extdrag-start', onStart);
    window.addEventListener('whale:extdrag-end', onEnd);
    return () => {
      window.removeEventListener('whale:extdrag-start', onStart);
      window.removeEventListener('whale:extdrag-end', onEnd);
    };
  }, [postToExtension]);

  // Catch-all dragend listener. The previous design relied on a custom
  // `whale:extdrag-end` event from DirectoryTree, but DirectoryTree never
  // dispatches it (starting a native OS drag fires the source's HTML5
  // dragend immediately, which is what we listen to here). Without this,
  // any drop that lands outside the iframe's overlay — on the toolbar, on
  // the wrapper's edge, on the sidebar — never tells the iframe to clear
  // its overlay, and the orange dashed box stays for the full 15 s safety
  // timer. Listening at window catches dragend from ANY source element in
  // the main renderer (toolbar rows, sidebar entries, breadcrumb, etc.) and
  // forwards a single "release" signal to the iframe. The iframe's own
  // fileEmbed handler runs in parallel if the drop actually landed on the
  // overlay — that path still inserts the cell correctly because we don't
  // clear `externalDragRef` on this signal (see app.tsx externalDrag
  // listener for the "stale ref is harmless" reasoning).
  useEffect(() => {
    const onDragEnd = () => {
      postToExtension({ type: 'externalDrag', active: false });
    };
    window.addEventListener('dragend', onDragEnd);
    return () => window.removeEventListener('dragend', onDragEnd);
  }, [postToExtension]);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const iframe = iframeRef.current;
      if (!iframe) return;
      if (event.source !== iframe.contentWindow) return;
      // The source check is not enough on its own: a frame can navigate itself
      // (to the web, say) and keeps its WindowProxy, so `event.source` still
      // matches. Only the extension's own origin may speak for it.
      if (event.origin !== extensionOrigin(manifest.id)) return;
      if (!isValidEnvelope<ExtensionMessage>(event.data, 'extension')) return;

      const msg = event.data.message;
      // docs/07 §9: the `request*` RPC cases are delegated to
      // `handleRpc` (extension-host/rpc-cases.ts); only component-state
      // cases stay in this switch.
      if (handleRpc(msg)) return;
      switch (msg.type) {
        case 'ready':
          setReady(true);
          setLoadFailed(false);
          break;
        case 'parentSaveDocument':
          // Payload guard: the envelope only proves `type` is known (see
          // `isValidEnvelope`), so a malformed extension message must not reach
          // the save path with a non-string body.
          if (typeof msg.content !== 'string') {
            notifyApp(t('extensionRuntimeError', { message: 'invalid save payload' }));
            break;
          }
          // The editor's revision at save time is authoritative. The host may
          // not have seen every intermediate revision (dirty reports are
          // edge-triggered now); comparing the ack against a stale value would
          // report a successfully written save as outdated.
          if (
            typeof msg.revision === 'number' &&
            (latestRevisionRef.current === undefined ||
              msg.revision > latestRevisionRef.current)
          ) {
            latestRevisionRef.current = msg.revision;
          }
          saveRequestedRef.current = false;
          handleSave(msg.content, msg.revision)
            // Every waiter asked for the same thing — "the document on disk
            // is current" — so one completed write answers them all.
            .then(settleSaveWaiters, () => settleSaveWaiters(false));
          break;
        case 'requestFileEmbed':
          if (typeof msg.path !== 'string' || !msg.path) break;
          handleRequestFileEmbed(
            msg.path,
            !!msg.isDirectory,
            typeof msg.requestId === 'string' && msg.requestId
              ? msg.requestId
              : undefined
          ).catch(() => undefined);
          break;
        case 'requestFile': {
          // Extension (e.g. image-viewer) wants to navigate to a sibling file.
          // Hand it to the view panel, which opens the sibling as its own tab
          // (or focuses an existing one); this iframe stays where it is.
          // Ignore if the host didn't supply a handler (siblings API is opt-in).
          if (typeof msg.path !== 'string' || !msg.path || !onRequestFile) break;
          // Correlation: only navigate to a path this host actually published
          // in `siblings`. A late request built from a stale list (directory
          // changed, or the file was filtered out) used to open an unrelated
          // file; drop it and say so.
          const published = publishedSiblingsRef.current;
          if (published && !published.includes(msg.path)) {
            console.warn(
              '[ExtensionHost] requestFile outside the published sibling list ignored:',
              msg.path
            );
            break;
          }
          // A replayed message (double click, retried postMessage) must not
          // open the same tab twice; ids are only remembered for a short
          // window, but a navigation request is answered immediately.
          if (typeof msg.requestId === 'string' && msg.requestId) {
            const handled = handledFileRequestsRef.current;
            if (handled.has(msg.requestId)) break;
            handled.add(msg.requestId);
            if (handled.size > MAX_TRACKED_FILE_REQUESTS) {
              const oldest = handled.values().next().value;
              if (oldest !== undefined) handled.delete(oldest);
            }
          }
          onRequestFile(msg.path);
          break;
        }
        case 'contentChangedInEditor':
          if (typeof msg.dirty !== 'boolean') break;
          if (typeof msg.revision === 'number') {
            latestRevisionRef.current = msg.revision;
          }
          // Editors also post revision snapshots while a save is in flight;
          // only an actual flag change needs a Redux dispatch (and the re-render
          // it causes for this host and the tab bar).
          if (msg.dirty !== dirtyRef.current) {
            dirtyRef.current = msg.dirty;
            dispatch(setFileEditState(tabId, { dirty: msg.dirty }));
          }
          break;
        case 'openLinkExternally':
          if (typeof msg.url !== 'string' || !msg.url) break;
          if (
            msg.url.startsWith('http://') ||
            msg.url.startsWith('https://')
          ) {
            window.open(msg.url, '_blank');
          } else {
            // Main converts `file://` links to a path and refuses anything
            // outside a configured location; log the refusal instead of
            // hiding it (a drawio link that does nothing is otherwise opaque).
            ipcApi.openNative(msg.url).catch((err: unknown) => {
              console.error('[ExtensionHost] failed to open link:', err);
            });
          }
          break;
        case 'error': {
          // An extension that fails to load/render used to leave only a console
          // line, which the user never sees (blank iframe). Surface it through
          // the app notice host, the same channel the save failures use.
          const detail =
            typeof msg.message === 'string' && msg.message.trim()
              ? msg.message
              : 'unknown error';
          console.error('[ExtensionHost] extension error:', detail);
          if (msg.fatal) {
            setReady(false);
            setLoadFailed(true);
          }
          notifyApp(t('extensionRuntimeError', { message: detail }));
          break;
        }
        default:
          break;
      }
    }

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [
    dispatch,
    filePath,
    handleSave,
    handleRequestFileEmbed,
    settleSaveWaiters,
    // `requestFile` is delivered through this callback; omitting it kept the
    // effect bound to the first render's closure (stale `entries`), so
    // navigating to a sibling silently did nothing after a directory change.
    onRequestFile,
    postToExtension,
    handleRpc,
    // editState is keyed by tab id now — a stale tabId would write this tab's
    // dirty flag onto another tab (same file, different extension).
    tabId,
    // `notifyApp` messages for save/runtime errors are translated here.
    t,
    // The origin every inbound message must carry.
    manifest.id,
  ]);

  const title = manifest.name;
  const fileName = filePath.substring(
    Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\')) + 1
  );

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <Toolbar
        variant="dense"
        sx={{
          minHeight: 40,
          borderBottom: 1,
          borderColor: 'divider',
          gap: 1,
        }}
      >
        <Box
          sx={{
            width: 12,
            height: 12,
            borderRadius: '50%',
            backgroundColor: manifest.color,
            flexShrink: 0,
          }}
        />
        <Typography variant="subtitle2" noWrap sx={{ flexShrink: 0 }}>
          {title}
        </Typography>
        <Typography
          variant="body2"
          color="text.secondary"
          noWrap
          sx={{ flex: 1, minWidth: 0 }}
        >
          {fileName}
        </Typography>
        {manifest.type === 'editor' && (
          <>
            <Tooltip title={t('revisionHistory')}>
              <span>
                <IconButton
                  size="small"
                  onClick={onRequestRevisionHistory}
                  disabled={readOnly}
                >
                  <HistoryIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip title={t('save')}>
              <span>
                <IconButton
                  size="small"
                  onClick={() =>
                    postToExtension({ type: 'requestSave', path: filePath })
                  }
                  // For drawio, drop `!dirty` from the disabled predicate:
                  // drawio's `editor.modified` only flips to true after a
                  // change AND the 1.5s autosave timer fires, so a freshly
                  // opened (unmodified) file is permanently "not dirty" and
                  // the button would be unpressable. `getXml` forces drawio
                  // to emit XML on demand, so saving an unmodified file is
                  // a no-op write, not an error. The local `dirty` indicator
                  // (the dot in the close button) still works because the
                  // bridge posts `contentChangedInEditor` on autosave.
                  disabled={readOnly || saving || !ready || loadFailed}
                >
                  {saving ? (
                    <CircularProgress size={18} />
                  ) : (
                    <SaveIcon fontSize="small" />
                  )}
                </IconButton>
              </span>
            </Tooltip>
          </>
        )}
        <Tooltip title={t('rename')}>
          <span>
            <IconButton
              size="small"
              data-testid="extension-rename"
              onClick={() => setRenameOpen(true)}
              disabled={readOnly}
            >
              <DriveFileRenameOutlineIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title={t('close')}>
          <IconButton
            size="small"
            data-testid="extension-close"
            onClick={() => {
              void requestCloseCurrent();
            }}
          >
            <CloseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Toolbar>
      <Box
        sx={{ flex: 1, minHeight: 0, position: 'relative' }}
        // Wrapper-level drop guard: drops that land on the gap between the
        // toolbar and the iframe (or any pixel the iframe doesn't paint
        // over) would otherwise show Chromium's "no-drop" cursor and, worse,
        // fall through to the browser's default file-open navigation.
        // preventDefault on dragover+drop makes the wrapper a valid drop
        // target; the actual drop logic lives inside the extension's own
        // overlay (drawio-editor/app.tsx / excalidraw-editor/app.tsx) which
        // is positioned with `inset: 0` over the iframe.
        onDragOver={(e) => {
          e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
        }}
      >
        <iframe
          key={retryKey}
          ref={iframeRef}
          title={title}
          src={`whale-extension://${manifest.id}/${manifest.entryPoint}`}
          // Fullscreen plumbing. The legacy `allowFullScreen` boolean attribute
          // is intentionally NOT set: modern Chromium (89+) considers
          // Permissions-Policy `allow="fullscreen"` authoritative and prints
          // a dev warning when both are present (`Allow attribute will take
          // precedence over 'allowfullscreen'`). The `allow` token alone is
          // what unlocks image-viewer's F-key programmatic fullscreen call.
          // Note: `allow-fullscreen` is NOT a valid sandbox token (the HTML
          // sandbox grammar only lists the
          // allow-{downloads,forms,modals,orientation-lock,pointer-lock,
          // popups,popups-to-escape-sandbox,presentation,same-origin,
          // scripts,top-navigation,…} tokens). Including it makes Chromium
          // log `Error while parsing the 'sandbox' attribute: 'allow-fullscreen'
          // is an invalid sandbox flag.` and silently drop the whole
          // sandbox attribute — which would break scripts + same-origin
          // for every extension. Sandbox must stay clean.
          allow="fullscreen"
          sandbox="allow-same-origin allow-scripts allow-modals allow-downloads"
          style={{
            width: '100%',
            height: '100%',
            border: 'none',
          }}
        />
        {/* Boot-state overlay: spinner while the extension loads; retry-able
            failure when it never posts `ready` (crash / CSP block / protocol
            error). Removed once ready so it never intercepts interaction. */}
        {!ready ? (
          <Box
            sx={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 1.5,
              bgcolor: 'background.default',
            }}
          >
            {loadFailed ? (
              <>
                <ErrorOutlineIcon color="error" />
                <Typography variant="body2" color="text.secondary">
                  {t('extLoadFailed')}
                </Typography>
                <Button
                  size="small"
                  variant="outlined"
                  onClick={retryExtensionLoad}
                >
                  {t('extRetry')}
                </Button>
              </>
            ) : (
              <CircularProgress size={28} />
            )}
          </Box>
        ) : null}
      </Box>
      <PromptDialog
        open={renameOpen}
        title={t('rename')}
        label={t('name')}
        defaultValue={fileName}
        onConfirm={handleRename}
        onClose={() => setRenameOpen(false)}
      />
    </Box>
  );
}
