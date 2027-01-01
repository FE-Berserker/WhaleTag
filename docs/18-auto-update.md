← 返回 [plan.md](../plan.md)

# Application auto-update (electron-updater + GitHub Releases)

End-to-end auto-update flow backed by
[`electron-updater`](https://www.electron.build/auto-update) and the
public [FE-Berserker/WhaleTag](https://github.com/FE-Berserker/WhaleTag)
GitHub release channel. This document is the single source of truth for
how the pieces fit; the source comments in `src/main/auto-update.ts`
are kept terse and defer to here for the "why".

## TL;DR

- **Channel:** GitHub Releases on `FE-Berserker/WhaleTag` (the
  `latest` release, semver greater than `package.json#version`).
- **Trigger:** a 5-second-delayed silent check on startup, plus a
  manual "Check for updates" button in **Settings → About / Updates**.
  The user controls the silent check via `autoUpdateCheck` (default
  on); the manual button is always available. The flag reaches the main
  process through `app:update-set-auto-check` (the renderer pushes it on
  mount and on every change, `UpdateSection`): main keeps the startup
  check armed or cancels it, so turning the toggle off also suppresses a
  check that has not fired yet.
- **Download:** explicit user action — the renderer subscribes to
  `app:update-progress` and shows a determinate `LinearProgress`.
  `electron-updater` does *not* auto-download / auto-install.
- **Install:** "Restart to install" button calls `appQuitAndInstall()`,
  which terminates the running app and runs the OS installer on exit.
- **Dev mode:** checking returns `{ kind: 'unsupported' }`, downloading
  returns `{ kind: 'error', error: 'unsupported' }`, and install is a
  no-op — there's no `app-update.yml` outside a packaged build, so the
  wire-level error is explicit instead of a silent `electron-updater`
  failure. The auto-check setter still records the flag in main-process
  state (it never initializes `electron-updater`).

## Build / publish chain

- `resources/builder.json` has a `publish` segment
  (`provider: 'github'`, `owner: 'FE-Berserker'`, `repo: 'WhaleTag'`,
  `releaseType: 'release'`).
- `electron-builder` produces `release/build/latest.yml` (a semver +
  `sha512` + `path` manifest) and `release/build/win-unpacked/resources/
  app-update.yml` (the `provider: github` channel config) per build.

To publish a new version:

1. Bump `package.json#version` (semver) **and** `release/app/package.json` (both files must carry the same version).
2. `npm run package:win` (or `:mac` / `:linux`) — the script runs `npm run build` first.
3. `electron-builder` will auto-upload the artifacts to the GitHub
   release named with the version tag. **Caveat:** this assumes the
   release exists on GitHub first — see "Release workflow" below.

### Release workflow (manual today)

`electron-builder`'s `publish` config *generates* the manifest, but
**does not create the GitHub release itself.** Current practice: tag
+ push first, then run `package:win` to attach artifacts:

```bash
git tag v<version> && git push --tags
npm run package:win
```

`electron-builder` then uploads the NSIS installer + `latest.yml` to the existing
`v<version>` release. **Rename before uploading:** the NSIS output is
`WhaleTag Setup <version>.exe` (spaces) while `latest.yml` references
`WhaleTag-Setup-<version>.exe` — rename the `.exe` and `.exe.blockmap` to the
name in the yml first ([docs/14 坑 7](./14-packaging.md)). End-users running an
older build see the manifest change on the next startup check.

## Wire shape

The renderer talks to the main process through the existing
`contextBridge` surface of `window.whale`:

```ts
// main process (auto-update.ts) → renderer (UpdateSection.tsx)
ipcMain.handle('app:update-check',           () => checkForUpdates());
ipcMain.handle('app:update-download',        () => downloadUpdate());
ipcMain.on('app:update-quit-and-install', () => {
  if (updateReady) deps.requestUpdateInstall(quitAndInstall);
});

// push channels (subscribe in main, fan out via webContents.send)
'app:update-available'  → AppUpdateInfo
'app:update-progress'   → { percent, bytesPerSecond, transferred, total }
'app:update-downloaded' → AppUpdateInfo
'app:update-error'      → string
```

Wire types live in `src/shared/ipc-types.ts`
(`AppUpdateInfo`, `AppUpdateCheckResult`, `AppUpdateDownloadResult`,
`AppUpdateProgressPayload`). The renderer's `UpdateSection.tsx` keeps a
small `ViewState` union that maps onto the user's mental model: idle
→ checking → available → downloading → downloaded → restart.

## Lifecycle

```
+----------------------+      main: whenReady
| (process start)      |      scheduleStartupCheck()
+----------------------+      register local subscribers
        |                      ↓
        |    5 s delay (if !app.isPackaged → skip)
        ↓                      ↓
+----------------------+   first scheduled or manual action
| (renderer boot)      |   initAutoUpdater() wires events once
+----------------------+   if available → 'available' push
        |                      ↓
        ↓                      ↓
   UpdateSection listens; "Check for updates" button always available
        |                      ↓
        ↓              (if user opts in via UI)
        ↓              ipcRenderer.invoke('app:update-download')
        ↓              autoUpdater.downloadUpdate()
        ↓                      ↓
        ↓              'progress' pushes 0..100
        ↓              'downloaded' once ready
        ↓                      ↓
        ↓              "Restart to install" button
        ↓              ipcRenderer.send('app:update-quit-and-install')
        ↓              flush renderer and check pending metadata saves
        ↓              autoUpdater.quitAndInstall() after exit approval
        ↓                      ↓
+----------------------+      app quits → OS installer runs
```

The main process accepts installation requests only after a download completes. The [exit flow](./02-file-io.md) checks the retry queue before launching the installer. Cancelling exit keeps the window and services running and cancels that installation request.

The startup-delayed check uses an `unref()`-ed `setTimeout(5_000)`
(see `auto-update.ts:scheduleStartupCheck`); it does not delay app
startup and is cleared automatically if the process exits before the
timer fires.

## Dev-mode short-circuit

`app.isPackaged` is `false` under `npm run dev`. The check / download /
install entry points each test this and short-circuit:

- `checkForUpdates()` → `{ kind: 'unsupported' }`
- `downloadUpdate()` → `{ kind: 'error', error: 'unsupported' }`
- `quitAndInstall()` → no-op
- `scheduleStartupCheck()` → no-op (timer not scheduled)

The renderer surfaces `unsupported` as "Auto-update is unavailable in
development builds" so unit tests, `npm run dev` sessions, and the
"Run from source" path don't hit a confusing "no updates found" or a
stack trace.

## Concurrency and shutdown safety

The renderer can fire the same intent twice (double-click, two windows,
a laggy IPC round-trip), so every entry point is written to be
idempotent in flight rather than to rely on the UI:

- `checkForUpdates()` keeps a single `_checkInFlight` promise; a second
  call joins the running probe instead of racing a second
  `checkForUpdates()` against `electron-updater`.
- `downloadUpdate()` does the same with `_downloadInFlight`. Without
  it, a second click hits `electron-updater`'s own
  "download already in progress" rejection and surfaced as an error
  toast although the first download is healthy. The shared promise is
  cleared in `finally`, so a later retry after failure still works.
- `quitAndInstall()` wraps `autoUpdater.quitAndInstall()` in
  `try/catch` and logs `[auto-update] quitAndInstall failed:`. Asking
  to install before a download has finished makes `electron-updater`
  throw **synchronously**; unguarded, that throw escaped the IPC
  listener into the main process, which has no `uncaughtException`
  handler.
- `emit()` fans out to every subscriber through `try/catch`, so one
  throwing renderer listener cannot starve the others or turn an
  update event into a main-process rejection.

## Tests

`src/main/auto-update.test.ts` stubs `electron` and `electron-updater` by patching
`Module._load` before importing the module under test, and drives a `FakeUpdater`
extending `EventEmitter`. It pins the feed wiring, release-note normalization,
"no update" on equal/newer versions, error translation, in-flight dedupe for check
and download, event fan-out isolation, the `quitAndInstall` guard, the dev-mode
short-circuit and the delayed startup probe (fires once when enabled, never when
disabled).

## macOS / Linux status

- **Windows (NSIS):** full path. `autoUpdater` reads `app-update.yml`
  from `<install-dir>/resources/`, downloads the new NSIS exe, runs
  the new installer on `quitAndInstall()`. The user sees the standard
  NSIS dialog during install.
- **macOS (DMG) / Linux (AppImage):** both code paths are wired and
  `electron-updater` supports both targets; the *publish* side is gated by
  [docs/16](./16-cross-platform.md) — macOS on notarization (hard block B-1),
  Linux on icon resources (C-3) and a Linux CI runner.

## Security considerations

- **Channel integrity:** the manifest (`latest.yml`) is fetched over
  HTTPS and `sha512`-verified by `electron-updater` before the
  download is used. Tampering with the manifest is detectable.
- **Code signing:** Windows NSIS builds are **not code-signed** in
  the current pipeline (`resources/builder.json` only sets `win.target`).
  Windows will show an "Unknown publisher" SmartScreen warning on
  first install of a new version. Update flow itself is unaffected;
  users who clicked through once will not see the warning on
  subsequent updates.
- **No silent install:** `autoDownload` and `autoInstallOnAppQuit`
  are both explicitly set to `false`. The user must click "Restart
  to install" to upgrade — a deliberate explicit gate.

## Open follow-ups

- **Release automation:** tag-driven `gh release create` script that
  runs `package:*` after the release exists.
- **macOS / Linux:** see [docs/16](./16-cross-platform.md) (notarization B-1,
  icon resources C-3, a Linux CI runner).
- **Migrating from auto-updater to something user-hostable:** the
  current design depends on GitHub Releases being reachable from
  every user's machine. Behind the GFW this can be slow. A future
  iteration could mirror the manifest to a CDN or a self-hosted
  artifact store; the `setFeedURL` call is the only seam.

## See also

- [docs/01-architecture.md](./01-architecture.md) §1 and §5 — three-process model +
  window.whale bridge (the IPC plumbing this feature rides on).
- [docs/14-packaging.md](./14-packaging.md) — the build pipeline that produces the
  manifests this module consumes.
- [docs/16-cross-platform.md](./16-cross-platform.md) B-1 — macOS notarization.
- [src/main/auto-update.ts](../src/main/auto-update.ts) — the main-side state machine.
- [src/renderer/components/UpdateSection.tsx](../src/renderer/components/UpdateSection.tsx)
  — the renderer UI.
