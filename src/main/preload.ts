import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  WhaleApi,
  AppUpdateAvailablePayload,
  AppUpdateProgressPayload,
  AppUpdateInfoPayload,
  IndexProgressEvent,
  DirChangedEvent,
  ExifProcessedRecord,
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
import type { DirectoryEnd } from '../shared/directory-stream';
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
 * Every `invoke` method goes through `invokeChannel`, so the channel, its
 * arguments and its result are the contract the main-side `typedHandle`
 * registers under. Event subscriptions and fire-and-forget calls stay plain
 * `ipcRenderer.on` / `send`.
 */
let nextPreviewId = 0;
const whaleApi: WhaleApi = {
  // Read / navigate
  parentDir: (dirPath) => invokeChannel('fs:parentDir', dirPath),
  directorySnapshot: async (dirPath, options, onPreview) => {
    if (!onPreview) return invokeChannel('fs:directorySnapshot', dirPath, options);
    const id = ++nextPreviewId;
    let received = 0;
    let expected = 0;
    let finish: (() => void) | undefined;
    const receive = (_event: Electron.IpcRendererEvent, token: number, snapshot: string) => {
      if (token !== id) return;
      onPreview(snapshot);
      received++;
      if (received === expected) finish?.();
    };
    ipcRenderer.on('fs:directoryPreview', receive);
    try {
      const result = await invokeChannel('fs:directorySnapshot', dirPath, options, id);
      // The invoke reply can overtake senderFrame.send, especially during
      // concurrent scans. Only parse the small acknowledgement, never a
      // full array. On timeout the renderer detects the gap and re-reads.
      if (result[0] === '{') {
        expected = (JSON.parse(result) as DirectoryEnd).messages;
        if (received < expected) {
          await new Promise<void>((resolve) => {
            const timeout = setTimeout(resolve, 250);
            finish = () => {
              clearTimeout(timeout);
              resolve();
            };
          });
        }
      }
      return result;
    } finally {
      ipcRenderer.off('fs:directoryPreview', receive);
    }
  },
  directoryChanges: (dirPath, names, showHiddenFiles) =>
    invokeChannel('fs:directoryChanges', dirPath, names, showHiddenFiles),
  // `options` is omitted from the wire when the caller sends none, so an
  // uncapped listing keeps the plain `[dirPath]` argument shape.
  listDirectory: (dirPath, options) =>
    options === undefined
      ? invokeChannel('fs:listDirectory', dirPath)
      : invokeChannel('fs:listDirectory', dirPath, options),
  listDirectoryRecursive: (dirPath, options) =>
    invokeChannel('fs:listDirectoryRecursive', dirPath, options),
  readTextFile: (filePath) => invokeChannel('fs:readTextFile', filePath),
  // (`fs:readFile`, the byte-array read every consumer has moved off — the
  // `whale-file://` protocol streams, base64 carries the rest — is gone.)
  readFileBase64: (filePath) => invokeChannel('fs:readFileBase64', filePath),
  openDirectoryDialog: () => invokeChannel('dialog:openDirectory'),
  openImageFileDialog: () => invokeChannel('dialog:openImageFile'),
  createSampleLocation: (language) => invokeChannel('onboarding:createSampleLocation', language),
  upgradeSampleLocation: (language) => invokeChannel('onboarding:upgradeSampleLocation', language),
  listLegacyGuides: () => invokeChannel('onboarding:listLegacyGuides'),
  confirmLegacyGuide: (token) => invokeChannel('onboarding:confirmLegacyGuide', token),

  // Lets the renderer register its configured location roots so the main
  // process can confine writes to them (defense-in-depth).
  setAllowedRoots: (roots, readOnlyRoots) =>
    invokeChannel('fs:setAllowedRoots', roots, readOnlyRoots),
  checkLocationRoot: (rootPath) => invokeChannel('fs:checkLocationRoot', rootPath),

  // Mutations
  rename: (oldPath: string, newPath: string) =>
    invokeChannel('fs:rename', oldPath, newPath),
  move: (oldPath: string, newPath: string) =>
    invokeChannel('fs:move', oldPath, newPath),
  copy: (sourcePath: string, destPath: string) =>
    invokeChannel('fs:copy', sourcePath, destPath),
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
    return invokeChannel('fs:importExternal', sources, destDir);
  },
  writeClipboardFiles: (paths: string[]) =>
    invokeChannel('clipboard:writeFiles', paths),
  hasClipboardFiles: () => invokeChannel('clipboard:hasFiles'),
  importClipboardFiles: (destDir: string, preferInternal: boolean) =>
    invokeChannel('clipboard:importFiles', destDir, preferInternal),
  deletePath: (targetPath: string, useTrash?: boolean) =>
    invokeChannel('fs:delete', targetPath, useTrash),
  confirmPermanentDelete: (paths: string[]) =>
    invokeChannel('fs:confirmPermanentDelete', paths),
  trashAvailable: (paths: string[]) =>
    invokeChannel('fs:trashAvailable', paths),
  createDirectory: (dirPath: string) =>
    invokeChannel('fs:mkdir', dirPath),
  createTextFile: (filePath: string, content: string) =>
    invokeChannel('fs:createTextFile', filePath, content),
  openNative: (targetPath: string) =>
    invokeChannel('fs:openNative', targetPath),
  runCommand: (template: string, targetPath: string) =>
    invokeChannel('shell:runCommand', template, targetPath),
  // Allow-list for `runCommand`: pushed whenever Settings → Commands changes.
  setUserCommandTemplates: (templates: string[]) =>
    invokeChannel('shell:setCommandTemplates', templates),

  // Zip a folder into a sibling `<dir>.zip`; resolves with the archive path.
  zipDirectory: (dirPath: string) =>
    invokeChannel('fs:zipDirectory', dirPath),

  // Zip a set of selected entries into a user-named archive.
  zipEntries: (paths: string[], zipPath: string) =>
    invokeChannel('fs:zipEntries', paths, zipPath),

  // Opens the OS recycle bin / trash so the user can find deleted files.
  openTrash: () => invokeChannel('shell:openTrash'),

  // Reveal a file/folder in the OS file manager.
  revealPath: (targetPath: string) =>
    invokeChannel('shell:revealPath', targetPath),
  // H.23 P1-7: highlight the file inside its parent (Explorer/Finder/Nautilus).
  revealAndSelect: (targetPath: string) =>
    invokeChannel('shell:revealAndSelect', targetPath),

  // EXIF / GPS extraction for the Mapique perspective.
  extractGps: (filePath: string) => invokeChannel('exif:extractGps', filePath),
  // P3-4: EXIF extraction cache persisted in `index.db`.
  loadExifProcessed: (rootPath: string) =>
    invokeChannel('exif:load-processed', rootPath),
  markExifProcessedMany: (rootPath: string, records: ExifProcessedRecord[]) =>
    invokeChannel('exif:mark-processed-many', rootPath, records),
  clearExifProcessed: (rootPath: string) =>
    invokeChannel('exif:clear-processed', rootPath),

  // Index (SQLite — plan §6.6 P2)
  buildLocationIndex: (rootPath: string) =>
    invokeChannel('index:build', rootPath),
  queryIndex: (rootPath: string, q: string) =>
    invokeChannel('index:query', rootPath, q),
  advancedIndex: (rootPath: string, q: SearchQuery) =>
    invokeChannel('index:advanced', rootPath, q),
  advancedIndexPage: (rootPath, q, cursor, sort, collection) => {
    if (collection) return invokeChannel('index:advancedPage', rootPath, q, cursor, sort, true);
    if (sort !== undefined) return invokeChannel('index:advancedPage', rootPath, q, cursor, sort);
    return cursor === undefined
      ? invokeChannel('index:advancedPage', rootPath, q)
      : invokeChannel('index:advancedPage', rootPath, q, cursor);
  },
  indexTags: (rootPath: string) =>
    invokeChannel('index:tags', rootPath),
  indexStatus: (rootPath: string) =>
    invokeChannel('index:status', rootPath),

  // Full-text index
  buildFulltextIndex: (rootPath: string) =>
    invokeChannel('fulltext:build', rootPath),
  searchFulltext: (rootPath: string, query: string) =>
    invokeChannel('fulltext:search', rootPath, query),
  hasFulltextIndex: (rootPath: string) =>
    invokeChannel('fulltext:has', rootPath),
  syncFulltextPaths: (paths: string[]) =>
    invokeChannel('fulltext:syncPaths', paths),

  // Sidecar metadata
  readSidecarsDetailed: (dirPath: string, names: string[]) =>
    invokeChannel('sidecar:readManyDetailed', dirPath, names),
  directorySidecars: (dirPath, namesJson) =>
    invokeChannel('sidecar:directorySnapshot', dirPath, namesJson),
  readSidecardsForPathsDetailed: (filePaths: string[]) =>
    invokeChannel('sidecar:readForPathsDetailed', filePaths),
  recoverCorruptSidecar: (request: RecoverCorruptSidecarRequest) =>
    invokeChannel('sidecar:recoverCorrupt', request),
  resolveSidecarOwnership: (request) =>
    invokeChannel('sidecar:resolveOwnership', request),
  writeSidecar: (filePath: string, meta: SidecarMeta) =>
    invokeChannel('sidecar:write', filePath, meta),
  writeSidecars: (updates: { filePath: string; meta: SidecarMeta }[]) =>
    invokeChannel('sidecar:writeMany', updates),
  resumeMoveCleanup: (id, workflow) => invokeChannel('fs:resumeMoveCleanup', id, workflow),
  listMetadataRetries: () => invokeChannel('sidecar:listRetries'),
  retryMetadata: (ids, workflow) => invokeChannel('sidecar:retry', ids, workflow),
  discardMetadataRetry: (id) => invokeChannel('sidecar:discardRetry', id),
  onMetadataRetriesChanged: (cb) => {
    const listener = () => cb();
    ipcRenderer.on('sidecar:retriesChanged', listener);
    return () => ipcRenderer.off('sidecar:retriesChanged', listener);
  },
  editTags: (edits, workflowValues, origin) => origin === 'file-operation'
    ? invokeChannel('sidecar:editTags', edits, workflowValues, origin)
    : invokeChannel('sidecar:editTags', edits, workflowValues),
  canEditCollection: (rootPath) => invokeChannel('collection:canEdit', rootPath),
  editCollectionTags: (rootPath, edits, workflowValues, operationId) =>
    invokeChannel('collection:editTags', rootPath, edits, workflowValues, operationId),
  refreshCollectionIndex: (rootPath, paths) =>
    invokeChannel('collection:refreshIndex', rootPath, paths),
  reviewCollectionTags: (rootPath, paths) =>
    invokeChannel('collection:reviewTags', rootPath, paths),
  verifyCollectionTags: (rootPath, proofs, pendingIndex) =>
    invokeChannel('collection:verifyTags', rootPath, proofs, pendingIndex),

  // Folder metadata
  readFolderMeta: (dirPath: string) =>
    invokeChannel('folderMeta:read', dirPath),
  writeFolderMeta: (dirPath: string, patch: Partial<FolderMeta>) =>
    invokeChannel('folderMeta:write', dirPath, patch),

  // Per-location tag library (`.whale/wtaglib.json`)
  readTagLibrary: (locationRoot: string) =>
    invokeChannel('tagLibrary:read', locationRoot),
  setTagLibraryDescription: (
    locationRoot: string,
    tag: string,
    description: string
  ) =>
    invokeChannel(
      'tagLibrary:setDescription',
      locationRoot,
      tag,
      description
    ),
  clearTagLibraryDescription: (locationRoot: string, tag: string) =>
    invokeChannel('tagLibrary:clearDescription', locationRoot, tag),

  // Per-location semantic tag relationships
  readSemanticRelations: (locationRoot) =>
    invokeChannel('semanticRelations:read', locationRoot),
  upsertSemanticRelation: (locationRoot, draft) =>
    invokeChannel('semanticRelations:upsert', locationRoot, draft),
  deleteSemanticRelation: (locationRoot, id) =>
    invokeChannel('semanticRelations:delete', locationRoot, id),
  deleteSemanticRelations: (locationRoot, ids) =>
    invokeChannel('semanticRelations:deleteMany', locationRoot, ids),
  inspectSemanticRelationPaths: (locationRoot, paths) =>
    invokeChannel('semanticRelations:inspectPaths', locationRoot, paths),
  openSemanticPathDialog: (locationRoot, kind) =>
    invokeChannel('dialog:openSemanticPath', locationRoot, kind),

  // File thumbnails
  getThumbnail: (filePath: string) =>
    invokeChannel('thumbnail:get', filePath),

  // Folder thumbnails / backgrounds
  loadFolderThumbnail: (dirPath: string) =>
    invokeChannel('thumbnail:loadFolder', dirPath),
  loadFolderBackground: (dirPath: string) =>
    invokeChannel('thumbnail:loadFolderBackground', dirPath),
  setFolderThumbnail: (dirPath: string, sourcePath: string) =>
    invokeChannel('thumbnail:setFolderThumbnail', dirPath, sourcePath),
  setFolderBackground: (dirPath: string, sourcePath: string) =>
    invokeChannel('thumbnail:setFolderBackground', dirPath, sourcePath),
  clearFolderThumbnail: (dirPath: string) =>
    invokeChannel('thumbnail:clearFolderThumbnail', dirPath),
  clearFolderBackground: (dirPath: string) =>
    invokeChannel('thumbnail:clearFolderBackground', dirPath),

  // Phase 4 — Extension system (viewers / editors / revisions)
  loadExtensionRegistry: () =>
    invokeChannel('ext:loadRegistry'),
  deleteRevision: (filePath: string, revisionPath: string) =>
    invokeChannel('ext:deleteRevision', filePath, revisionPath),
  writeFileWithRevision: (filePath: string, content: string) =>
    invokeChannel('ext:writeFile', filePath, content),
  listRevisions: (filePath: string) =>
    invokeChannel('ext:listRevisions', filePath),
  restoreRevision: (filePath: string, revisionPath: string) =>
    invokeChannel('ext:restoreRevision', filePath, revisionPath),
  cleanupRevisions: (maxAgeDays: number) =>
    invokeChannel('ext:cleanupRevisions', maxAgeDays),
  getHeicWasm: () => invokeChannel('ext:getHeicWasm'),

  saveImageDialog: (defaultPath) => invokeChannel('dialog:saveImage', defaultPath),
  saveTextDialog: (defaultPath) => invokeChannel('dialog:saveText', defaultPath),
  writeTextFile: (filePath: string, content: string) =>
    invokeChannel('fs:writeTextFile', filePath, content),
  writeBinaryFile: (filePath: string, base64: string) =>
    invokeChannel('fs:writeBinaryFile', filePath, base64),
  captureRegion: (rect) => invokeChannel('window:captureRegion', rect),
  // Frameless title-bar window controls.
  windowMinimize: () => invokeChannel('window:minimize'),
  windowMaximizeToggle: () => invokeChannel('window:maximizeToggle'),
  windowClose: () => invokeChannel('window:close'),
  windowIsMaximized: () => invokeChannel('window:isMaximized'),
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
  mcpGetStatus: () => invokeChannel('mcp:getStatus'),
  mcpSetEnabled: (enabled: boolean) =>
    invokeChannel('mcp:setEnabled', enabled),
  mcpSetReadOnly: (readOnly: boolean) =>
    invokeChannel('mcp:setReadOnly', readOnly),
  mcpRegenerateToken: () => invokeChannel('mcp:regenerateToken'),
  mcpResolveApproval: (reqId: string, allowed: boolean) =>
    invokeChannel('mcp:resolveApproval', reqId, allowed),
  mcpPendingApprovals: () => invokeChannel('mcp:pendingApprovals'),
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
    invokeChannel('mcp:completeAddLocation', reqId, error),

  // Windows folder sharing (docs/22): read-only status + one UAC-gated apply.
  getWinShareStatus: () => invokeChannel('share:getStatus'),
  applyWinShare: (req) => invokeChannel('share:apply', req),
  // The keep-awake switch (docs/22 §3.7): applies at once, no UAC prompt.
  setShareKeepAwake: (enabled) => invokeChannel('share:setKeepAwake', enabled),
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
  persistRead: (key) => invokeChannel('persist:read', key),
  listCollectionReceiptTemps: () => invokeChannel('persist:listReceiptTemps'),
  manageCollectionReceiptTemp: (token, action) => invokeChannel('persist:manageReceiptTemp', token, action),
  persistWrite: (key, value) => invokeChannel('persist:write', key, value),
  persistDelete: (key) => invokeChannel('persist:delete', key),

  // Application auto-update (electron-updater + GitHub Releases). The
  // main-side state machine lives in `auto-update.ts`; preload is a thin
  // bridge to the IPC channels declared in the `WhaleApi` interface.
  appGetVersion: () => invokeChannel('app:getVersion'),
  appCheckForUpdates: () => invokeChannel('app:update-check'),
  appDownloadUpdate: () => invokeChannel('app:update-download'),
  // The About toggle lived only in redux-persist; main never saw it, so the
  // startup check fired even when the user had turned it off. Pushed on
  // mount and on every change (see UpdateSection).
  appSetAutoUpdateCheck: (enabled) =>
    invokeChannel('app:update-set-auto-check', enabled),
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
