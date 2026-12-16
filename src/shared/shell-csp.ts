/**
 * Content-Security-Policy of the app shell — the renderer document.
 *
 * One source for both delivery channels: the `<meta>` webpack bakes into
 * `dist/renderer/index.html` (`.erb/configs/webpack.config.renderer.*.ts`) and
 * the response header main.ts puts on every non-extension response
 * (`configureCsp`). The browser enforces the *intersection* of the two, so two
 * hand-maintained copies silently meant "whichever was edited last": the meta
 * had fallen behind the header (no `whale-file:` media, no `worker-src`, no
 * `object-src`, no `base-uri`) and was the effective policy in production.
 *
 * Kept free of Node/DOM imports so the build configs and the main process can
 * both load it. `frame-ancestors` is deliberately absent: a meta policy cannot
 * deliver it (the browser ignores it and logs an error on every load).
 */

/** Origin of the webpack dev server (also `DEV_SERVER_URL` in main.ts). */
export const DEV_SERVER_ORIGIN = 'http://localhost:4002';

export interface ShellCspOptions {
  /** True for the webpack-dev-server build: HMR needs `'unsafe-eval'` and a
   *  localhost websocket. */
  development: boolean;
}

/** The policy as a list of directive strings. */
export function buildShellCspDirectives(options: ShellCspOptions): readonly string[] {
  const dev = options.development;
  const wsOrigin = DEV_SERVER_ORIGIN.replace(/^http/, 'ws');
  return [
    "default-src 'self'",
    // Production: no 'unsafe-eval', no remote scripts. Styles stay
    // 'unsafe-inline' because MUI/emotion inject runtime styles.
    dev
      ? `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${DEV_SERVER_ORIGIN} whale-extension://*`
      : "script-src 'self' whale-extension://*",
    "style-src 'self' 'unsafe-inline' blob: whale-extension://*",
    // Map tiles (Mapique) are <img>s from OSM or a user-configured tile
    // server, hence remote http(s) image sources.
    "img-src 'self' data: blob: https: http: whale-extension://* whale-file://*",
    "media-src 'self' blob: whale-extension://* whale-file://*",
    "font-src 'self' data: blob: whale-extension://*",
    // No `data:` frames: nothing in the shell builds one, and a data: URL is
    // the one frame source that needs no network round-trip — dropping it
    // removes a way for injected markup to open a browsing context at all.
    "frame-src 'self' blob: whale-extension://*",
    dev
      ? `connect-src 'self' ${DEV_SERVER_ORIGIN} ${wsOrigin} whale-extension: whale-file: data: blob:`
      : "connect-src 'self' whale-extension: whale-file: data: blob:",
    "worker-src 'self' blob: whale-extension://*",
    // Nothing in the shell embeds a plugin document (the PDF viewer is an
    // extension iframe under `whale-extension://`, with its own policy), so
    // `<object>` / `<embed>` get no sources at all.
    "object-src 'none'",
    "base-uri 'self'",
  ];
}

/** The serialized header / meta value. */
export function buildShellCsp(options: ShellCspOptions): string {
  return buildShellCspDirectives(options).join('; ');
}
