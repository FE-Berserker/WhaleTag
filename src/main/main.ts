import path from 'path';
import os from 'os';
// Mapique map tiles require remote img-src in CSP (see index.html + below).
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  session,
  shell,
} from 'electron';
import windowStateKeeper from 'electron-window-state';
import { registerIpcHandlers } from './ipc';
// P0-2: index utilityProcess lifecycle hook. The worker is lazy-spawned on
// first IPC request and torn down on app quit — graceful `shutdown` op first
// (WAL checkpoint), then best-effort kill.
import { killIndexWorker, shutdownIndexWorker, subscribe as subscribeIndexWorker } from './index-worker-host';
import { setDirChangedBroadcast, closeAllWatchers } from './dir-watcher';
// Thumbnail-render utilityProcess (pdf/font pure-JS CPU, docs/06 §8).
// Lazy-spawned on the first pdf/font thumbnail; torn down here on app
// quit (best-effort kill).
import { killThumbWorker } from './thumb-worker-host';
// Persistent PowerShell host behind the non-elevated folder-sharing scripts
// (docs/22 §3.6); killed on quit so no powershell.exe outlives the app.
import { stopPowerShellSession, sweepStaleFolders } from './win-share/run';
import { restoreKeepAwake, stopKeepAwake } from './win-share/keep-awake';
// Local MCP server (Streamable HTTP on 127.0.0.1) that exposes WhaleTag's
// search / tagging / packaging to external AI clients. Opt-in, bearer-token
// gated — see docs/21-mcp.md.
import { initMcpServer, shutdownMcpServer } from './mcp/mcp-server';
// Phase 6: application auto-update via electron-updater + GitHub Releases.
// The update logic + startup-delayed check + dev-mode short-circuit live in
// this module; the `app:update-*` IPC bindings are in ipc/app.ts. See
// docs/18-auto-update.md for the full flow.
import { initAutoUpdater, scheduleStartupCheck } from './auto-update';
import { buildMenu } from './menu';
import {
  setProtectedDirs,
} from './allowed-roots';
import { initKnownRoots } from './known-roots';
import { logInfo } from './log';
import { DEV_SERVER_ORIGIN, buildShellCsp } from '../shared/shell-csp';
import { installFrameNavigationGuard } from './frame-navigation';
// Renderer permission policy (pure) and the two self-served schemes; the
// Electron wiring of all three stays in this file.
import { createApplicationPermissionHandlers } from './permissions';
import { registerPrivilegedSchemes } from './protocol/privileged-schemes';
import { registerWhaleFileProtocol } from './protocol/whale-file';
import { registerWhaleExtensionProtocol } from './protocol/whale-extension';
import {
  MAX_AUTO_RELOADS,
  appendCrashLog,
  formatCrashEntry,
  handleFatalError,
  planReload,
  sanitizeErrorDetail,
  type ReloadState,
} from './crash-guard';

/**
 * `process.env.NODE_ENV` is replaced at webpack build time:
 *  - 'development'  -> loads the renderer dev server (http://localhost:4002)
 *  - 'production'   -> loads the packaged renderer (file://)
 */
const isDev = process.env.NODE_ENV === 'development';

// Console logging must never crash the app. In dev, Electron's stdio is a
// pipe owned by the spawning tool (electronmon / concurrently); once that
// parent dies — routine with accumulated dev instances (docs/01 §8) — any
// `console.*` write raises EPIPE as an *uncaught* exception (seen in the
// field as a Mapique crash from extractGps' per-file console.debug,
// docs/09 §25). Swallow EPIPE on both streams: a GUI app losing log output
// beats crashing.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (err: NodeJS.ErrnoException) => {
    if (err?.code !== 'EPIPE') throw err;
  });
}

let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
let closingMainWindow: BrowserWindow | null = null;
let closeFallback: NodeJS.Timeout | null = null;

function createWindow(): void {
  // Persist & restore window size/position across launches.
  const windowState = windowStateKeeper({
    defaultWidth: 1200,
    defaultHeight: 800,
  });

  mainWindow = new BrowserWindow({
    x: windowState.x,
    y: windowState.y,
    width: windowState.width,
    height: windowState.height,
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: 'WhaleTag',
    // Frameless: the renderer draws its own dark title bar (logo + min/max/close).
    // autoHideMenuBar keeps the menu registered (Windows Ctrl+C/V etc. rely on
    // it) but hides the white native menu bar until Alt is pressed.
    frame: false,
    autoHideMenuBar: true,
    // Dev mode runs the unpackaged Electron binary, which has no embedded icon —
    // point the taskbar/Alt-Tab/window icon at the project logo so the brand
    // shows up instead of Electron's default. Packaged builds inherit the icon
    // embedded in the exe and skip this.
    icon: isDev
      ? path.join(__dirname, '..', '..', '..', '..', 'resources', 'logo.png')
      : undefined,
    backgroundColor: '#0f0f10', // dark — avoids a white flash before the renderer paints
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // preload only uses the `electron` module (contextBridge/ipcRenderer),
      // so it runs fine under the sandbox — no Node surface exposed to it.
      sandbox: true,
    },
  });

  windowState.manage(mainWindow);

  // Push maximize/unmaximize to the renderer so the title bar's toggle button
  // can swap its icon to match the actual window state.
  const sendMaximizeState = (maximized: boolean): void => {
    mainWindow?.webContents.send('window:maximizeChange', maximized);
  };
  mainWindow.on('maximize', () => sendMaximizeState(true));
  mainWindow.on('unmaximize', () => sendMaximizeState(false));

  mainWindow.once('ready-to-show', () => mainWindow?.show());

  // Open external http(s) links in the user's browser, never in-app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      // Fire-and-forget by nature; a rejection (no handler for the scheme)
      // is logged instead of surfacing as an unhandled rejection.
      void shell.openExternal(url).catch((err) => {
        console.error('[main] could not hand the link to the browser', err);
      });
    }
    return { action: 'deny' };
  });

  // Crash resilience (docs/01 §14): a dead renderer must not leave a blank
  // window with no way back. Reload up to MAX_AUTO_RELOADS times, then ask.
  attachRendererCrashGuard(mainWindow);

  // Graceful shutdown: ask the renderer to flush redux-persist before the
  // window (and therefore the renderer process) is destroyed. The storage
  // adapter is async (invoke-based — see renderer store/storage.ts), so the
  // flush handshake is what puts the latest state on disk before the app
  // exits. The same handshake also saves dirty extension editors (their
  // buffers live in the iframe, not redux) — see renderer
  // services/extension-save-flush.ts.
  mainWindow.on('close', (event) => {
    const win = mainWindow;
    if (!win) return;

    // If we are already in the middle of a graceful close, keep preventing the
    // default so a second close signal (impatient second click, Alt+F4 repeat,
    // etc.) doesn't bypass the flush path.
    if (isQuitting) {
      event.preventDefault();
      return;
    }

    isQuitting = true;
    event.preventDefault();
    closingMainWindow = win;
    win.webContents.send('app:request-flush');
    // Grace period for the renderer flush. 3s covered redux-persist alone,
    // but the same handshake now also saves dirty extension editors: the
    // iframe round-trip plus revision write can take a few seconds on a
    // large diagram. 8s leaves room for that while still force-closing a
    // hung renderer; when nothing is dirty the ack lands immediately.
    closeFallback = setTimeout(() => {
      logInfo('main', 'flush fallback timeout');
      finishMainWindowClose();
    }, 8000);
  });

  // Belt-and-suspenders: if the window is destroyed without going through our
  // graceful path (e.g. a forced OS close), make sure our bookkeeping is reset.
  mainWindow.on('closed', () => {
    logInfo('main', 'main window closed');
    if (mainWindow && (mainWindow.isDestroyed() || closingMainWindow === mainWindow)) {
      mainWindow = null;
    }
    closingMainWindow = null;
    isQuitting = false;
  });

  // docs/13: never let the renderer navigate the window away from the app
  // shell — the preload bridge (window.whale) would ride along to the target
  // page and hand it the full IPC surface. Dev permits only the dev server
  // (HMR reloads don't fire will-navigate); production blocks everything.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!(isDev && url.startsWith(DEV_SERVER_ORIGIN))) {
      event.preventDefault();
    }
  });

  // Extension iframes are the shell's only sub-frames, and a frame can always
  // navigate itself (sandboxing does not stop that). Pin sub-frames to the
  // schemes CSP `frame-src` already allows so an extension that redirects
  // itself keeps neither its WindowProxy nor the host's message channel.
  installFrameNavigationGuard(mainWindow.webContents);

  // Both loaders reject (dev server not up yet, renderer files missing);
  // without a handler that would only surface as an unhandled rejection.
  const reportLoadFailure = (what: string) => (err: Error) => {
    console.error(`[main] failed to load the renderer (${what})`, err);
  };
  if (isDev) {
    mainWindow
      .loadURL(DEV_SERVER_ORIGIN)
      .catch(reportLoadFailure('dev server'));
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    // main.js lives in dist/main/, renderer is a sibling dir dist/renderer/.
    mainWindow
      .loadFile(path.resolve(__dirname, '..', 'renderer', 'index.html'))
      .catch(reportLoadFailure('index.html'));
  }
}

/** `<userData>/crash.log` — see docs/01 §14 and crash-guard.ts. */
function crashLogPath(): string {
  return path.join(app.getPath('userData'), 'crash.log');
}

/**
 * docs/01 §14 — renderer crash recovery.
 *
 * `render-process-gone` fires for GPU crashes, renderer OOM and explicit
 * kills. Electron's default is to leave the window blank forever; before this
 * handler existed the only way out was to kill the app. Policy (reload budget,
 * quiet-window refill) lives in `crash-guard.ts` so it can be unit-tested.
 *
 * `clean-exit` is skipped: that is the normal window-close path (e.g. our own
 * `destroy()` during quit) and reloading it would resurrect a closing window.
 */
function attachRendererCrashGuard(win: BrowserWindow): void {
  let state: ReloadState = { attempts: 0, lastReloadAt: 0 };

  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(
      '[main] renderer process gone:',
      details.reason,
      `exitCode=${details.exitCode}`
    );
    if (details.reason === 'clean-exit') return;

    try {
      appendCrashLog(
        crashLogPath(),
        formatCrashEntry(
          'renderer',
          sanitizeErrorDetail(
            `${details.reason} (exitCode=${details.exitCode})`
          )
        )
      );
    } catch {
      // Best-effort: an unwritable log must not block the recovery below.
    }

    const plan = planReload(details, state, Date.now());
    state = plan.next;
    if (plan.reload) {
      if (win.isDestroyed()) return;
      console.warn(
        `[main] reloading after renderer crash (attempt ${state.attempts}/${MAX_AUTO_RELOADS})`
      );
      win.webContents.reload();
      return;
    }

    if (win.isDestroyed()) return;
    let restart: boolean;
    try {
      const choice = dialog.showMessageBoxSync(win, {
        type: 'error',
        title: 'WhaleTag crashed',
        message: 'The interface process stopped unexpectedly.',
        detail:
          `Reason: ${sanitizeErrorDetail(details.reason)} (exit code ${details.exitCode})\n\n` +
          'Restarting the interface usually recovers; if it crashes again, quit and reopen WhaleTag.',
        buttons: ['Restart interface', 'Quit'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      restart = choice === 0;
    } catch {
      // Window already gone — fall through to quit.
      restart = false;
    }

    if (restart) {
      state = { attempts: 0, lastReloadAt: 0 };
      if (!win.isDestroyed()) win.webContents.reload();
      return;
    }
    app.quit();
  });
}

/**
 * Locks down what the renderer is allowed to load. The policy itself lives in
 * `src/shared/shell-csp.ts` — the same function webpack uses for the `<meta>`
 * in `dist/renderer/index.html`, because the browser enforces the intersection
 * of meta and header and two copies drifted apart before.
 */
function configureCsp(): void {
  const directives = buildShellCsp({ development: isDev });

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    // Do not stack the main-process directives on top of extension documents.
    // They are too strict for the third-party webapps bundled as extensions
    // (drawio needs 'unsafe-inline' / 'unsafe-eval' in script-src and external
    // connect-src). Each extension document instead gets its own policy from
    // two sources: the meta tag in its built index.html and — because a meta
    // policy cannot enforce `frame-ancestors` — the response header emitted by
    // the whale-extension:// handler (see extension-csp.ts). Emitting the main
    // CSP here as well would intersect into a policy that blocks drawio.
    if (details.url.startsWith('whale-extension://')) {
      callback({ responseHeaders: details.responseHeaders });
      return;
    }
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [directives],
      },
    });
  });
}

/**
 * Whale is an offline file manager: deny every permission by default. The only
 * exceptions are clipboard-sanitized-write in the app shell and fullscreen in
 * the image viewer, constrained by permissions.ts to trusted app frames.
 */
function configurePermissions(): void {
  const handlers = createApplicationPermissionHandlers(
    () => mainWindow?.webContents ?? null
  );
  session.defaultSession.setPermissionRequestHandler(handlers.request);
  session.defaultSession.setPermissionCheckHandler(handlers.check);
}

function bootstrap(): void {
  Menu.setApplicationMenu(buildMenu());
  // Load the user-picked locations record before the renderer's first
  // `fs:setAllowedRoots` push — the push is filtered through it so a
  // compromised renderer cannot register an arbitrary directory
  // (known-roots.ts; missing file = fresh install/upgrade → seeds once).
  initKnownRoots(app.getPath('userData'));
  // The data folder itself is off-limits to every file channel, even when a
  // location contains it (a user who opens all of %APPDATA%): the persisted
  // store, the approved-command list and the trust record above decide what
  // the renderer may do on the next launch (allowed-roots.ts).
  setProtectedDirs([app.getPath('userData')]);
  registerIpcHandlers({
    crashLogPath,
    // Renderer has finished flushing redux-persist; finish closing the window.
    // The storage adapter is async (invoke), so this handshake drains
    // in-flight persist writes before the window is destroyed — it must stay.
    onPersistFlushed: () => {
      if (closeFallback) {
        clearTimeout(closeFallback);
        closeFallback = null;
      }
      finishMainWindowClose();
    },
    // Dev/testing helper: lets an automated script ask the main process to
    // close the window so the graceful shutdown + storage flush path is
    // exercised.
    requestMainWindowClose: () => {
      mainWindow?.close();
    },
  });
  // Folder sharing's keep-awake switch (docs/22 §3.7) is in effect from the
  // start: the persisted intent is read once and the power save blocker held
  // when it is on. powerSaveBlocker needs the app to be ready, like the
  // handlers registered above.
  restoreKeepAwake();
  // docs/22 §3.6: a run folder left behind by a crashed or killed share
  // action can still hold its `input.json`, password included. It used to be
  // swept only by the next share action; this also sweeps it for someone who
  // never shares again.
  void sweepStaleFolders().catch((err: unknown) => {
    console.warn('[win-share] could not sweep leftover run folders:', err);
  });
  // docs/04 §10: forward index-worker build progress to the renderer
  // (SearchBar's index build + Settings → Full-text builds). Broadcast to
  // every window like the auto-update events above; consumers filter by
  // rootPath.
  subscribeIndexWorker((ev) => {
    if (ev.kind !== 'progress') return;
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('index:progress', ev);
    }
  });
  // docs/04 §10: fs.watch flushes → renderer (`fs:dirChanged`), same
  // broadcast shape as the index progress above.
  setDirChangedBroadcast((ev) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('fs:dirChanged', ev);
    }
  });
  // Application auto-update (electron-updater + GitHub Releases). Wire the
  // `electron-updater` event bus into our local listener Set; the
  // `app:update-*` IPC handlers (ipc/app.ts, registered with the other
  // domains above) and the startup-delayed check piggyback on this. See
  // docs/18-auto-update.md.
  initAutoUpdater();
  scheduleStartupCheck();

  // Local MCP server for external AI clients (disabled unless the user
  // enabled it in Settings → Integrations; config is main-process owned).
  void initMcpServer();

  // Phase 4 date-tag migration is NOT launched here: it is triggered by the
  // first non-empty `fs:setAllowedRoots` push (see ipc.ts) — at bootstrap the
  // renderer hasn't mounted yet, so the root set would always be empty and
  // the migration would silently no-op (docs/09 §24).

  configureCsp();
  configurePermissions();
  registerWhaleFileProtocol();
  // In production, `__dirname` is the bundled main.js folder
  // (release/app/dist/main); the extensions live one level up.
  registerWhaleExtensionProtocol({
    extensionsRoot: path.resolve(__dirname, '..', 'extensions'),
    development: isDev,
  });
  createWindow();

  // A second launch hands the lock to us and exits (see the single-instance
  // guard at module scope). Surface THIS window instead of leaving the user
  // staring at nothing — a hidden/minimized window can otherwise look like the
  // app failed to launch. If the primary window is gone (closed to tray on
  // some flows) build a fresh one.
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else {
      createWindow();
    }
  });

  // P0-2: tear down the index utilityProcess on quit. Graceful first:
  // `shutdownIndexWorker()` asks the worker to closeAllDbs (WAL checkpoints
  // into the main db file, no `-wal` residue), bounded by a 1s timeout so a
  // stuck worker can never hang the quit; then the usual best-effort kills
  // run (pending requests are rejected via the host's `exit` handler; if the
  // OS reaps the process first, those promises are also rejected). The
  // two-pass guard: preventDefault on the first `before-quit`, then
  // `app.quit()` again once teardown finished.
  let quitTeardownDone = false;
  app.on('before-quit', (event) => {
    if (quitTeardownDone) return; // second pass — our own app.quit() below
    event.preventDefault();
    quitTeardownDone = true;
    void shutdownIndexWorker().finally(async () => {
      try {
        killIndexWorker();
        // Thumbnail-render utilityProcess (pdf/font); best-effort kill.
        killThumbWorker();
        // Folder-sharing PowerShell session host (docs/22 §3.6); best-effort kill.
        stopPowerShellSession();
        // Folder sharing's keep-awake switch (docs/22 §3.7): release the power
        // save blocker with the app instead of leaving it to process exit.
        stopKeepAwake();
        // docs/04 §10: location fs.watch handles.
        closeAllWatchers();
        // MCP listener: deny pending approvals and release the port. Await it
        // (bounded) — quitting while the listener still accepts a tool call
        // would run a write after the windows are gone.
        await Promise.race([
          shutdownMcpServer(),
          new Promise<void>((resolve) => {
            setTimeout(resolve, 2_000).unref();
          }),
        ]).catch((e) => {
          console.error('[main] Local server shutdown failed:', e);
        });
      } finally {
        app.quit();
      }
    });
  });

  // ABI/availability probe for the bundled ffmpeg (video thumbnails). Logged
  // once so a missing/locked binary is visible. Lazy-imported so ffmpeg-static
  // isn't pulled into the startup critical path — it backs only this diagnostic.
  void import('ffmpeg-static')
    .then(({ default: p }) => {
      logInfo(
        'main',
        p
          ? `FFMPEG_ELECTRON_OK ${p}`
          : 'FFMPEG_ELECTRON_MISSING (video thumbnails disabled)'
      );
    })
    .catch(() => {
      logInfo('main', 'FFMPEG_ELECTRON_MISSING (video thumbnails disabled)');
    });

  // macOS: re-create a window when the dock icon is clicked with no windows open.
  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
    }
  });
}

/**
 * Finish tearing down the main window.
 */
function finishMainWindowClose(): void {
  if (!closingMainWindow) {
    // Nothing to do — the window was already closed by another path.
    isQuitting = false;
    return;
  }

  logInfo(
    'main',
    `finishMainWindowClose destroyed=${closingMainWindow.isDestroyed()}`
  );

  if (!closingMainWindow.isDestroyed()) {
    closingMainWindow.destroy();
  }
  if (mainWindow === closingMainWindow) {
    mainWindow = null;
  }
  closingMainWindow = null;
  isQuitting = false;
}

// Both custom schemes must be privileged before `app.whenReady()` resolves:
// Electron inspects the privilege list exactly once, at startup. The list —
// and why `whale-file` streams while `whale-extension` is not fetchable —
// lives next to the handlers in protocol/privileged-schemes.ts.
registerPrivilegedSchemes();

/**
 * Pin `app.getPath('userData')` to the product-name root BEFORE the app is
 * ready. Without this, `electron.exe path/to/main.js` (the way the
 * `electron` CLI bin and `npm start` ultimately spawn it) makes
 * `app.getName()` fall back to the literal string "Electron" and carves a
 * fresh `%APPDATA%/Electron/` next to the real `%APPDATA%/WhaleTag/`. That
 * silently splits user state across two roots — settings changed in one
 * launch never reappear in the next, because each run reads from a
 * different directory. `app.setName` after `whenReady` does not unstick
 * the cached userData path, so we set it explicitly here. Must run
 * before any code path that calls `app.getPath('userData')` — notably
 * `persist-storage.ts` on its first read/write.
 */
function pinUserDataToProductName(): void {
  const productName = 'WhaleTag';
  let resolved: string;
  if (process.platform === 'win32') {
    resolved = path.join(
      process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
      productName
    );
  } else if (process.platform === 'darwin') {
    resolved = path.join(
      os.homedir(),
      'Library',
      'Application Support',
      productName
    );
  } else {
    resolved = path.join(os.homedir(), '.config', productName);
  }
  app.setPath('userData', resolved);
  app.setName(productName);
}

pinUserDataToProductName();

/**
 * Single-instance guard.
 *
 * Two instances on the same userData directory would write the same locations
 * concurrently: two SQLite writers over `index.db` (WAL from two processes),
 * two sidecar writers racing on `<dir>/.whale/wsd.json` (last write wins, and
 * tags silently disappear), and two MCP listeners fighting for one port. The
 * lock file lives inside userData, so it lines up with the directory pinned
 * just above.
 *
 * The second launch must not touch user data even briefly — it quits before
 * any window, IPC handler or scoped protocol comes up. The primary instance
 * receives `second-instance` and brings its window forward (see bootstrap).
 */
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

// Last-line-of-defense handlers.
//
// `unhandledRejection`: the whale-file protocol handler was the first known
// offender (an async error escaping `protocol.handle`'s try/catch), but the
// same bug class can appear in any async handler. Logging keeps the regression
// visible instead of silently killing the app.
process.on('unhandledRejection', (reason) => {
  console.error(
    '[main] unhandledRejection:',
    reason instanceof Error ? `${reason.stack ?? reason.message}` : reason
  );
});

// `uncaughtException`: Node's default is to print the stack and exit, which in
// a packaged build means the window vanishes with no explanation and no log
// the user can find. docs/01 §14: persist the crash, tell the user, exit 1.
// Any exception raised while handling this one (a broken dialog, a full disk)
// must not stop the exit — see handleFatalError's per-step isolation.
process.on('uncaughtException', (error) => {
  handleFatalError(error, {
    log: (message, err) => {
      console.error(message, err);
    },
    appendCrashLog: (entry) => {
      try {
        appendCrashLog(crashLogPath(), entry);
      } catch {
        // userData may be unavailable if this fires before `whenReady`.
      }
    },
    showErrorBox: (title, content) => dialog.showErrorBox(title, content),
    exit: (code) => app.exit(code),
  });
});

// Never bootstrap a second instance: with the lock held elsewhere it would
// register duplicate IPC handlers and open the same index/sidecars. `app.quit()`
// above already asked this process to exit.
if (hasSingleInstanceLock) {
  app.whenReady()
    .then(bootstrap)
    .catch((error: unknown) => {
      // Without this, a failing bootstrap left the process alive with no
      // window and no visible cause (packaged builds have no console), which
      // presents as "WhaleTag opens and nothing happens". Surface the failure
      // and exit so a relaunch can retry.
      console.error('[main] bootstrap failed:', error);
      dialog.showErrorBox(
        'WhaleTag failed to start',
        error instanceof Error
          ? `${error.message}\n\n${error.stack ?? ''}`
          : String(error)
      );
      app.exit(1);
    });
}

// Quit when all windows are closed, except on macOS (apps stay active).
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
