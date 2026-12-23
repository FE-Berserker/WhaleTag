import { protocol } from 'electron';

/**
 * The custom schemes the app serves itself, with the privileges Chromium
 * must grant each. Both are "standard + secure" so the renderer sees a real
 * origin instead of an opaque one — without that, extension webapps (drawio,
* excalidraw, …) lose `document.cookie` and several other APIs, and the CSP
 * cannot name the scheme as a source.
 *
 * `whale-file` additionally gets `stream` + `supportFetchAPI` +
 * `corsEnabled`: the media lightbox streams multi-GB videos through it with
 * Range support and loads image bytes with `fetch()` (Blob + object URL).
 * Chromium refuses a cross-origin `fetch()` to a custom scheme unless
 * `corsEnabled` is set — without it the lightbox fails with "Failed to
 * fetch". The grant applies to every document that can issue a request, so
 * the CSP is the boundary: the shell's `connect-src` names `whale-file:`,
 * while the extensions' baseline policy does not (docs/13 §3). For
 * `whale-extension` `supportFetchAPI` is deliberately NOT set: in this
 * Electron build enabling it still yields "Failed to fetch" for the scheme's
 * resources, so it buys nothing and adds cross-cutting behavioral risk.
 * Extensions that need bytes from their bundled assets ask the host over
 * postMessage instead (`ext:getHeicWasm`); Excalidraw loads its fonts through
 * `FontFace` + `url()`, which works on the scheme (only the `fetch()` in its
 * SVG-export font inlining does not — known limitation, docs/07).
 *
 * `registerPrivilegedSchemes` MUST run before `app.whenReady()` resolves:
 * Electron inspects the privilege list exactly once, at startup (main.ts
 * calls it at module scope).
 */
export const PRIVILEGED_SCHEMES: Parameters<
  typeof protocol.registerSchemesAsPrivileged
>[0] = [
  {
    scheme: 'whale-extension',
    privileges: {
      standard: true,
      secure: true,
    },
  },
  {
    scheme: 'whale-file',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
];

export function registerPrivilegedSchemes(): void {
  protocol.registerSchemesAsPrivileged(PRIVILEGED_SCHEMES);
}
