/**
 * Types shared between the main process and the renderer via the preload bridge.
 * Keep this file free of Node-only or DOM-only imports.
 */
import type { LocationType, SidecarMeta, FolderMeta } from './whale-meta';
import type { SearchQuery } from './search-query';
import type {
  ShareDeleteRequest,
  ShareIdentityRequest,
  ShareMessagesRequest,
  ShareMessagesView,
  SharePostRequest,
  ShareReadRequest,
} from './share-messages';
import type {
  ExtensionRegistry,
  RevisionInfo,
} from './extension-types';
import type {
  McpAddLocationRequest,
  McpApprovalRequest,
  McpApprovalSettlement,
  McpStatus,
} from './mcp-types';
import type {
  RemoteShareList,
  ShareBoard,
  ShareConnectRequest,
  ShareConnectResult,
  ShareLocationRole,
  SmbHost,
  WinShareApplyRequest,
  WinShareApplyResult,
  WinShareStatus,
} from './win-share-types';

export interface DirEntry {
  /** Display name, e.g. "report.pdf". */
  name: string;
  /** Absolute path (OS-native separators), e.g. "C:\\Users\\me\\report.pdf". */
  path: string;
  isDirectory: boolean;
  isFile: boolean;
  /** Size in bytes (0 for directories). */
  size: number;
  /** ISO-8601 modification time. */
  modified: string;
  /** Lowercase extension without dot, e.g. "pdf". Empty for directories. */
  extension: string;
}

/** A directory wsd.json that could not be returned as healthy metadata. */
export type SidecarIssue =
  | {
      kind: 'corrupt';
      reason: 'invalid-json' | 'invalid-shape';
      dirPath: string;
      sidecarPath: string;
      sha256: string;
      size: number;
    }
  | {
      kind: 'unreadable';
      reason: 'io';
      dirPath: string;
      sidecarPath: string;
    };

export interface SidecarReadResult {
  sidecars: Record<string, SidecarMeta>;
  issues: SidecarIssue[];
}

export interface RecoverCorruptSidecarRequest {
  dirPath: string;
  expectedSha256: string;
}

export type RecoverCorruptSidecarResult =
  | { status: 'recovered'; backupPath: string }
  | { status: 'not-corrupt' }
  | { status: 'conflict' };

/** A flattened entry in a location's search index (`.whale/wsi.json`). */
export interface IndexEntry {
  name: string;
  /** Path relative to the location root, using '/' separators (portable). */
  path: string;
  isDir: boolean;
  size: number;
  /** Last modified, epoch milliseconds. */
  mtime: number;
  ext: string;
  /** Effective tags (filename-embedded ∪ sidecar) — used for tag search. */
  tags: string[];
  /**
   * The directory's sidecar could not be read, so `tags` only holds the
   * filename-derived tags. Indexing must keep the tags already stored for this
   * row instead of overwriting them with this partial view (docs/04 §7).
   */
  tagsUnreadable?: boolean;
}

/** A full-text search hit returned from a `wsft.jsonl` index. */
export interface FulltextHit {
  /** Absolute path to the matching file. */
  path: string;
  name: string;
  /** Short excerpt of the content around the first match. */
  snippet: string;
}

/**
 * P3-4: persisted result of an EXIF GPS extraction attempt. Stored in
 * `index.db` per root so reopening a directory doesn't re-decode every
 * image. The renderer reads the cache on directory mount to skip files
 * already known to lack GPS, and writes back after each attempt.
 */
export interface ExifProcessedRecord {
  path: string;
  /** 'ok' = file has GPS; 'none' = no GPS data (definitively). */
  status: 'ok' | 'none';
  /** Populated only when status === 'ok'. */
  lat: number | null;
  lng: number | null;
  /** Millisecond epoch when the result was recorded. */
  triedAt: number;
}

/** A configured location (root folder) Whale can browse. */
export interface WhaleLocation {
  id: string;
  name: string;
  /** Absolute path to the root directory. */
  path: string;
  type: LocationType;
  isReadOnly: boolean;
  /** ISO-8601 creation timestamp. */
  createdAt: string;
}

/**
 * Server-pushed index build progress (docs/04 §10). Mirrors the worker
 * protocol's progress event in `src/main/index-protocol.ts` — broadcast to
 * every window on `index:progress`; consumers filter by `rootPath`.
 */
export interface IndexProgressEvent {
  op: 'index:build' | 'fulltext:build';
  rootPath: string;
  phase: 'scan' | 'ingest' | 'extract' | 'delete';
  processed: number;
  total: number | null;
  /** Terminal event for the build — observers clear their progress UI. */
  done?: boolean;
}

/**
 * Server-pushed external-change event from the location fs.watchers
 * (docs/04 §10) — broadcast on `fs:dirChanged`. `paths` are relative to
 * `rootPath` (forward slashes); empty means the watch buffer overflowed and
 * anything may have changed.
 */
export interface DirChangedEvent {
  rootPath: string;
  paths: string[];
}

/**
 * Argument and result contracts of the `invoke` channels that have been moved
 * onto the typed bridge. A channel listed here is spelled **once**: the
 * `window.whale` method type (`IpcInvoke<'…'>` below), preload's
 * `invokeChannel`, and the main-side `typedHandle` (src/main/ipc/typed.ts) all
 * read their types from this table. Before, each channel was written out by
 * hand in three places that nothing kept in step.
 *
 * Grown one channel at a time — add a channel here when you next touch it.
 * The wire is still structured clone, not TypeScript: a handler keeps
 * validating whatever it passes on (paths go through the allowed-roots gate).
 */
export interface IpcChannels {
  'fs:listDirectory': { args: [dirPath: string]; result: DirEntry[] };
  'fs:readTextFile': { args: [filePath: string]; result: string };
  'app:getVersion': { args: []; result: string };
  'share:getStatus': { args: []; result: WinShareStatus };
  'share:apply': { args: [req: WinShareApplyRequest]; result: WinShareApplyResult };
  'share:describeLocation': { args: [locationPath: string]; result: ShareLocationRole | null };
  'share:getBoard': { args: [locationPath: string]; result: ShareBoard | null };
  'share:discoverHosts': { args: []; result: SmbHost[] };
  'share:listRemoteShares': { args: [host: string]; result: RemoteShareList };
  'share:connectShare': { args: [req: ShareConnectRequest]; result: ShareConnectResult };
  'share:getMessages': { args: [req: ShareMessagesRequest]; result: ShareMessagesView };
  'share:postMessage': { args: [req: SharePostRequest]; result: ShareMessagesView };
  'share:readMessages': { args: [req: ShareReadRequest]; result: ShareMessagesView };
  'share:deleteMessage': { args: [req: ShareDeleteRequest]; result: ShareMessagesView };
  'share:setMessageIdentity': { args: [req: ShareIdentityRequest]; result: ShareMessagesView };
}

/** The `window.whale` method shape for one channel of `IpcChannels`. */
export type IpcInvoke<C extends keyof IpcChannels> = (
  ...args: IpcChannels[C]['args']
) => Promise<IpcChannels[C]['result']>;

/**
 * The surface exposed on `window.whale` by preload.ts.
 * Mirrored here so both sides agree on the contract. Channels in
 * `IpcChannels` take their shape from that table; the rest are still spelled
 * out by hand here and in `preload.ts`.
 */
export interface WhaleApi {
  // Read / navigate
  parentDir: (dirPath: string) => Promise<string>;
  listDirectory: IpcInvoke<'fs:listDirectory'>;
  /** Recursively list entries under `dirPath` up to `maxDepth` levels deep. */
  listDirectoryRecursive: (
    dirPath: string,
    options?: { maxDepth?: number }
  ) => Promise<DirEntry[]>;
  readTextFile: IpcInvoke<'fs:readTextFile'>;
  /** Reads an arbitrary file as an ArrayBuffer (for creating blob URLs in the renderer). */
  readFile: (filePath: string) => Promise<ArrayBuffer>;
  /** Reads an arbitrary file as base64, encoded in Main to avoid a byte-array IPC payload. */
  readFileBase64: (filePath: string) => Promise<string>;
  openDirectoryDialog: () => Promise<string | null>;
  /** Shows the native file picker restricted to images. Returns null if cancelled. */
  openImageFileDialog: () => Promise<string | null>;

  /** Register configured location roots so main can confine writes to them. */
  setAllowedRoots: (roots: string[], readOnlyRoots?: string[]) => Promise<void>;

  // Mutations (reject on failure — never resolve success on error)
  rename: (oldPath: string, newPath: string) => Promise<void>;
  move: (oldPath: string, newPath: string) => Promise<void>;
  copy: (sourcePath: string, destPath: string) => Promise<void>;
  /**
   * Copy files/folders the user dragged in from the OS into `destDir`; never
   * overwrites. It takes the dropped `File` objects themselves: the preload
   * resolves each one to its path (Electron webUtils), so the renderer never
   * gets to hand main a source path it made up. A File the page built itself
   * (Blob / fetch) has no path and is skipped.
   */
  importExternalFiles: (
    files: File[],
    destDir: string
  ) => Promise<{ copied: number; errors: string[]; importedPaths: string[] }>;
  /**
   * `useTrash=false` erases for good, so main asks the user in a NATIVE dialog
   * unless the path was confirmed first (`confirmPermanentDelete`); a decline
   * rejects with `Error(DELETE_CANCELLED + ': …')`.
   */
  deletePath: (targetPath: string, useTrash?: boolean) => Promise<void>;
  /**
   * Native "Delete permanently?" prompt for the given paths, the one the main
   * process insists on before `deletePath(…, false)`. Answering Yes registers a
   * single-use consent per path (5 min), so the deletes that follow do not
   * prompt again; the renderer should use this instead of its own confirm
   * whenever it already knows the delete will be permanent.
   */
  confirmPermanentDelete: (paths: string[]) => Promise<boolean>;
  /**
   * Whether every given path sits on a volume with an OS Recycle Bin (Windows:
   * network shares and removable drives have none, where `deletePath(…, true)`
   * rejects with `Error(TRASH_UNAVAILABLE + ': …')`). Pure drive-type lookup,
   * no existence probe; cached per drive, so cheap to call per delete.
   */
  trashAvailable: (paths: string[]) => Promise<boolean>;
  createDirectory: (dirPath: string) => Promise<void>;
  createTextFile: (filePath: string, content: string) => Promise<void>;
  openNative: (targetPath: string) => Promise<void>;
  /**
   * Run a user-configured shell command (Settings → Commands) on a file/folder.
   * Main quotes the path + opens a terminal window; resolves `{ ok: true }`
   * once launched. Rejects with `Error(COMMAND_PATH_BLOCKED)` if the path can't
   * be safely substituted (e.g. `%` on Windows), or the assertWithinAllowedRoot
   * error if the path is outside a configured location.
   */
  runCommand: (template: string, targetPath: string) => Promise<{ ok: true }>;

  /**
   * Push the user's configured command templates to main. `runCommand` only
   * executes templates in the most recently pushed list (fail-closed), so a
   * compromised renderer cannot turn the channel into arbitrary shell exec.
   */
  setUserCommandTemplates: (templates: string[]) => Promise<void>;

  /**
   * Zips a directory into a sibling `<dir>.zip` (auto-suffixed if taken).
   * Resolves with the created archive's path. Reject on failure.
   */
  zipDirectory: (dirPath: string) => Promise<string>;

  /**
   * Zips an explicit set of entries (a multi-selection, all in one folder) into
   * the user-named `zipPath`. Rejects if `zipPath` already exists. Resolves with
   * the archive path.
   */
  zipEntries: (paths: string[], zipPath: string) => Promise<string>;

  /** Opens the OS recycle bin / trash. */
  openTrash: () => Promise<void>;

  /** Reveal a file/folder in the OS file manager. */
  revealPath: (targetPath: string) => Promise<void>;
  /**
   * H.23 P1-7: like `revealPath`, but additionally **selects / highlights**
   * the file inside its parent (Explorer highlight, Finder select, Nautilus
   * `--select`). Implementation uses `child_process.execFile` per platform
   * (`explorer /select` / `open -R` / `xdg-open` + `nautilus --select`
   * fallback) — see `main/ipc.ts` for the exact branch. Resolves when the
   * file-manager process is launched (not when the user closes the window);
   * Linux tools often exit immediately so the renderer can't observe a
   * "real" completion.
   */
  revealAndSelect: (targetPath: string) => Promise<void>;

  // EXIF / GPS extraction for the Mapique perspective.
  extractGps: (filePath: string) => Promise<{ lat: number; lng: number } | null>;
  // P3-4: EXIF extraction cache. Persists "already tried" results in
  // `index.db` so reopening a directory doesn't re-decode every image.
  loadExifProcessed: (rootPath: string) => Promise<ExifProcessedRecord[]>;
  /** Batched write — one IPC + one SQLite transaction per batch instead of
   *  per image (used by the Mapique folder EXIF extractor). */
  markExifProcessedMany: (
    rootPath: string,
    records: ExifProcessedRecord[]
  ) => Promise<void>;
  clearExifProcessed: (rootPath: string) => Promise<void>;

  // Index (Phase 2)
  buildLocationIndex: (rootPath: string) => Promise<{ count: number }>;
  /** Filename/path/tags fuzzy search via FTS5 (plan §6.6 P2). */
  queryIndex: (rootPath: string, q: string) => Promise<IndexEntry[]>;
  /** Structured (advanced) search compiled to SQL. */
  advancedIndex: (rootPath: string, q: SearchQuery) => Promise<IndexEntry[]>;
  /** Distinct tags across the index (for the advanced-search tag picker). */
  indexTags: (rootPath: string) => Promise<string[]>;
  /** Index status: row count, whether it has content (`ready`), and whether an
   *  index was ever built (`exists` — the flag incremental rebuilds gate on).
   *  `error` explains an index that cannot be used (`.whale` is a link); the
   *  status then reads as not built. */
  indexStatus: (
    rootPath: string
  ) => Promise<{ count: number; ready: boolean; exists: boolean; error?: string }>;
  /** Server-pushed build progress for `buildLocationIndex` /
   *  `buildFulltextIndex` (docs/04 §10). Returns an unsubscribe function. */
  onIndexProgress: (cb: (ev: IndexProgressEvent) => void) => () => void;
  /** Server-pushed external file changes under configured locations
   *  (docs/04 §10, fs.watch). Returns an unsubscribe function. */
  onDirChanged: (cb: (ev: DirChangedEvent) => void) => () => void;

  // Full-text index (Phase 2) — keyed by an arbitrary directory root.
  buildFulltextIndex: (rootPath: string) => Promise<{ count: number }>;
  searchFulltext: (rootPath: string, query: string) => Promise<FulltextHit[]>;
  hasFulltextIndex: (rootPath: string) => Promise<boolean>;
  /** Sync `settings.fulltextPaths` to main so the fs.watch layer can rebuild
   *  those indexes on external change (docs/04 §10). */
  syncFulltextPaths: (paths: string[]) => Promise<void>;

  // Sidecar metadata (`.whale/<file>.json`)
  readSidecarsDetailed: (
    dirPath: string,
    names: string[]
  ) => Promise<SidecarReadResult>;
  // H.24 R7: read sidecars for an arbitrary set of file paths in a single
  // round trip. The renderer (DirectoryContentContextProvider) groups the
  // recursive scan's flat entry list by parent directory, but the key in the
  // returned record is the FULL input path so that two same-named files in
  // different subdirs don't collide. Missing entries are omitted.
  readSidecardsForPathsDetailed: (
    filePaths: string[]
  ) => Promise<SidecarReadResult>;
  recoverCorruptSidecar: (
    request: RecoverCorruptSidecarRequest
  ) => Promise<RecoverCorruptSidecarResult>;
  writeSidecar: (filePath: string, meta: SidecarMeta) => Promise<void>;

  // Folder metadata (`.whale/wsm.json`) — read returns {} if absent; write
  // merges the given keys (never clobbers untouched fields).
  readFolderMeta: (dirPath: string) => Promise<FolderMeta>;
  writeFolderMeta: (
    dirPath: string,
    patch: Partial<FolderMeta>
  ) => Promise<void>;

  // Per-location tag library (`.whale/wtaglib.json`): the location's vocabulary
  // — currently just a free-form description per tag, editable from both the
  // right-side tag library panel and the file tray. One tag, one description
  // per location; descriptions are NOT inherited from a parent location.
  readTagLibrary: (locationRoot: string) => Promise<Record<string, string>>;
  setTagLibraryDescription: (
    locationRoot: string,
    tag: string,
    description: string
  ) => Promise<void>;
  clearTagLibraryDescription: (
    locationRoot: string,
    tag: string
  ) => Promise<void>;

  // File thumbnails (`.whale/thumbs/<file>.jpg`): `getThumbnail` returns the
  // cached data: URL, generating the thumbnail first when there is none yet
  // (null when the file yields no thumbnail). See plan §6.6 P1.
  getThumbnail: (filePath: string) => Promise<string | null>;

  // Folder thumbnails / backgrounds (`wst.jpg` / `wsb.jpg`).
  loadFolderThumbnail: (dirPath: string) => Promise<string | null>;
  loadFolderBackground: (dirPath: string) => Promise<string | null>;
  setFolderThumbnail: (dirPath: string, sourcePath: string) => Promise<void>;
  setFolderBackground: (dirPath: string, sourcePath: string) => Promise<void>;
  clearFolderThumbnail: (dirPath: string) => Promise<void>;
  clearFolderBackground: (dirPath: string) => Promise<void>;

  // Phase 4 — Extension system (viewers / editors / revisions)
  loadExtensionRegistry: () => Promise<ExtensionRegistry | null>;
  /** Deletes one revision. `filePath` binds the revision to its owner file. */
  deleteRevision: (filePath: string, revisionPath: string) => Promise<void>;
  writeFileWithRevision: (filePath: string, content: string) => Promise<void>;
  listRevisions: (filePath: string) => Promise<RevisionInfo[]>;
  restoreRevision: (
    filePath: string,
    revisionPath: string
  ) => Promise<void>;
  cleanupRevisions: (maxAgeDays: number) => Promise<void>;
  /** Read the libheif-js wasm bundled into the heic-viewer extension, so it can
   *  be passed to emscripten as `wasmBinary` (see the heic-viewer getLibheif()
   *  loader). */
  getHeicWasm: () => Promise<ArrayBuffer>;
  /** Native "save as" dialog for images; resolves to the chosen path or null. */
  saveImageDialog: (defaultPath: string) => Promise<string | null>;
  /** Write a base64-encoded file (e.g. an exported chart image) to disk. */
  writeBinaryFile: (filePath: string, base64: string) => Promise<void>;
  /** Capture a rectangle of the focused BrowserWindow as a base64 PNG.
   *  Used to export perspectives that cannot be read from canvas due to
   *  cross-origin content (Leaflet tiles, React Flow DOM/SVG). */
  captureRegion: (rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) => Promise<string>;
  /** Frameless title-bar window controls (minimize / maximize-toggle / close). */
  windowMinimize: () => Promise<void>;
  windowMaximizeToggle: () => Promise<void>;
  windowClose: () => Promise<void>;
  windowIsMaximized: () => Promise<boolean>;
  /** Subscribe to maximize state changes (for the toggle button icon). Returns an unsubscribe. */
  onWindowMaximizeChange: (callback: (maximized: boolean) => void) => () => void;
  /** Start a native OS drag of a file (Electron webContents.startDrag) so it can
   *  be dropped into sandboxed extension iframes (e.g. an image into Excalidraw).
   *  Fire-and-forget; must be called during the renderer's dragstart. */
  startFileDrag: (filePath: string) => void;

  // Local MCP server (Settings → Integrations). Config is main-process
  // owned (docs/21); these poll status and push decisions only.
  /** Snapshot: running / port / endpoint / token / readOnly / sessions. */
  mcpGetStatus: () => Promise<McpStatus>;
  /** Bring the listener up/down to match. Resolves fresh status. */
  mcpSetEnabled: (enabled: boolean) => Promise<McpStatus>;
  /** Read-only mode refuses every mutating tool call. */
  mcpSetReadOnly: (readOnly: boolean) => Promise<McpStatus>;
  /** New bearer token (invalidates configured clients until updated). */
  mcpRegenerateToken: () => Promise<McpStatus>;
  /** Answer a pushed approval request (from onMcpApprovalRequest). */
  mcpResolveApproval: (
    reqId: string,
    allowed: boolean
  ) => Promise<{ ok: true; settled: boolean }>;
  /** Unanswered approval requests (dialog remount after a reload). */
  mcpPendingApprovals: () => Promise<McpApprovalRequest[]>;
  /** Subscribe to write-op approval requests. Returns unsubscribe. */
  onMcpApprovalRequest: (cb: (req: McpApprovalRequest) => void) => () => void;
  /** Remove the in-app copy after any approval surface settles a request. */
  onMcpApprovalSettled: (
    cb: (settlement: McpApprovalSettlement) => void
  ) => () => void;
  /** Subscribe to approved location additions. Returns unsubscribe. */
  onMcpAddLocationRequest: (
    cb: (req: McpAddLocationRequest) => void
  ) => () => void;
  /** Acknowledge that the location was persisted and its roots were synced. */
  mcpCompleteAddLocation: (
    reqId: string,
    error?: string
  ) => Promise<{ ok: true; settled: boolean }>;

  // Windows folder sharing (Settings → Folder sharing, docs/22). Main owns
  // the intended state; apply raises one UAC prompt and makes Windows match.
  /** Persisted intent next to what Windows currently has. */
  getWinShareStatus: () => Promise<WinShareStatus>;
  /** Apply the whole draft; creating or changing accounts needs the password set. */
  applyWinShare: (req: WinShareApplyRequest) => Promise<WinShareApplyResult>;
  /** How a location relates to sharing (the shared folder, or somebody else's share); null for an ordinary one. */
  describeShareLocation: (locationPath: string) => Promise<ShareLocationRole | null>;
  /** What the share board shows for a location; null for an ordinary one. */
  getShareBoard: (locationPath: string) => Promise<ShareBoard | null>;
  /** Computers of the local network that answer on the SMB port. */
  discoverShareHosts: () => Promise<SmbHost[]>;
  /** The disk shares of another computer. */
  listRemoteShares: (host: string) => Promise<RemoteShareList>;
  /** Open a session to another computer's share; the password is handed to Windows, not stored by WhaleTag. */
  connectShare: (req: ShareConnectRequest) => Promise<ShareConnectResult>;
  // Messages of a shared folder (docs/22 §8). Every call returns the panel's
  // whole view; `file` in a request narrows the messages to one file.
  getShareMessages: (req: ShareMessagesRequest) => Promise<ShareMessagesView>;
  postShareMessage: (req: SharePostRequest) => Promise<ShareMessagesView>;
  readShareMessages: (req: ShareReadRequest) => Promise<ShareMessagesView>;
  deleteShareMessage: (req: ShareDeleteRequest) => Promise<ShareMessagesView>;
  /** Choose the account this WhaleTag posts as on somebody else's share. */
  setShareMessageIdentity: (req: ShareIdentityRequest) => Promise<ShareMessagesView>;

  /**
   * Lifecycle hook: the main process fires this right before the window closes
   * so the renderer can flush redux-persist (settings, locations, etc.) before
   * the renderer is torn down. The callback should be async and call
   * `flushComplete()` when done so the main process can finish quitting.
   */
  onBeforeUnloadFlush: (cb: () => void | Promise<void>) => () => void;
  /** Notify the main process that the renderer has finished flushing state. */
  flushComplete: () => void;
  /** Ask the main process to close the window (triggers graceful flush). */
  requestQuit: () => void;

  /**
   * Redux-persist storage backed by the main process. localStorage is not
   * reliable in Electron because Chromium flushes it asynchronously; this
   * writes to a JSON file synchronously on disk before returning.
   */
  persistRead: (key: string) => Promise<string | null>;
  persistWrite: (key: string, value: string) => Promise<void>;
  persistDelete: (key: string) => Promise<void>;

  /**
   * The app version string from the packaged app's `package.json`
   * (`app.getVersion()`). Used by the Settings → About section. Authoritative
   * source lives in the main process so dev and packaged builds report their
   * own version without the renderer needing to import package.json.
   */
  appGetVersion: IpcInvoke<'app:getVersion'>;

  /**
   * Best-effort diagnostics: report a renderer-side failure (boot watchdog,
   * global `error` / `unhandledrejection`, or the React error boundary) so main
   * can append it to `<userData>/crash.log` next to process crashes.
   * Fire-and-forget — the renderer may be in a broken state; main sanitizes the
   * payload and never throws back.
   */
  reportRendererError: (detail: string) => void;

  // ---------------------------------------------------------------------
  // Phase 6 — Application auto-update (electron-updater + GitHub Releases).
  // Main calls `initAutoUpdater()` on `whenReady`; renderer drives check /
  // download / install through these. The startup-delayed auto-check fires
  // `update-available` automatically when a newer version is found.
  // ---------------------------------------------------------------------
  /**
   * Resolve a remote update descriptor (newer | none | unsupported | error).
   * `unsupported` in dev (`!app.isPackaged`) — there's no `app-update.yml`
   * outside a packaged build, so the IPC handler short-circuits instead of
   * touching the network.
   */
  appCheckForUpdates: () => Promise<AppUpdateCheckResult>;
  /** Begin downloading the previously-detected update. Idempotent per session. */
  appDownloadUpdate: () => Promise<AppUpdateDownloadResult>;
  /**
   * Push the Settings → About "check at startup" flag to the main process.
   * Main previously always ran the startup check with its enabled default, so
   * the toggle only changed the UI. Also (dis)arms an already-scheduled check.
   */
  appSetAutoUpdateCheck: (enabled: boolean) => Promise<void>;
  /**
   * Quit the app now and run the update installer on exit. NSIS / macOS
   * updater expects to terminate the running app to swap the bundle in,
   * so the call is by design destructive — the renderer must gate it behind
   * an explicit user confirmation ("Restart to install" button).
   */
  appQuitAndInstall: () => void;
  /**
   * Subscribe to update events. Returns an unsubscribe. Channels:
   *   `available`  — newer version found, payload is `AppUpdateInfo`.
   *   `progress`   — periodic during download (0..100).
   *   `downloaded` — installer ready; renderer should swap the "Check"
   *                  button for "Restart to install".
   *   `error`     — string message; renderer surfaces a toast.
   */
  onAppUpdateEvent: (
    channel: 'available' | 'progress' | 'downloaded' | 'error',
    callback: (
      data:
        | AppUpdateAvailablePayload
        | AppUpdateProgressPayload
        | AppUpdateInfoPayload
        | string
    ) => void
  ) => () => void;
}

/** Subset of `electron-updater.UpdateInfo` needed by the renderer. */
export interface AppUpdateInfo {
  version: string;
  releaseDate?: string;
  releaseNotes?: string;
}

export type AppUpdateCheckResult =
  | { kind: 'update-available'; info: AppUpdateInfo }
  | { kind: 'no-update'; current: string }
  | { kind: 'unsupported' }
  | { kind: 'error'; error: string };

export type AppUpdateDownloadResult =
  | { kind: 'downloading' }
  | { kind: 'error'; error: string };

export type AppUpdateAvailablePayload = AppUpdateInfo;
export interface AppUpdateProgressPayload {
  percent: number;
  bytesPerSecond: number;
  transferred: number;
  total: number;
}
export type AppUpdateInfoPayload = AppUpdateInfo;
