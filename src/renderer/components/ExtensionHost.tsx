import { useEffect, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Box } from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { ExtensionManifest } from '../../shared/extension-types';
import { useExtensionContext } from '-/hooks/ExtensionContextProvider';
import { useDirectoryUI } from '-/hooks/DirectoryContentContextProvider';
import { useDirectoryTreeRefresh } from '-/hooks/DirectoryTreeRefreshContextProvider';
import PromptDialog from '-/components/PromptDialog';
import { RootState } from '-/reducers';
import { clearFileEditState } from '-/reducers/extensions';
import { useExtensionBoot } from './extension-host/useExtensionBoot';
import { useHostEnvelopes } from './extension-host/useHostEnvelopes';
import { useExtensionSave } from './extension-host/useExtensionSave';
import { useExtensionRename } from './extension-host/useExtensionRename';
import { useFileEmbed } from './extension-host/useFileEmbed';
import { useExternalDragForward } from './extension-host/useExternalDragForward';
import { useInboundMessages } from './extension-host/useInboundMessages';
import ExtensionHostToolbar from './extension-host/ExtensionHostToolbar';
import ExtensionFrame from './extension-host/ExtensionFrame';

interface ExtensionHostProps {
  /** Identity of the tab hosting this view; used to key the per-tab save
   *  handler so `closeTab(tabId)` saves the right file. */
  tabId: string;
  manifest: ExtensionManifest;
  filePath: string;
  fileContent: string;
  encoding: 'utf8' | 'base64';
  readOnly: boolean;
  /** True while the provider's file read is still in flight. The host mounts
   *  immediately (cold iframe boot overlaps the read) but withholds the
   *  placeholder document until the real bytes arrive. */
  contentPending?: boolean;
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

export default function ExtensionHost({
  tabId,
  manifest,
  filePath,
  fileContent,
  encoding,
  readOnly,
  fileSize,
  contentPending,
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

  const {
    ready,
    setReady,
    loadFailed,
    setLoadFailed,
    retryKey,
    retryExtensionLoad,
  } = useExtensionBoot({
    latestRevisionRef,
    lastWrittenContentRef,
  });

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

  // The sibling list this host last published, so a late `requestFile` can be
  // checked against what the extension was actually allowed to navigate to.
  const publishedSiblingsRef = useRef<string[] | null>(null);
  const handledFileRequestsRef = useRef<Set<string>>(new Set());
  // Bumped by the provider after a deliberate content replacement (revision
  // restore). Only a *change* forces the reload — an ordinary external edit
  // must never clobber a dirty buffer.
  const lastReloadTokenRef = useRef(reloadToken);

  const { postToExtension, handleRpc } = useHostEnvelopes({
    manifest,
    iframeRef,
    fileContentReadOnlyRef,
    latestRevisionRef,
    lastWrittenContentRef,
    publishedSiblingsRef,
    lastReloadTokenRef,
    ready,
    filePath,
    fileContent,
    encoding,
    fileSize,
    contentPending,
    reloadToken,
    readOnly,
    siblings,
    theme,
    locale,
  });

  const { embedRequestsRef, handleRequestFileEmbed } = useFileEmbed({
    postToExtension,
  });

  useEffect(() => {
    const handledFileRequests = handledFileRequestsRef.current;
    return () => {
      // Unmounting the host orphans any in-flight embed request: the iframe
      // that asked for it is gone, so the ids must not survive into a remount
      // (where they could swallow a fresh request's reply).
      // eslint-disable-next-line react-hooks/exhaustive-deps -- read when the cleanup runs, not captured at effect time: the registry is created lazily by the first embed request
      embedRequestsRef.current?.clear();
      handledFileRequests.clear();
      publishedSiblingsRef.current = null;
      dispatch(clearFileEditState(tabId));
    };
  }, [dispatch, embedRequestsRef, tabId]);

  const {
    saving,
    handleSave,
    settleSaveWaiters,
    saveRequestedRef,
  } = useExtensionSave({
    dispatch,
    t,
    tabId,
    filePath,
    readOnly,
    loadFailed,
    postToExtension,
    markTabSavedContent,
    registerSaveCurrent,
    latestRevisionRef,
    lastWrittenContentRef,
  });

  const { renameOpen, setRenameOpen, handleRename } = useExtensionRename({
    t,
    tabId,
    filePath,
    dirty,
    manifest,
    closeTab,
    openWithExtension,
    refresh,
    refreshTree,
  });

  useExternalDragForward({ postToExtension });

  useInboundMessages({
    dispatch,
    t,
    tabId,
    filePath,
    manifest,
    iframeRef,
    latestRevisionRef,
    dirtyRef,
    publishedSiblingsRef,
    handledFileRequestsRef,
    saveRequestedRef,
    handleRpc,
    handleSave,
    handleRequestFileEmbed,
    settleSaveWaiters,
    onRequestFile,
    postToExtension,
    setReady,
    setLoadFailed,
  });

  const title = manifest.name;
  const fileName = filePath.substring(
    Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\')) + 1
  );

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <ExtensionHostToolbar
        manifest={manifest}
        title={title}
        fileName={fileName}
        filePath={filePath}
        readOnly={readOnly}
        saving={saving}
        ready={ready}
        loadFailed={loadFailed}
        onRequestRevisionHistory={onRequestRevisionHistory}
        postToExtension={postToExtension}
        onRename={() => setRenameOpen(true)}
        onClose={requestCloseCurrent}
      />
      <ExtensionFrame
        iframeRef={iframeRef}
        retryKey={retryKey}
        manifest={manifest}
        title={title}
        ready={ready}
        loadFailed={loadFailed}
        onRetry={retryExtensionLoad}
      />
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
