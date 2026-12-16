/**
 * Headers of every `whale-file://` answer (on top of the Range math that
 * `protocol-range.ts` adds).
 *
 * The protocol exists to feed `<img>` / `<video>` / `fetch()` from the app
 * shell, never to be a page — but the renderer CSP should not be the only
 * thing keeping an HTML or SVG file that happens to sit in a location from
 * running as a document under the app's own scheme (a future `<iframe>`, a
 * `location = …`, a stray `window.open`). Two independent guards:
 *
 *  - `X-Content-Type-Options: nosniff` on every answer. An image or video
 *    whose extension is missing or unusual still displays: Chromium only
 *    blocks a nosniff media load whose type is `text/html` / `text/plain` /
 *    `text/json` / `application/json`, and `mimeForPath` labels those by
 *    extension, so `application/octet-stream` keeps being sniffed into a
 *    picture. What nosniff does stop is a text type being promoted to a
 *    scriptable document by content sniffing.
 *
 *  - a `sandbox` Content-Security-Policy on every answer. The header only
 *    applies when the response is loaded as a document (subresource loads
 *    ignore it); then the document is originless, script-free and form-free
 *    whatever the file contains. `style-src` stays permissive so a plain HTML
 *    file someone inspects this way still lays out.
 *
 * Kept free of Electron imports so the policy is unit-testable.
 */

/** `Cache-Control` for file bytes: the path identifies the content, so the
 *  renderer may cache, but a changed file (same path, new bytes) must be
 *  revalidated instead of served stale from the memory cache. */
const FILE_CACHE_CONTROL = 'no-cache';

/** Document policy for an answer that must never act as a page. */
export const WHALE_FILE_DOCUMENT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/**
 * Builds the base headers the `whale-file` handler hands to
 * `createFileRangeResponse` (which adds `Accept-Ranges` / `Content-Range` /
 * `Content-Length`).
 */
export function whaleFileResponseHeaders(mime: string): Headers {
  return new Headers({
    'Content-Type': mime,
    'Cache-Control': FILE_CACHE_CONTROL,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': WHALE_FILE_DOCUMENT_CSP,
  });
}
