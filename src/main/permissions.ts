import path from 'path';
import { fileURLToPath } from 'url';
import type { WebContents } from 'electron';
import { DEV_SERVER_ORIGIN } from '../shared/shell-csp';
import { parseExtensionUrl } from './protocol/whale-extension-url';

/**
 * The renderer's permission policy (docs/13 §12): Whale is an offline file
 * manager, so every permission is denied unless a request provably comes from
 * a frame this app shipped. Pure — the Electron objects (`session`, the
 * window) are wired in by main.ts's `configurePermissions`; only the
 * `WebContents` type is referenced here.
 */

export interface ApplicationPermissionDetails {
  isMainFrame: boolean;
  requestingUrl?: string;
  embeddingOrigin?: string;
}

/**
 * The one capability each extension iframe is granted, keyed by permission.
 * Do not broaden this to a scheme check: the exact bundled document/origin
 * and its containing main-window webContents are both part of the trust
 * decision.
 */
export const EXTENSION_PERMISSION_FRAMES: Readonly<Record<string, string>> = {
  // JSON viewer has a navigator.clipboard fast path (with a legacy fallback).
  'clipboard-sanitized-write': 'json-viewer',
  // Image viewer's F-key calls documentElement.requestFullscreen().
  fullscreen: 'image-viewer',
};

export function isDevelopmentBuild(): boolean {
  return process.env.NODE_ENV === 'development';
}

/** The app shell document: the webpack dev-server page, or the packaged one. */
export function isApplicationUrl(rawUrl: string, development: boolean): boolean {
  try {
    const url = new URL(rawUrl);
    if (development) return url.origin === DEV_SERVER_ORIGIN;
    return (
      url.protocol === 'file:' &&
      // `src/main` and the bundled `dist/main` have the renderer as a sibling
      // folder, so the same relative lookup holds in tests and in the build.
      fileURLToPath(url) ===
        path.resolve(__dirname, '..', 'renderer', 'index.html')
    );
  } catch {
    return false;
  }
}

export function isApplicationOrigin(origin: string, development: boolean): boolean {
  if (!development) return origin === 'file://';
  try {
    return new URL(origin).origin === DEV_SERVER_ORIGIN;
  } catch {
    return false;
  }
}

function extensionDocumentId(rawUrl: string): string | null {
  const url = parseExtensionUrl(rawUrl);
  return url?.pathname === '/index.html' ? url.hostname : null;
}

function extensionOriginId(origin: string): string | null {
  const url = parseExtensionUrl(origin);
  return url && (url.pathname === '' || url.pathname === '/')
    ? url.hostname
    : null;
}

function isAllowedApplicationFrame(
  permission: string,
  requestingOrigin: string,
  details: ApplicationPermissionDetails,
  development: boolean
): boolean {
  if (
    permission !== 'clipboard-sanitized-write' &&
    permission !== 'fullscreen'
  ) {
    return false;
  }
  // A cross-origin extension check must still be embedded in our app shell.
  if (
    details.embeddingOrigin !== undefined &&
    !isApplicationOrigin(details.embeddingOrigin, development)
  ) {
    return false;
  }

  if (details.isMainFrame) {
    // The app shell needs clipboard writes, but not programmatic fullscreen
    // (the native View menu owns that). All other main-frame permissions deny.
    if (permission !== 'clipboard-sanitized-write') return false;
    return details.requestingUrl
      ? isApplicationUrl(details.requestingUrl, development)
      : isApplicationOrigin(requestingOrigin, development);
  }

  // Extension iframes get only the capability their current code uses.
  const expectedId = EXTENSION_PERMISSION_FRAMES[permission];
  const actualId = details.requestingUrl
    ? extensionDocumentId(details.requestingUrl)
    : extensionOriginId(requestingOrigin);
  return actualId === expectedId;
}

/**
 * Create both Electron permission callbacks around one fail-closed policy.
 * Same-webContents is required because iframe requests share the main window's
 * webContents; origin alone must never grant a different window or webview.
 */
export function createApplicationPermissionHandlers(
  getMainWebContents: () => WebContents | null,
  development = isDevelopmentBuild()
): {
  request: (
    webContents: WebContents,
    permission: string,
    callback: (permissionGranted: boolean) => void,
    details: ApplicationPermissionDetails
  ) => void;
  check: (
    webContents: WebContents | null,
    permission: string,
    requestingOrigin: string,
    details: ApplicationPermissionDetails
  ) => boolean;
} {
  const allow = (
    webContents: WebContents | null,
    permission: string,
    requestingOrigin: string,
    details: ApplicationPermissionDetails
  ): boolean => {
    try {
      const mainWebContents = getMainWebContents();
      if (
        !webContents ||
        webContents !== mainWebContents ||
        webContents.isDestroyed() ||
        !isApplicationUrl(webContents.getURL(), development)
      ) {
        return false;
      }
      return isAllowedApplicationFrame(
        permission,
        requestingOrigin,
        details,
        development
      );
    } catch {
      // A disappearing webContents or malformed URL is always a denial.
      return false;
    }
  };

  return {
    request: (webContents, permission, callback, details) => {
      callback(allow(webContents, permission, '', details));
    },
    check: (webContents, permission, requestingOrigin, details) =>
      allow(webContents, permission, requestingOrigin, details),
  };
}
