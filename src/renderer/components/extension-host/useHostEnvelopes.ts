import {
  useCallback,
  useEffect,
  useMemo,
  type MutableRefObject,
  type RefObject,
} from 'react';
import {
  type ExtensionManifest,
  type HostMessage,
  extensionOrigin,
} from '../../../shared/extension-types';
import { parentDir } from '-/services/path-util';
import { createRpcHandler } from './rpc-cases';

export interface HostEnvelopeInputs {
  manifest: ExtensionManifest;
  iframeRef: RefObject<HTMLIFrameElement>;
  fileContentReadOnlyRef: MutableRefObject<boolean>;
  latestRevisionRef: MutableRefObject<number | undefined>;
  lastWrittenContentRef: MutableRefObject<string | null>;
  publishedSiblingsRef: MutableRefObject<string[] | null>;
  lastReloadTokenRef: MutableRefObject<number | undefined>;
  ready: boolean;
  filePath: string;
  fileContent: string;
  encoding: 'utf8' | 'base64';
  fileSize?: number;
  reloadToken?: number;
  readOnly: boolean;
  siblings?: string[];
  theme: 'light' | 'dark';
  locale: string;
}

/**
 * Host to iframe traffic: `postToExtension` (pinned to the extension origin)
 * plus every envelope the host pushes on its own - the document, the view
 * state (read-only, theme, locale) and the sibling list. Nothing but the
 * RPC replies is sent before the iframe posted `ready`.
 */
export function useHostEnvelopes({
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
  reloadToken,
  readOnly,
  siblings,
  theme,
  locale,
}: HostEnvelopeInputs) {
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
    // `iframeRef` is one `useRef` result for the tab's lifetime (see the deps
    // note at the bottom of `useInboundMessages`).
    [iframeRef, manifest.id]
  );

  // docs/07 §9: the `request* → reply` RPC cases live in
  // `extension-host/rpc-cases.ts` (one forwardRpc helper + reply
  // constructors); the `message` switch in `useInboundMessages.ts` keeps
  // only the component-state cases.
  const handleRpc = useMemo(() => createRpcHandler(postToExtension), [
    postToExtension,
  ]);

  useEffect(() => {
    latestRevisionRef.current = undefined;
    lastWrittenContentRef.current = null;
  }, [filePath, lastWrittenContentRef, latestRevisionRef]);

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
    fileContentReadOnlyRef,
    lastReloadTokenRef,
    lastWrittenContentRef,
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
  }, [ready, filePath, siblings, postToExtension, publishedSiblingsRef]);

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
  return { postToExtension, handleRpc };
}
