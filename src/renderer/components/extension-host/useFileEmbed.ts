import { useCallback, useRef } from 'react';
import type { HostMessage } from '../../../shared/extension-types';
import { createPendingRequestRegistry } from '../../../shared/extension-requests';
import { ipcApi } from '-/services/ipc-api';
import { basename } from '-/services/path-util';
import { isImageFile } from '../../../shared/whale-meta';
import { readImageFileAsDataUrl } from './embed-media';

/** How long a dropped-file embed may stay unanswered before the host forgets
 *  the request. Thumbnail generation can take a few seconds for big files
 *  (folder thumbnails render a grid), so this is deliberately generous;
 *  expiring only means "a reply that finally arrives is no longer matched". */
const EMBED_REQUEST_TIMEOUT_MS = 60_000;

/** SVG data-URL "document" icon with the file extension, used when a dropped
 *  file has no real thumbnail (e.g. plain text). */
function genericFileIcon(name: string): string {
  const dot = name.lastIndexOf('.');
  // The extension is a slice of a user-controlled name: escaped, like any text.
  const ext = escapeXmlText(
    (dot >= 0 ? name.slice(dot + 1) : '').slice(0, 4).toUpperCase()
  );
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="150">` +
    `<rect x="1" y="1" width="118" height="148" rx="8" fill="#eef0f5" stroke="#9aa0b4"/>` +
    `<path d="M82 4 L116 38 L82 38 Z" fill="#c5cad8"/>` +
    `<text x="60" y="98" font-family="sans-serif" font-size="20" font-weight="600" ` +
    `fill="#5a6072" text-anchor="middle">${ext}</text></svg>`;
  return `data:image/svg+xml;base64,${base64Utf8(svg)}`;
}

function escapeXmlText(text: string): string {
  return text.replace(/[&<>]/g, (char) => `&#${char.charCodeAt(0)};`);
}

/**
 * `btoa` takes a Latin-1 string and throws on anything else. An extension
 * that is not Latin-1 — `资料.备份`, `notes.テスト` — made it throw, and the
 * error was swallowed further up: dropping such a file into an editor did
 * nothing at all, without a word.
 */
function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export interface FileEmbedInputs {
  postToExtension: (message: HostMessage) => void;
}

/**
 * Answers the `requestFileEmbed` messages of one extension iframe: the
 * pending-id registry (replies are correlated by the id the extension sent)
 * and the async thumbnail / original-bytes pipeline behind each reply.
 */
export function useFileEmbed({ postToExtension }: FileEmbedInputs) {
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

  return { embedRequestsRef, handleRequestFileEmbed };
}
