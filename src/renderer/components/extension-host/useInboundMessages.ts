import { useEffect, type MutableRefObject, type RefObject } from 'react';
import type { useDispatch } from 'react-redux';
import type { TFunction } from 'i18next';
import {
  type ExtensionManifest,
  type ExtensionMessage,
  type HostMessage,
  extensionOrigin,
  isValidEnvelope,
} from '../../../shared/extension-types';
import { ipcApi } from '-/services/ipc-api';
import { notifyApp } from '-/services/app-notice';
import { setFileEditState } from '-/reducers/extensions';

/** Upper bound on remembered `requestFile` ids per tab. The set only exists to
 *  drop a replayed message, so a short window is plenty. */
const MAX_TRACKED_FILE_REQUESTS = 32;

export interface InboundMessageInputs {
  dispatch: ReturnType<typeof useDispatch>;
  t: TFunction;
  tabId: string;
  filePath: string;
  manifest: ExtensionManifest;
  iframeRef: RefObject<HTMLIFrameElement>;
  latestRevisionRef: MutableRefObject<number | undefined>;
  dirtyRef: MutableRefObject<boolean>;
  publishedSiblingsRef: MutableRefObject<string[] | null>;
  handledFileRequestsRef: MutableRefObject<Set<string>>;
  saveRequestedRef: MutableRefObject<boolean>;
  handleRpc: (message: ExtensionMessage) => boolean;
  handleSave: (content: string, revision?: number) => Promise<boolean>;
  handleRequestFileEmbed: (
    p: string,
    isDirectory: boolean,
    requestId?: string
  ) => Promise<void>;
  settleSaveWaiters: (ok: boolean) => void;
  onRequestFile?: (path: string) => void;
  postToExtension: (message: HostMessage) => void;
  setReady: (ready: boolean) => void;
  setLoadFailed: (failed: boolean) => void;
}

/**
 * The iframe to host `message` listener: verifies the frame and its origin,
 * hands the `request*` RPC cases to `handleRpc`, and owns every
 * component-state case (boot, save round-trip, embed requests, sibling
 * navigation, dirty reports, external links, extension errors).
 */
export function useInboundMessages({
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
}: InboundMessageInputs) {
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
          ).catch((error: unknown) => {
            // The editor is waiting for a reply it never gets. Log why, or a
            // drop that produced nothing is indistinguishable from a bug in
            // the editor.
            console.error('[ExtensionHost] file embed request failed:', msg.path, error);
          });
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
    // Refs and state setters owned by the host. They keep one identity for
    // the tab's lifetime, so listing them re-subscribes nothing — the same
    // held inside the old single component, where the rule recognised them
    // as `useRef` / `useState` results; across a hook boundary it cannot.
    dirtyRef,
    handledFileRequestsRef,
    iframeRef,
    latestRevisionRef,
    publishedSiblingsRef,
    saveRequestedRef,
    setLoadFailed,
    setReady,
  ]);
}
