import http from 'node:http';
import { BrowserWindow, type WebContents } from 'electron';

import {
  loadMcpConfig,
  setMcpEnabled as persistEnabled,
  setMcpReadOnly as persistReadOnly,
  regenerateMcpToken as persistRegenerate,
} from './mcp-config';
import type { McpHttpCore } from './mcp-http';
import {
  bindApprovalTransport,
  denyAllPending,
  pendingApprovals,
  resolveApproval,
} from './mcp-approval';
import { isMcpApprovalWindow } from './mcp-approval-window';
import {
  dismissMcpApprovalNotification,
  isMcpApprovalNotificationSupported,
  presentMcpApprovalNotification,
} from './mcp-approval-notification';
import {
  bindLocationRequestTransport,
  completeLocationRequest,
  rejectAllLocationRequests,
} from './mcp-location-requests';
import { getWhaleAppVersion } from '../app-version';
import { logInfo } from '../log';
import type { McpStatus } from '../../shared/mcp-types';

/**
 * Electron-facing shell of the local MCP server (docs/21): lifecycle
 * (bootstrap / quit / settings toggles), the approval push channel and the
 * status snapshot. The protocol core — bearer auth, sessions, transport —
 * lives in the electron-free mcp-http.ts.
 *
 * Listens on 127.0.0.1 only, never exposed to the network. Opt-in (config
 * defaults to disabled + read-only), main-process owned config file.
 */

let httpServer: http.Server | null = null;
let core: McpHttpCore | null = null;
let boundPort: number | null = null;
let unwatchRoots: (() => void) | null = null;

function liveAppWindows(): BrowserWindow[] {
  return BrowserWindow.getAllWindows().filter(
    (win) => !win.isDestroyed() && !isMcpApprovalWindow(win)
  );
}

/** Only the full app window and the active dedicated approval window may ask. */
export function isMcpApprovalSender(sender: WebContents): boolean {
  const owner = BrowserWindow.fromWebContents(sender);
  if (!owner || owner.isDestroyed()) return false;
  return isMcpApprovalWindow(owner) || liveAppWindows().includes(owner);
}

async function doStartListening(): Promise<void> {
  if (httpServer) return;
  // Keep the SDK, schema validators and tool registry off the normal window
  // startup path. Load synchronously inside the serialized start so a settings
  // change cannot slip between reading config and constructing the listener.
  const { createMcpHttpCore } = require('./mcp-http') as typeof import('./mcp-http');
  const { registerMcpTools, watchRawRoots } = require('./mcp-tools') as typeof import('./mcp-tools');
  const config = loadMcpConfig();
  // Build the protocol core locally and only publish it once the listener is
  // actually bound: a failed bind (EACCES, exhausted ports) must not leave a
  // half-initialised core behind — a retry would otherwise leak it and the
  // status snapshot would claim sessions the server can't serve.
  const newCore = createMcpHttpCore({
    token: () => loadMcpConfig().token,
    registerTools: registerMcpTools,
    serverInfo: { name: 'whaletag', version: getWhaleAppVersion() },
    instructions:
      'WhaleTag is a local-first file manager with tag-based organization. ' +
      'Start with whale_roots to discover configured locations. Call ' +
      'whale_smart_tag_catalog before semantic tagging to learn canonical ' +
      'workflow, quadrant, rating, date, period and geo values. Metadata edits ' +
      '(tags, descriptions) are the preferred way to organize — they never touch ' +
      'user files. Moving, copying, zipping and creating files or folders runs ' +
      'without approval inside configured locations (nothing ever overwrites); ' +
      'deleting files and adding locations require explicit user approval in a ' +
      'desktop notification or the app window.',
  });
  try {
    const server = await new Promise<http.Server>((resolve, reject) => {
      const candidate = http.createServer((req, res) =>
        newCore.handler(req, res)
      );
      let settled = false;
      const fail = (error: unknown): void => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      const tryBind = (port: number): void => {
        candidate.once('error', (e: NodeJS.ErrnoException) => {
          if (e.code === 'EADDRINUSE' && port !== 0) {
            // Configured port taken — fall back to an ephemeral port rather
            // than failing to come up at all (the settings UI shows the real
            // endpoint, so clients are configured from what's displayed).
            tryBind(0);
            return;
          }
          fail(e);
        });
        candidate.listen(port, '127.0.0.1', () => {
          if (settled) return;
          settled = true;
          resolve(candidate);
        });
      };
      tryBind(config.port);
    });
    // Seeds from the current allowed roots, including any pushes made while
    // disabled. Install before the event loop can dispatch the first request.
    unwatchRoots = watchRawRoots();
    httpServer = server;
    core = newCore;
    boundPort = (server.address() as { port: number }).port;
    // A post-listen server error (rare) must not become an unhandled 'error'
    // event and take down the main process.
    server.on('error', (e) => {
      console.error('[mcp] server error:', e);
    });
    logInfo('mcp', `listening on http://127.0.0.1:${boundPort}/mcp`);
  } catch (error) {
    await newCore.close().catch(() => undefined);
    throw error;
  }
}

/**
 * Serialize startup: `initMcpServer()` and a settings toggle can both decide
 * to bring the listener up. Two concurrent binds would see `httpServer` null,
 * and the loser's EADDRINUSE would silently fall back to a second ephemeral
 * port — one listener leaked, status pointing at the other.
 */
let starting: Promise<void> | null = null;

function startListening(): Promise<void> {
  if (httpServer) return Promise.resolve();
  if (starting) return starting;
  starting = doStartListening().finally(() => {
    starting = null;
  });
  return starting;
}

export async function stopMcpServer(): Promise<void> {
  denyAllPending();
  rejectAllLocationRequests('MCP server stopped before WhaleTag confirmed the location');
  await core?.close().catch(() => undefined);
  unwatchRoots?.();
  unwatchRoots = null;
  core = null;
  const server = httpServer;
  // Flip the observable state before awaiting the close callback so
  // getMcpStatus() reports "stopped" immediately.
  httpServer = null;
  boundPort = null;
  if (!server) return;
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    // A connected MCP client keeps its HTTP socket alive; server.close()
    // alone waits for every socket to drain, which would hang a settings
    // toggle (and before-quit) for as long as the client stays connected.
    server.closeAllConnections();
  });
}

export function getMcpStatus(): McpStatus {
  const config = loadMcpConfig();
  return {
    running: httpServer !== null,
    port: boundPort,
    endpoint:
      boundPort !== null ? `http://127.0.0.1:${boundPort}/mcp` : null,
    token: config.token,
    readOnly: config.readOnly,
    sessions: core?.sessionCount() ?? 0,
  };
}

/**
 * Apply an enabled/readOnly/token change coming from the settings UI:
 * persist it and bring the listener up/down to match. Returns fresh status.
 *
 * Lifecycle changes are serialized through `lifecycle`: two concurrent
 * toggles would otherwise both observe the pre-toggle state and race — a
 * double-enable leaks a second listener; a disable racing an in-flight
 * enable orphans one (module state nulled while the port stays bound).
 */
let lifecycle: Promise<void> = Promise.resolve();

export function applyMcpConfigChange(
  kind: 'enabled' | 'readOnly' | 'token',
  value?: boolean
): Promise<McpStatus> {
  const run = lifecycle.then(async () => {
    // Mutate + await the atomic persist INSIDE the serialized run: rapid
    // toggles apply in call order, and the config file is on disk before the
    // listener reflects the change (a crash right after a toggle can't lose it).
    if (kind === 'enabled') await persistEnabled(value === true);
    else if (kind === 'readOnly') {
      await persistReadOnly(value === true);
      // Turning read-only ON invalidates every pending file operation: their
      // approve() re-check would refuse them anyway, so deny the open dialogs
      // now instead of leaving them on screen for up to 60 s.
      if (value === true) denyAllPending();
    } else if (kind === 'token') await persistRegenerate();
    const config = loadMcpConfig();
    const running = httpServer !== null;
    if (config.enabled && !running) {
      // A bind failure (port exhausted, permissions) must not reject the IPC
      // call: the renderer only needs the fresh status — which honestly
      // reports running=false — and the reason belongs in the log.
      await startListening().catch((e) => {
        console.error('[mcp] failed to start:', e);
      });
    } else if (!config.enabled && running) {
      await stopMcpServer().catch((e) => {
        console.error('[mcp] failed to stop:', e);
      });
    }
  });
  // Chain onto lifecycle even if this caller doesn't await, so the next
  // change queues behind this one.
  lifecycle = run.catch(() => undefined);
  // Rejection here means the atomic persist failed — surface it to the caller
  // (the renderer shows an error) instead of returning a status that pretends
  // the toggle took effect.
  return run.then(() => getMcpStatus());
}

/** Boot hook — call once from main.ts bootstrap(). */
export async function initMcpServer(): Promise<void> {
  // The native toast lives outside the app window. Selecting its body opens
  // the full-path detail window; the in-app dialog remains a synchronized copy.
  bindApprovalTransport({
    present: presentMcpApprovalNotification,
    canPresent: isMcpApprovalNotificationSupported,
    dismiss: dismissMcpApprovalNotification,
    broadcast: (req) => {
      for (const win of liveAppWindows()) {
        win.webContents.send('mcp:approvalRequest', req);
      }
    },
    notifySettled: (settlement) => {
      for (const win of liveAppWindows()) {
        win.webContents.send('mcp:approvalSettled', settlement);
      }
    },
    hasWindows: () => liveAppWindows().length > 0,
  });
  bindLocationRequestTransport({
    deliver: (req) => {
      const win = liveAppWindows()[0];
      if (!win) throw new Error('no live WhaleTag window can add the location');
      // Target one window only: broadcasting would add a duplicate location to
      // every renderer. This is normally the app's single main window.
      win.webContents.send('mcp:addLocation', req);
    },
    hasWindows: () => liveAppWindows().length > 0,
  });
  if (loadMcpConfig().enabled) {
    lifecycle = lifecycle.then(startListening).catch((e) => {
      // Never block app startup on the MCP listener — surface and continue.
      console.error('[mcp] failed to start:', e);
    });
    await lifecycle;
  }
}

/** Quit hook — deny pending approvals and release the port. */
export async function shutdownMcpServer(): Promise<void> {
  await lifecycle;
  await stopMcpServer();
}

export { resolveApproval, pendingApprovals, completeLocationRequest };
