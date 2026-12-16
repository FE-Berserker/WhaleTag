/**
 * Sub-frame navigation guard for the main window.
 *
 * The shell's only sub-frames are the built-in extension iframes
 * (`whale-extension://<extId>/…`). Sandboxing cannot stop a frame from
 * navigating *itself*, and a frame's WindowProxy survives a navigation — so an
 * extension that redirects itself to a remote page keeps the very object the
 * host compares `event.source` against. The host therefore also checks the
 * message origin (ExtensionHost), and this guard is the main-process half:
 * a sub-frame may only move within the schemes CSP `frame-src` already allows.
 *
 * Keeping the decision in a pure function is what makes it testable without a
 * BrowserWindow.
 */

/** Schemes a sub-frame may navigate to. Mirrors the renderer CSP `frame-src`
 *  (`'self' blob: whale-extension://*`); `'self'` is covered by the
 *  whale-extension scheme for frames and is never a legal target for a
 *  sub-frame of the app shell. `about:` is listed for the blank frames a
 *  browsing context passes through while loading. */
const SUBFRAME_SCHEMES = new Set(['about:', 'blob:', 'whale-extension:']);

/** True when a sub-frame may navigate to `nextUrl`. Anything that fails to
 *  parse is refused. */
export function isAllowedSubframeNavigation(nextUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(nextUrl);
  } catch {
    return false;
  }
  return SUBFRAME_SCHEMES.has(parsed.protocol);
}

/** Wire `will-frame-navigate` on `webContents`. The main frame is left to the
 *  existing `will-navigate` handler (which also fires first for it). */
export function installFrameNavigationGuard(
  webContents: Pick<Electron.WebContents, 'on'>
): void {
  // Electron passes a single argument: the Event, carrying the navigation
  // params (`isMainFrame`, `url`, `frame`) and `preventDefault`.
  webContents.on('will-frame-navigate', (details) => {
    if (details.isMainFrame) return;
    if (!isAllowedSubframeNavigation(details.url)) {
      details.preventDefault();
    }
  });
}
