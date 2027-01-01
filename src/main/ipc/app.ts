import { BrowserWindow, ipcMain } from 'electron';
import {
  checkForUpdates,
  downloadUpdate,
  quitAndInstall,
  setAutoUpdateCheckEnabled,
  subscribe as subscribeAutoUpdate,
} from '../auto-update';
import { getWhaleAppVersion } from '../app-version';
import {
  appendCrashLog,
  formatCrashEntry,
  sanitizeErrorDetail,
} from '../crash-guard';
import { typedHandle } from './typed';

/**
 * What the `app:*` channels need from the owner of the window lifecycle
 * (`main.ts`). The channel bindings live here, next to every other domain;
 * the shutdown sequence itself stays with the code that owns the window.
 */
export interface AppHandlerDeps {
  /** `<userData>/crash.log` — renderer errors are appended to it. */
  crashLogPath: () => string;
  /**
   * The renderer finished flushing redux-persist: finish closing the window.
   */
  onPersistFlushed: () => void;
  /** Ask the main window to close through the graceful (flush) path. */
  requestMainWindowClose: () => void;
  /** Delay installer launch until the same persistence checks as Quit. */
  requestUpdateInstall: (install: () => void) => void;
}

/**
 * IPC channels for application auto-update and the rest of the `app:`
 * family. Each `webContents.send` broadcast targets the channel the
 * renderer is listening on (`onAppUpdateEvent`). The renderer is
 * responsible for surfacing UI; main just normalises the wire shape and
 * keeps a single source of truth in `auto-update.ts`.
 *
 * Concurrency: `checkForUpdates()` dedupes itself in `auto-update.ts`; the
 * download / quit channels are idempotent.
 *
 * None of these take a path, so the allowed-roots gate does not apply; the
 * two arguments that reach the main process are normalised before use
 * (`enabled === true`, renderer error details sanitised).
 */
export function registerAppHandlers(deps: AppHandlerDeps): void {
  // App metadata — not auto-update, but the same `app:` channel family, so it
  // rides along here. Used by Settings → About. Read from the real
  // package.json (not Electron's `app.getVersion()` which can report the
  // Electron runtime version when the app is launched via a script path).
  typedHandle('app:getVersion', () => getWhaleAppVersion());
  typedHandle('app:update-check', () => checkForUpdates());
  typedHandle('app:update-download', () => downloadUpdate());
  // Settings → About pushes its `autoUpdateCheck` flag here. Without this the
  // startup check always ran with its default (enabled) and ignoring the
  // toggle; the value also (dis)arms an already-scheduled startup check.
  typedHandle('app:update-set-auto-check', (_event, enabled) => {
    setAutoUpdateCheckEnabled(enabled === true);
  });
  let updateReady = false;
  ipcMain.on('app:update-quit-and-install', () => {
    // A stale request must never cause a quit on its own.
    if (updateReady) deps.requestUpdateInstall(quitAndInstall);
  });

  // Renderer-side failures (boot watchdog, global handlers, the React error
  // boundary) land in the same crash.log as process-level crashes so a blank
  // window always leaves a trace. Fire-and-forget: the sender may be dying and
  // the payload is untrusted, so it is sanitized and never answered.
  ipcMain.on('app:report-renderer-error', (_event, detail: unknown) => {
    try {
      appendCrashLog(
        deps.crashLogPath(),
        formatCrashEntry('renderer', sanitizeErrorDetail(detail))
      );
    } catch (error) {
      console.error('[main] failed to record a renderer error:', error);
    }
  });

  // The storage adapter is async (invoke), so this handshake drains in-flight
  // persist writes before the window is destroyed — it must stay.
  ipcMain.on('app:flush-complete', () => deps.onPersistFlushed());

  // Dev/testing helper: lets an automated script ask the main process to close
  // the window so the graceful shutdown + storage flush path is exercised.
  ipcMain.on('app:request-quit', () => deps.requestMainWindowClose());

  // Bridge the in-process subscriber Set to the per-window push channel.
  // `auto-update.ts` already calls `subscribe()` on its own events; we
  // forward every event payload to all live BrowserWindows.
  const broadcast = (channel: string, payload: unknown): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(channel, payload);
    }
  };
  subscribeAutoUpdate('available', (info) => {
    broadcast('app:update-available', info);
  });
  subscribeAutoUpdate('progress', (p) => {
    broadcast('app:update-progress', p);
  });
  subscribeAutoUpdate('downloaded', (info) => {
    updateReady = true;
    broadcast('app:update-downloaded', info);
  });
  subscribeAutoUpdate('error', (msg) => {
    broadcast('app:update-error', msg);
  });
}
