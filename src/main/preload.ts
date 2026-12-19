import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  WhaleApi,
  AppUpdateAvailablePayload,
  AppUpdateProgressPayload,
  AppUpdateInfoPayload,
  IndexProgressEvent,
  DirChangedEvent,
  RecoverCorruptSidecarRequest,
  IpcChannels,
} from '../shared/ipc-types';

/** Payloads the main process pushes per update channel — mirrors the
 *  `onAppUpdateEvent` callback contract in `WhaleApi` so the preload bridge
 *  stays in lockstep with the interface. */
type AppUpdateEventPayload =
  | AppUpdateAvailablePayload
  | AppUpdateProgressPayload
  | AppUpdateInfoPayload
  | string;
import type { SidecarMeta, FolderMeta } from '../shared/whale-meta';
import type { SearchQuery } from '../shared/search-query';
import type {
  ShareDeleteRequest,
  ShareIdentityRequest,
  ShareMessagesRequest,
  SharePostRequest,
  ShareReadRequest,
} from '../shared/share-messages';
import type {
  McpAddLocationRequest,
  McpApprovalRequest,
  McpApprovalSettlement,
} from '../shared/mcp-types';
import type {
  ExtensionRegistry,
  RevisionInfo,
} from '../shared/extension-types';

/**
 * `ipcRenderer.invoke` for a channel listed in `IpcChannels`
 * (shared/ipc-types.ts): the arguments are checked against the contract at
 * compile time — the same definition `WhaleApi` and the main-side
 * `typedHandle` compile against. At runtime this is `invoke` itself.
 */
function invokeChannel<C extends keyof IpcChannels>(
  channel: C,
  ...args: IpcChannels[C]['args']
): Promise<IpcChannels[C]['result']> {
  return ipcRenderer.invoke(channel, ...args);
}

/**
 * Preload bridge: the ONLY channel between the (untrusted) renderer and the
 * (privileged) main process. Runs with contextIsolation enabled, so the
 * renderer never touches Node/Electron directly — only the `window.whale`
 * surface defined here.
 *
 * Every method is a thin `ipcRenderer.invoke` over a channel handled by the
 * domain modules under ipc/.
 */
const whaleApi: WhaleApi = {
  // Read / navigate
  parentDir: (dirPath: string) =>
    ipcRenderer.invoke('fs:parentDir', dirPath),
  listDirectory: (dirPath: string) =>
    invokeChannel('fs:listDirectory', dirPath),
  listDirectoryRecursive: (dirPath: string, options?: { maxDepth?: number }) =>
    ipcRenderer.invoke('fs:listDirectoryRecursive', dirPath, options),
  readTextFile: (filePath: string) =>
    invokeChannel('fs:readTextFile', filePath),
  readFile: (filePath: string) => ipcRenderer.invoke('fs:readFile', filePath),
  readFileBase64: (filePath: string) =>
    ipcRenderer.invoke('fs:readFileBase64', filePath),
  openDirectoryDialog: () => ipcRenderer.invoke('dialog:openDirectory'),
  openImageFileDialog: () => ipcRenderer.invoke('dialog:openImageFile'),

  // Lets the renderer register its configured location roots so the main
  // process can confine writes to them (defense-in-depth).
  setAllowedRoots: (roots: string[], readOnlyRoots?: string[]) =>
    ipcRenderer.invoke('fs:setAllowedRoots', roots, readOnlyRoots),

  // Mutations
  rename: (oldPath: string, newPath: string) =>
    ipcRenderer.invoke('fs:rename', oldPath, newPath),
  move: (oldPath: string, newPath: string) =>
    ipcRenderer.invoke('fs:move', oldPath, newPath),
  copy: (sourcePath: string, destPath: string) =>
    ipcRenderer.invoke('fs:copy', sourcePath, destPath),
  // Drag-in import. The preload resolves each dropped File to its path with
  // webUtils (File.path is gone in Electron ≥32) and is the ONLY place a
  // source path for `fs:importExternal` can originate: the renderer passes
  // File objects, never strings, so it cannot name an arbitrary file to copy
  // into a location (docs/13 §10). A File the page assembled itself has no
  // path and is dropped here.
  importExternalFiles: (files: File[], destDir: string) => {
    const sources: string[] = [];
    for (const file of files) {
      const resolved = webUtils.getPathForFile(file);
      if (resolved) sources.push(resolved);
    }
    return ipcRenderer.invoke('fs:importExternal', sources, destDir);
  },
  deletePath: (targetPath: string, useTrash?: boolean) =>
    ipcRenderer.invoke('fs:delete', targetPath, useTrash),
  confirmPermanentDelete: (paths: string[]) =>
    ipcRenderer.invoke('fs:confirmPermanentDelete', paths),
  trashAvailable: (paths: string[]) =>
    ipcRenderer.invoke('fs:trashAvailable', paths),
  createDirectory: (dirPath: string) =>
    ipcRenderer.invoke('fs:mkdir', dirPath),
  createTextFile: (filePath: string, content: string) =>
    ipcRenderer.invoke('fs:createTextFile', filePath, content),
  openNative: (targetPath: string) =>
    ipcRenderer.invoke('fs:openNative', targetPath),
  runCommand: (template: string, targetPath: string) =>
    ipcRenderer.invoke('shell:runCommand', template, targetPath),
  // Allow-list for `runCommand`: pushed whenever Settings → Commands changes.
  setUserCommandTemplates: (templates: string[]) =>
    ipcRenderer.invoke('shell:setCommandTemplates', templates),

  // Zip a folder into a sibling `<dir>.zip`; resolves with the archive path.
  zipDirectory: (dirPath: string) =>
    ipcRenderer.invoke('fs:zipDirectory', dirPath),

  // Zip a set of selected entries into a user-named archive.
  zipEntries: (paths: string[], zipPath: string) =>
    ipcRenderer.invoke('fs:zipEntries', paths, zipPath),

  // Opens the OS recycle bin / trash so the user can find deleted files.
  openTrash: () => ipcRenderer.invoke('shell:openTrash'),

  // Reveal a file/folder in the OS file manager.
  revealPath: (targetPath: string) =>
    ipcRenderer.invoke('shell:revealPath', targetPath),
  // H.23 P1-7: highlight the file inside its parent (Explorer/Finder/Nautilus).
  revealAndSelect: (targetPath: string) =>
    ipcRenderer.invoke('shell:revealAndSelect', targetPath),

  // EXIF / GPS extraction for the Mapique perspective.
  extractGps: (filePath: string) => ipcRenderer.invoke('exif:extractGps', filePath),
  // P3-4: EXIF extraction cache persisted in `index.db`.
  loadExifProcessed: (rootPath: string) =>
    ipcRenderer.invoke('exif:load-processed', rootPath),
  markExifProcessedMany: (rootPath: string, records: unknown) =>
    ipcRenderer.invoke('exif:mark-processed-many', rootPath, records),
  clearExifProcessed: (rootPath: string) =>
    ipcRenderer.invoke('exif:clear-processed', rootPath),

  // Index (SQLite — plan §6.6 P2)
  buildLocationIndex: (rootPath: string) =>
    ipcRenderer.invoke('index:build', rootPath),
  queryIndex: (rootPath: string, q: string) =>
    ipcRenderer.invoke('index:query', rootPath, q),
  advancedIndex: (rootPath: string, q: SearchQuery) =>
    ipcRenderer.invoke('index:advanced', rootPath, q),
  indexTags: (rootPath: string) =>
    ipcRenderer.invoke('index:tags', rootPath),
  indexStatus: (rootPath: string) =>
    ipcRenderer.invoke('index:status', rootPath),

  // Full-text index
  buildFulltextIndex: (rootPath: string) =>
    ipcRenderer.invoke('fulltext:build', rootPath),
  searchFulltext: (rootPath: string, query: string) =>
    ipcRenderer.invoke('fulltext:search', rootPath, query),
  hasFulltextIndex: (rootPath: string) =>
    ipcRenderer.invoke('fulltext:has', rootPath),
  syncFulltextPaths: (paths: string[]) =>
    ipcRenderer.invoke('fulltext:syncPaths', paths),

  // Sidecar metadata
  readSidecarsDetailed: (dirPath: string, names: string[]) =>
    ipcRenderer.invoke('sidecar:readManyDetailed', dirPath, names),
  readSidecardsForPathsDetailed: (filePaths: string[]) =>
    ipcRenderer.invoke('sidecar:readForPathsDetailed', filePaths),
  recoverCorruptSidecar: (request: RecoverCorruptSidecarRequest) =>
    ipcRenderer.invoke('sidecar:recoverCorrupt', request),
  writeSidecar: (filePath: string, meta: SidecarMeta) =>
    ipcRenderer.invoke('sidecar:write', filePath, meta),

  // Folder metadata
  readFolderMeta: (dirPath: string) =>
    ipcRenderer.invoke('folderMeta:read', dirPath),
  writeFolderMeta: (dirPath: string, patch: Partial<FolderMeta>) =>
    ipcRenderer.invoke('folderMeta:write', dirPath, patch),

  // Per-location tag library (`.whale/wtaglib.json`)
  readTagLibrary: (locationRoot: string) =>
    ipcRenderer.invoke('tagLibrary:read', locationRoot),
  setTagLibraryDescription: (
    locationRoot: string,
    tag: string,
    description: string
  ) =>
    ipcRenderer.invoke(
      'tagLibrary:setDescription',
      locationRoot,
      tag,
      description
    ),
  clearTagLibraryDescription: (locationRoot: string, tag: string) =>
    ipcRenderer.invoke('tagLibrary:clearDescription', locationRoot, tag),

  // File thumbnails
  getThumbnail: (filePath: string) =>
    ipcRenderer.invoke('thumbnail:get', filePath),

  // Folder thumbnails / backgrounds
  loadFolderThumbnail: (dirPath: string) =>
    ipcRenderer.invoke('thumbnail:loadFolder', dirPath),
  loadFolderBackground: (dirPath: string) =>
    ipcRenderer.invoke('thumbnail:loadFolderBackground', dirPath),
  setFolderThumbnail: (dirPath: string, sourcePath: string) =>
    ipcRenderer.invoke('thumbnail:setFolderThumbnail', dirPath, sourcePath),
  setFolderBackground: (dirPath: string, sourcePath: string) =>
    ipcRenderer.invoke('thumbnail:setFolderBackground', dirPath, sourcePath),
  clearFolderThumbnail: (dirPath: string) =>
    ipcRenderer.invoke('thumbnail:clearFolderThumbnail', dirPath),
  clearFolderBackground: (dirPath: string) =>
    ipcRenderer.invoke('thumbnail:clearFolderBackground', dirPath),

  // Phase 4 — Extension system (viewers / editors / revisions)
  loadExtensionRegistry: () =>
    ipcRenderer.invoke('ext:loadRegistry') as Promise<ExtensionRegistry | null>,
  deleteRevision: (filePath: string, revisionPath: string) =>
    ipcRenderer.invoke('ext:deleteRevision', filePath, revisionPath),
  writeFileWithRevision: (filePath: string, content: string) =>
    ipcRenderer.invoke('ext:writeFile', filePath, content),
  listRevisions: (filePath: string) =>
    ipcRenderer.invoke('ext:listRevisions', filePath) as Promise<RevisionInfo[]>,
  restoreRevision: (filePath: string, revisionPath: string) =>
    ipcRenderer.invoke('ext:restoreRevision', filePath, revisionPath),
  cleanupRevisions: (maxAgeDays: number) =>
    ipcRenderer.invoke('ext:cleanupRevisions', maxAgeDays),
  getHeicWasm: () => ipcRenderer.invoke('ext:getHeicWasm'),

  saveImageDialog: (defaultPath: string) =>
    ipcRenderer.invoke('dialog:saveImage', defaultPath),
  writeBinaryFile: (filePath: string, base64: string) =>
    ipcRenderer.invoke('fs:writeBinaryFile', filePath, base64),
  captureRegion: (rect: { x: number; y: number; width: number; height: number }) =>
    ipcRenderer.invoke('window:captureRegion', rect),
  // Frameless title-bar window controls.
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowMaximizeToggle: () => ipcRenderer.invoke('window:maximizeToggle'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowIsMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  onWindowMaximizeChange: (
    callback: (maximized: boolean) => void
  ): (() => void) => {
    const listener = (_event: unknown, maximized: boolean): void =>
      callback(maximized);
    ipcRenderer.on('window:maximizeChange', listener);
    return () => ipcRenderer.off('window:maximizeChange', listener);
  },
  startFileDrag: (filePath: string) =>
    ipcRenderer.send('drag:startFile', filePath),

  // Local MCP server (docs/21) — status polling + approval decisions.
  mcpGetStatus: () => ipcRenderer.invoke('mcp:getStatus'),
  mcpSetEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('mcp:setEnabled', enabled),
  mcpSetReadOnly: (readOnly: boolean) =>
    ipcRenderer.invoke('mcp:setReadOnly', readOnly),
  mcpRegenerateToken: () => ipcRenderer.invoke('mcp:regenerateToken'),
  mcpResolveApproval: (reqId: string, allowed: boolean) =>
    ipcRenderer.invoke('mcp:resolveApproval', reqId, allowed),
  mcpPendingApprovals: () => ipcRenderer.invoke('mcp:pendingApprovals'),
  onMcpApprovalRequest: (cb: (req: McpApprovalRequest) => void) => {
    const listener = (_e: unknown, payload: McpApprovalRequest): void =>
      cb(payload);
    ipcRenderer.on('mcp:approvalRequest', listener);
    return () => ipcRenderer.off('mcp:approvalRequest', listener);
  },
  onMcpApprovalSettled: (cb: (settlement: McpApprovalSettlement) => void) => {
    const listener = (
      _e: unknown,
      settlement: McpApprovalSettlement
    ): void => cb(settlement);
    ipcRenderer.on('mcp:approvalSettled', listener);
    return () => ipcRenderer.off('mcp:approvalSettled', listener);
  },
  onMcpAddLocationRequest: (cb: (req: McpAddLocationRequest) => void) => {
    const listener = (_e: unknown, payload: McpAddLocationRequest): void =>
      cb(payload);
    ipcRenderer.on('mcp:addLocation', listener);
    return () => ipcRenderer.off('mcp:addLocation', listener);
  },
  mcpCompleteAddLocation: (reqId: string, error?: string) =>
    ipcRenderer.invoke('mcp:completeAddLocation', reqId, error),

  // Windows folder sharing (docs/22): read-only status + one UAC-gated apply.
  getWinShareStatus: () => invokeChannel('share:getStatus'),
  applyWinShare: (req) => invokeChannel('share:apply', req),
  // The share board of a location, and finding / opening the shares of other computers.
  describeShareLocation: (locationPath) => invokeChannel('share:describeLocation', locationPath),
  getShareBoard: (locationPath) => invokeChannel('share:getBoard', locationPath),
  discoverShareHosts: () => invokeChannel('share:discoverHosts'),
  listRemoteShares: (host) => invokeChannel('share:listRemoteShares', host),
  connectShare: (req) => invokeChannel('share:connectShare', req),
  // Messages of a shared folder; each call answers with the panel's whole view.
  getShareMessages: (req: ShareMessagesRequest) => invokeChannel('share:getMessages', req),
  postShareMessage: (req: SharePostRequest) => invokeChannel('share:postMessage', req),
  readShareMessages: (req: ShareReadRequest) => invokeChannel('share:readMessages', req),
  deleteShareMessage: (req: ShareDeleteRequest) => invokeChannel('share:deleteMessage', req),
  setShareMessageIdentity: (req: ShareIdentityRequest) =>
    invokeChannel('share:setMessageIdentity', req),

  onIndexProgress: (cb: (ev: IndexProgressEvent) => void) => {
    const listener = (_e: unknown, payload: IndexProgressEvent): void =>
      cb(payload);
    ipcRenderer.on('index:progress', listener);
    return () => ipcRenderer.off('index:progress', listener);
  },
  onDirChanged: (cb: (ev: DirChangedEvent) => void) => {
    const listener = (_e: unknown, payload: DirChangedEvent): void =>
      cb(payload);
    ipcRenderer.on('fs:dirChanged', listener);
    return () => ipcRenderer.off('fs:dirChanged', listener);
  },

  // Lifecycle: let the renderer flush redux-persist before the window closes.
  onBeforeUnloadFlush: (cb: () => void | Promise<void>) => {
    const listener = (): void => void cb();
    ipcRenderer.on('app:request-flush', listener);
    return () => ipcRenderer.off('app:request-flush', listener);
  },
  flushComplete: () => ipcRenderer.send('app:flush-complete'),
  requestQuit: () => ipcRenderer.send('app:request-quit'),

  // Redux-persist storage backed by main-process JSON file IO (async invoke).
  persistRead: (key: string) => ipcRenderer.invoke('persist:read', key),
  persistWrite: (key: string, value: string) =>
    ipcRenderer.invoke('persist:write', key, value),
  persistDelete: (key: string) =>
    ipcRenderer.invoke('persist:delete', key),

  // Application auto-update (electron-updater + GitHub Releases). The
  // main-side state machine lives in `auto-update.ts`; preload is a thin
  // bridge to the IPC channels declared in the `WhaleApi` interface.
  appGetVersion: () => invokeChannel('app:getVersion'),
  appCheckForUpdates: () => ipcRenderer.invoke('app:update-check'),
  appDownloadUpdate: () => ipcRenderer.invoke('app:update-download'),
  // The About toggle lived only in redux-persist; main never saw it, so the
  // startup check fired even when the user had turned it off. Pushed on
  // mount and on every change (see UpdateSection).
  appSetAutoUpdateCheck: (enabled: boolean) =>
    ipcRenderer.invoke('app:update-set-auto-check', enabled),
  appQuitAndInstall: () => ipcRenderer.send('app:update-quit-and-install'),
  // Fire-and-forget diagnostics: renderer boot/global errors land in the same
  // `<userData>/crash.log` as process crashes (see renderer/services/boot-guard).
  reportRendererError: (detail: string) =>
    ipcRenderer.send('app:report-renderer-error', detail),
  onAppUpdateEvent: (
    channel: 'available' | 'progress' | 'downloaded' | 'error',
    callback: (data: AppUpdateEventPayload) => void
  ) => {
    const wireChannel = `app:update-${channel}`;
    const listener = (_e: unknown, payload: unknown): void =>
      callback(payload as AppUpdateEventPayload);
    ipcRenderer.on(wireChannel, listener);
    return () => ipcRenderer.off(wireChannel, listener);
  },
};

contextBridge.exposeInMainWorld('whale', whaleApi);
