/**
 * Types shared between the main process and the renderer via the preload bridge.
 * Keep this file free of Node-only or DOM-only imports.
 */
import type { LocationType, SidecarMeta, FolderMeta } from './whale-meta';
import type { AdvancedSearchSort, SearchQuery } from './search-query';
import type {
  SemanticPathInspection,
  SemanticPathKind,
  SemanticRelationBatchDeleteResult,
  SemanticRelation,
  SemanticRelationDraft,
} from './semantic-relations';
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

/** Only the user's changes, relative to the tags visible at edit time. */
export interface TagEdit {
  filePath: string;
  add: string[];
  remove: string[];
}

/** One result per input, in request order. Successful tags are the committed sidecar values. */
export type TagEditResult = { tags: string[] } | { error: string };

/** A collection edits the exact indexed entry selected by the user. */
export interface CollectionTagEdit extends TagEdit {
  size: number;
  mtime: number;
  isDir: boolean;
  /** Send the original indexed identity on the first attempt and every
   * retry. A missing legacy identity is rejected per path by main. */
  identity?: string;
  /** Effective tags, including filename-embedded tags, at selection time. */
  tags: string[];
}

/** A failed index refresh must never invite another sidecar write. */
export type CollectionTagResult =
  | { filePath: string; tags: string[]; indexError?: string }
  | { filePath: string; error: string; identity?: string };

/** Read-only evidence to look up, never an instruction to change tags. */
export interface CollectionProof {
  filePath: string;
  identity: string;
  operationId: string;
}

/** A view of the current object. Never a historical commit or retry intent. */
export interface CollectionReviewSnapshot {
  filePath: string;
  identity: string;
  tags: string[];
  isDir: boolean;
  size: number;
  mtime: number;
}

export type CollectionReview =
  | CollectionReviewSnapshot
  | { filePath: string; error: 'missing' | 'conflict' | 'unavailable' };

/** Profile maintenance never accepts a path from a renderer. Only a token
 * issued for an inspected file can authorize one of the offered actions. */
export type ReceiptTempAction = 'isolate' | 'restore' | 'trash' | 'keepOriginal' | 'keepIsolated';

export interface ReceiptTempReview {
  /** Basename only. The payload, profile directory and file paths stay in main. */
  name: string;
  size: number;
  mtime: number;
  /** Interrupted moves have a verified name in both locations, with no inferred direction. */
  state: 'verified' | 'unbound' | 'invalid' | 'active' | 'unavailable' | 'interrupted';
  isolated: boolean;
  token?: string;
  actions: ReceiptTempAction[];
  operationId?: string;
  collectionName?: string;
}

export interface CollectionVerificationResult {
  /** Newly proven commits only. Previously saved paths never count twice. */
  confirmed: string[];
  indexErrors: { filePath: string; error: string }[];
}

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
  /** Only while a large flat listing is filling in size and modified. */
  metadataPending?: true;
  /** Lowercase extension without dot, e.g. "pdf". Empty for directories. */
  extension: string;
}

/** The two display listings. Pass one JSON string through the isolated
 * preload instead of cloning tens of thousands of objects twice. */
export type DirectorySnapshotOptions =
  | { tree: true }
  | { limit: number; showHiddenFiles: boolean; compact?: boolean };

/** A failed aggregate read or an individual entry whose owner needs review. */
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
    }
  | {
      kind: 'ownership';
      dirPath: string;
      sidecarPath: string;
      sourceName: string;
      targetName: string;
      token: string;
      tags: string[];
      readOnly: boolean;
      /** Ambiguous or cyclic evidence cannot be confirmed as a single rename. */
      blocked?: boolean;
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

/** The main process rechecks the evidence and loads the metadata from disk. */
export interface ResolveSidecarOwnershipRequest {
  dirPath: string;
  sourceName: string;
  targetName: string;
  token: string;
  workflowValues: string[];
}

export type ResolveSidecarOwnershipResult =
  | { status: 'resolved'; backupPath: string }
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
  /** Original scan's file identity, never inferred from a later lookup.
   * Collection edits need this snapshot. Legacy rows and links lack it. */
  identity?: string;
  /** An old sidecar points at another object. Never adopt it implicitly. */
  ownershipConflict?: boolean;
  ext: string;
  /** Effective tags (filename-embedded ∪ sidecar) — used for tag search. */
  tags: string[];
  /**
   * The directory's sidecar could not be read, so `tags` only holds the
   * filename-derived tags. Indexing must keep the tags already stored for this
   * row instead of overwriting them with this partial view (docs/04 §2).
   */
  tagsUnreadable?: boolean;
}

export type { AdvancedSearchSort };

/** Opaque continuation for the same location, query and ordering. */
export interface AdvancedSearchCursor {
  rowid: number;
  version: string;
}

/** Bounded advanced-search results for one location. */
export interface AdvancedSearchPage {
  entries: IndexEntry[];
  /** True only when at least one additional matching entry was omitted. */
  hasMore: boolean;
  /** Pass back unchanged for the next page. Null when no continuation is available. */
  nextCursor: AdvancedSearchCursor | null;
  /** Discard prior pages and restart the search when this cursor is stale. */
  indexChanged: boolean;
  /** A collection upgrade invalidated this continuation. Re-read the prefix. */
  repairedPageSize?: number;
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
 * Every `invoke` channel of the app is listed here (the ratchet in
 * src/main/ipc/typed.test.ts holds the number of bare `ipcMain.handle`
 * registrations at zero) — a new channel starts with its entry here. The
 * wire is still structured clone, not TypeScript: a handler keeps validating
 * whatever it passes on (paths go through the allowed-roots gate).
 */
export interface IpcChannels {
  /**
   * With `limit` the main process stats only the first `limit` names (by the
   * cheap `readdir` type + name order) and returns at most `limit` entries;
   * The tree requests every name and type, with size and mtime omitted
   * (0 / empty string for ordinary entries). Other unbounded reads stay full.
   */
  'fs:listDirectory': {
    args: [dirPath: string, options?: { limit?: number; showHiddenFiles?: boolean; tree?: boolean }];
    result: DirEntry[];
  };
  'fs:directorySnapshot': {
    args: [dirPath: string, options: DirectorySnapshotOptions, previewId?: number];
    result: string;
  };
  'fs:directoryChanges': {
    args: [dirPath: string, names: string[], showHiddenFiles: boolean];
    result: { entries: DirEntry[]; total: number };
  };
  'fs:listDirectoryRecursive': {
    args: [dirPath: string, options?: { maxDepth?: number; showHiddenFiles?: boolean; force?: boolean }];
    result: DirEntry[];
  };
  'fs:readTextFile': { args: [filePath: string]; result: string };
  'fs:readFileBase64': { args: [filePath: string]; result: string };
  'fs:parentDir': { args: [dirPath: string]; result: string };
  'fs:checkLocationRoot': { args: [rootPath: string]; result: boolean };
  'fs:setAllowedRoots': {
    args: [roots: string[], readOnlyRoots?: string[]];
    result: void;
  };
  'fs:rename': { args: [oldPath: string, newPath: string]; result: FileTransferResult };
  'fs:resumeMoveCleanup': { args: [id: string, workflow: string[]]; result: FileTransferResult | null };
  'fs:move': { args: [oldPath: string, newPath: string]; result: FileTransferResult };
  'fs:copy': { args: [sourcePath: string, destPath: string]; result: FileTransferResult };
  /**
   * The wire form of `importExternalFiles`: preload has already resolved the
   * dropped `File` objects to their paths, so main receives paths only.
   */
  'fs:importExternal': {
    args: [sources: string[], destDir: string];
    result: ImportExternalResult;
  };
  /** Write Whale-owned paths to the Windows FileDrop clipboard. */
  'clipboard:writeFiles': { args: [paths: string[]]; result: void };
  /** Cheap menu-state probe; the paste handler always re-reads the clipboard. */
  'clipboard:hasFiles': { args: []; result: boolean };
  /**
    * Main reads OS clipboard sources itself and imports them into destDir.
    * `preferInternal` preserves copyEntry's rename-on-paste semantics only
    * while the clipboard still contains WhaleTag's own most recent write.
    */
  'clipboard:importFiles': {
    args: [destDir: string, preferInternal: boolean];
    result: ClipboardImportResult;
  };
  'fs:delete': { args: [targetPath: string, useTrash?: boolean]; result: void };
  'fs:confirmPermanentDelete': { args: [paths: string[]]; result: boolean };
  'fs:trashAvailable': { args: [paths: string[]]; result: boolean };
  'fs:mkdir': { args: [dirPath: string]; result: void };
  'fs:createTextFile': { args: [filePath: string, content: string]; result: void };
  'fs:writeTextFile': { args: [filePath: string, content: string]; result: void };
  'fs:writeBinaryFile': { args: [filePath: string, base64: string]; result: void };
  'fs:openNative': { args: [targetPath: string]; result: 'opened' | 'cancelled' };
  'fs:zipDirectory': { args: [dirPath: string]; result: string };
  'fs:zipEntries': { args: [paths: string[], zipPath: string]; result: string };
  'shell:openTrash': { args: []; result: void };
  'shell:revealPath': { args: [targetPath: string]; result: void };
  'shell:revealAndSelect': { args: [targetPath: string]; result: void };
  /** `unknown` on purpose: the renderer's list is only a filter and the
   *  handler validates it (`setUserCommandTemplates`); `WhaleApi` narrows it. */
  'shell:setCommandTemplates': { args: [templates: unknown]; result: void };
  'shell:runCommand': { args: [template: string, targetPath: string]; result: { ok: true } };
  'exif:extractGps': {
    args: [filePath: string];
    result: { lat: number; lng: number } | null;
  };
  'exif:load-processed': { args: [rootPath: string]; result: ExifProcessedRecord[] };
  'exif:mark-processed-many': {
    args: [rootPath: string, records: ExifProcessedRecord[]];
    result: void;
  };
  'exif:clear-processed': { args: [rootPath: string]; result: void };
  'index:build': { args: [rootPath: string]; result: { count: number } };
  'index:query': { args: [rootPath: string, q: string]; result: IndexEntry[] };
  'index:advanced': { args: [rootPath: string, q: SearchQuery]; result: IndexEntry[] };
  'index:advancedPage': {
    args: [rootPath: string, q: SearchQuery, cursor?: AdvancedSearchCursor, sort?: AdvancedSearchSort, collection?: boolean];
    result: AdvancedSearchPage;
  };
  'index:tags': { args: [rootPath: string]; result: string[] };
  'index:status': { args: [rootPath: string]; result: IndexStatus };
  'fulltext:build': { args: [rootPath: string]; result: { count: number } };
  'fulltext:search': { args: [rootPath: string, query: string]; result: FulltextHit[] };
  'fulltext:has': { args: [rootPath: string]; result: boolean };
  'fulltext:syncPaths': { args: [paths: string[]]; result: void };
  'sidecar:readManyDetailed': {
    args: [dirPath: string, names: string[]];
    result: SidecarReadResult;
  };
  'sidecar:directorySnapshot': {
    args: [dirPath: string, namesJson: string];
    result: string;
  };
  'sidecar:readForPathsDetailed': {
    args: [filePaths: string[]];
    result: SidecarReadResult;
  };
  'sidecar:recoverCorrupt': {
    args: [request: RecoverCorruptSidecarRequest];
    result: RecoverCorruptSidecarResult;
  };
  'sidecar:resolveOwnership': {
    args: [request: ResolveSidecarOwnershipRequest];
    result: ResolveSidecarOwnershipResult;
  };
  /**
   * Applies a PATCH to one file's sidecar: the fields `meta` carries replace
   * their stored values (`''` / `[]` clears a field), the others keep theirs.
   */
  'sidecar:write': { args: [filePath: string, meta: SidecarMeta]; result: void };
  /** Same patch semantics as sidecar:write, one atomic aggregate write per directory. */
  'sidecar:writeMany': {
    args: [updates: { filePath: string; meta: SidecarMeta }[]];
    result: void;
  };
  'sidecar:listRetries': { args: []; result: MetadataRetryList };
  'sidecar:retry': { args: [ids: string[], workflow: string[]]; result: number };
  'sidecar:discardRetry': { args: [id: string]; result: void };
  'sidecar:editTags': {
    args: [edits: TagEdit[], workflowValues: string[], origin?: 'file-operation'];
    result: TagEditResult[];
  };
  'collection:canEdit': { args: [rootPath: string]; result: boolean };
  'collection:editTags': {
    args: [rootPath: string, edits: CollectionTagEdit[], workflowValues: string[], operationId: string];
    result: CollectionTagResult[];
  };
  'collection:refreshIndex': { args: [rootPath: string, paths: string[]]; result: void };
  'collection:reviewTags': { args: [rootPath: string, paths: string[]]; result: CollectionReview[] };
  'collection:verifyTags': {
    args: [rootPath: string, proofs: CollectionProof[], pendingIndex: string[]];
    result: CollectionVerificationResult;
  };
  'folderMeta:read': { args: [dirPath: string]; result: FolderMeta };
  'folderMeta:write': { args: [dirPath: string, patch: Partial<FolderMeta>]; result: void };
  'tagLibrary:read': { args: [locationRoot: string]; result: Record<string, string> };
  'tagLibrary:setDescription': {
    args: [locationRoot: string, tag: string, description: string];
    result: void;
  };
  'tagLibrary:clearDescription': { args: [locationRoot: string, tag: string]; result: void };
  'semanticRelations:read': { args: [locationRoot: string]; result: SemanticRelation[] };
  'semanticRelations:upsert': {
    args: [locationRoot: string, draft: SemanticRelationDraft];
    result: SemanticRelation;
  };
  'semanticRelations:delete': { args: [locationRoot: string, id: string]; result: void };
  'semanticRelations:deleteMany': { args: [locationRoot: string, ids: string[]]; result: SemanticRelationBatchDeleteResult };
  'semanticRelations:inspectPaths': {
    args: [locationRoot: string, paths: string[]];
    result: SemanticPathInspection[];
  };
  'dialog:openSemanticPath': {
    args: [locationRoot: string, kind: SemanticPathKind];
    result: string | null;
  };
  'thumbnail:get': { args: [filePath: string]; result: string | null };
  'thumbnail:loadFolder': { args: [dirPath: string]; result: string | null };
  'thumbnail:loadFolderBackground': { args: [dirPath: string]; result: string | null };
  'thumbnail:setFolderThumbnail': {
    args: [dirPath: string, sourcePath: string];
    result: void;
  };
  'thumbnail:setFolderBackground': {
    args: [dirPath: string, sourcePath: string];
    result: void;
  };
  'thumbnail:clearFolderThumbnail': { args: [dirPath: string]; result: void };
  'thumbnail:clearFolderBackground': { args: [dirPath: string]; result: void };
  'ext:loadRegistry': { args: []; result: ExtensionRegistry | null };
  'ext:deleteRevision': {
    args: [filePath: string, revisionPath: string];
    result: void;
  };
  'ext:writeFile': { args: [filePath: string, content: string]; result: void };
  'ext:listRevisions': { args: [filePath: string]; result: RevisionInfo[] };
  'ext:restoreRevision': {
    args: [filePath: string, revisionPath: string];
    result: void;
  };
  'ext:cleanupRevisions': { args: [maxAgeDays: number]; result: void };
  'ext:getHeicWasm': { args: []; result: ArrayBuffer };
  'mcp:getStatus': { args: []; result: McpStatus };
  'mcp:setEnabled': { args: [enabled: boolean]; result: McpStatus };
  'mcp:setReadOnly': { args: [readOnly: boolean]; result: McpStatus };
  'mcp:regenerateToken': { args: []; result: McpStatus };
  'mcp:resolveApproval': {
    args: [reqId: string, allowed: boolean];
    result: McpSettled;
  };
  'mcp:pendingApprovals': { args: []; result: McpApprovalRequest[] };
  'mcp:completeAddLocation': { args: [reqId: string, error?: string]; result: McpSettled };
  'dialog:openDirectory': { args: []; result: string | null };
  'dialog:openImageFile': { args: []; result: string | null };
  'dialog:saveImage': { args: [defaultPath: string]; result: string | null };
  'dialog:saveText': { args: [defaultPath: string]; result: string | null };
  /**
   * "Create sample location" (docs/10 §18): after a native folder picker,
   * writes the built-in tagged sample library into a new subfolder of the
   * picked parent. `language` only selects one of the built-in content packs.
   */
  'onboarding:createSampleLocation': {
    args: [language: string];
    result: CreateSampleLocationResult;
  };
  /**
   * Brings a sample library that `onboarding:createSampleLocation` just found
   * (and remembered) up to the current pack: writes files the user deleted,
   * moves the earlier layout's guide notes to where the pack keeps them now.
   * Never touches edited files. `language` selects the pack, as above.
   */
  'onboarding:upgradeSampleLocation': {
    args: [language: string];
    result: UpgradeSampleLocationResult;
  };
  'onboarding:listLegacyGuides': { args: []; result: LegacyGuideReview[] };
  'onboarding:confirmLegacyGuide': {
    args: [token: string];
    result: 'cleaned' | 'cancelled' | 'changed';
  };
  'window:captureRegion': { args: [rect: CaptureRegionRect]; result: string };
  'window:minimize': { args: []; result: void };
  'window:maximizeToggle': { args: []; result: void };
  'window:close': { args: []; result: void };
  'window:isMaximized': { args: []; result: boolean };
  'persist:read': { args: [key: string]; result: string | null };
  'persist:listReceiptTemps': { args: []; result: ReceiptTempReview[] };
  'persist:manageReceiptTemp': { args: [token: string, action: ReceiptTempAction]; result: void };
  'persist:write': { args: [key: string, value: string]; result: void };
  'persist:delete': { args: [key: string]; result: void };
  'app:getVersion': { args: []; result: string };
  'app:update-check': { args: []; result: AppUpdateCheckResult };
  'app:update-download': { args: []; result: AppUpdateDownloadResult };
  'app:update-set-auto-check': { args: [enabled: boolean]; result: void };
  'share:getStatus': { args: []; result: WinShareStatus };
  'share:apply': { args: [req: WinShareApplyRequest]; result: WinShareApplyResult };
  'share:setKeepAwake': { args: [enabled: boolean]; result: WinShareStatus };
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

/** Display-only. Only the main process can turn a one-use token back
 * into a verified pair, and the native confirmation is still required. */
export interface LegacyGuideReview {
  source: string;
  target: string;
  sourceMeta?: SidecarMeta;
  targetMeta?: SidecarMeta;
  bytes?: number;
  modified?: number;
  reason?: 'links' | 'modified' | 'conflict' | 'readOnly' | 'unsafe';
  token?: string;
}

/**
 * Outcome of `onboarding:createSampleLocation`. `missingCount` is how many of
 * the pack's files an existing library lacks (0 for `created`) — the
 * renderer offers "Update sample content" when it is above zero.
 */
export type CreateSampleLocationResult =
  | { status: 'cancelled'; path: ''; locationName: string; fileCount: 0; missingCount: 0 }
  | { status: 'created'; path: string; locationName: string; fileCount: number; missingCount: 0 }
  | { status: 'exists'; path: string; locationName: string; fileCount: number; missingCount: number };

/** Outcome of `onboarding:upgradeSampleLocation`. */
export type UpgradeSampleLocationResult =
  /** Nothing to do, or no library was found (and remembered) in this session. */
  | { status: 'none' }
  | { status: 'upgraded'; path: string; writtenCount: number; movedCount: number };

/** The rectangle of a window that `window:captureRegion` captures (CSS px). */
export interface CaptureRegionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The renderer can only request an existing task by ID. */
export interface MetadataRetryList {
  items: MetadataRetry[];
  storageError?: 'read' | 'write';
}

export type MoveCopyCheck = 'checking' | 'owned' | 'missing' | 'incomplete' | 'matching' | 'changed' | 'unavailable';

export interface MetadataRetry {
  /** Only the main process can verify ownership and request separate confirmation. */
  copyCheck?: MoveCopyCheck;
  id: string;
  /** Only an individually confirmed source cleanup may remove user files. */
  cleanupSource?: string;
  target: string;
  status: 'pending' | 'running' | 'failed' | 'changed' | 'sourceAccess' | 'review';
}

/** Resolution means the file is in place. A sidecar failure must not trigger
 * a second move, rename or copy of the file itself. */
export interface FileTransferResult {
  metadataSynced: boolean;
}

/** Outcome of `fs:importExternal`: what a drop of OS files copied into a location. */
export interface ImportExternalResult {
  copied: number;
  errors: string[];
  importedPaths: string[];
  /** Copies that succeeded but could not carry over their original metadata. */
  metadataFailures?: string[];
}

export type ClipboardImportResult =
  | { kind: 'empty' }
  | { kind: 'internal' }
  | { kind: 'cancelled' }
  | {
      kind: 'imported';
      sourceCount: number;
      result: ImportExternalResult;
    };

/** `index:status`: an index that cannot be used (`.whale` is a link) reads as
 *  not built, with `error` saying what to fix. */
export interface IndexStatus {
  count: number;
  ready: boolean;
  exists: boolean;
  error?: string;
}

/** Answer of the two MCP channels that settle a request. `settled` is false
 *  when the request already timed out or was denied — the dialog then knows it
 *  is reconciling a ghost rather than answering anything. */
export interface McpSettled {
  ok: true;
  settled: boolean;
}

/** The `window.whale` method shape for one channel of `IpcChannels`. */
export type IpcInvoke<C extends keyof IpcChannels> = (
  ...args: IpcChannels[C]['args']
) => Promise<IpcChannels[C]['result']>;

/**
 * The surface exposed on `window.whale` by preload.ts.
 * Mirrored here so both sides agree on the contract. Every `invoke` channel
 * takes its shape from `IpcChannels`; what remains spelled out here are the
 * event subscriptions, the fire-and-forget calls, and the few methods whose
 * renderer-side signature differs from the wire (`importExternalFiles` takes
 * `File` objects, `setUserCommandTemplates` narrows `unknown` to strings).
 */
export interface WhaleApi {
  // Read / navigate
  parentDir: IpcInvoke<'fs:parentDir'>;
  listDirectory: IpcInvoke<'fs:listDirectory'>;
  /** Without a subscriber, returns a JSON DirEntry array. With one,
   * progress carries JSON DirectoryProgress messages, and the JSON result
   * is either a full array or the completed count (shared/directory-stream). */
  directorySnapshot: (dirPath: string, options: DirectorySnapshotOptions,
    onPreview?: (snapshot: string) => void) => Promise<string>;
  directoryChanges: IpcInvoke<'fs:directoryChanges'>;
  /** Recursively list entries under `dirPath` up to `maxDepth` levels deep. */
  listDirectoryRecursive: IpcInvoke<'fs:listDirectoryRecursive'>;
  readTextFile: IpcInvoke<'fs:readTextFile'>;
  /** Reads an arbitrary file as base64, encoded in Main to avoid a byte-array IPC payload. */
  readFileBase64: IpcInvoke<'fs:readFileBase64'>;
  openDirectoryDialog: IpcInvoke<'dialog:openDirectory'>;
  /** Shows the native file picker restricted to images. Returns null if cancelled. */
  openImageFileDialog: IpcInvoke<'dialog:openImageFile'>;
  /**
   * First-run onboarding: lets the user pick a folder and writes the sample
   * library next to it (docs/10 §18). The UI language picks the content pack.
   */
  createSampleLocation: IpcInvoke<'onboarding:createSampleLocation'>;
  upgradeSampleLocation: IpcInvoke<'onboarding:upgradeSampleLocation'>;
  listLegacyGuides: IpcInvoke<'onboarding:listLegacyGuides'>;
  confirmLegacyGuide: IpcInvoke<'onboarding:confirmLegacyGuide'>;

  /** Register configured location roots so main can confine writes to them. */
  setAllowedRoots: IpcInvoke<'fs:setAllowedRoots'>;
  /** True if this exact registered location still opens as its original directory target. */
  checkLocationRoot: IpcInvoke<'fs:checkLocationRoot'>;

  // Mutations (reject on failure — never resolve success on error)
  rename: IpcInvoke<'fs:rename'>;
  move: IpcInvoke<'fs:move'>;
  resumeMoveCleanup: IpcInvoke<'fs:resumeMoveCleanup'>;
  copy: IpcInvoke<'fs:copy'>;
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
  ) => Promise<ImportExternalResult>;
  /** Copy the given Whale entries to the real Windows file clipboard. */
  writeClipboardFiles: IpcInvoke<'clipboard:writeFiles'>;
  /** Whether Windows currently offers files (not text or virtual streams). */
  hasClipboardFiles: IpcInvoke<'clipboard:hasFiles'>;
  /** Paste current Windows files without exposing their source paths to React. */
  importClipboardFiles: IpcInvoke<'clipboard:importFiles'>;
  /**
   * `useTrash=false` erases for good, so main asks the user in a NATIVE dialog
   * unless the path was confirmed first (`confirmPermanentDelete`); a decline
   * rejects with `Error(DELETE_CANCELLED + ': …')`.
   */
  deletePath: IpcInvoke<'fs:delete'>;
  /**
   * Native "Delete permanently?" prompt for the given paths, the one the main
   * process insists on before `deletePath(…, false)`. Answering Yes registers a
   * single-use consent per path (5 min), so the deletes that follow do not
   * prompt again; the renderer should use this instead of its own confirm
   * whenever it already knows the delete will be permanent.
   */
  confirmPermanentDelete: IpcInvoke<'fs:confirmPermanentDelete'>;
  /**
   * Whether every given path sits on a volume with an OS Recycle Bin (Windows:
   * network shares and removable drives have none, where `deletePath(…, true)`
   * rejects with `Error(TRASH_UNAVAILABLE + ': …')`). Pure drive-type lookup,
   * no existence probe; cached per drive, so cheap to call per delete.
   */
  trashAvailable: IpcInvoke<'fs:trashAvailable'>;
  createDirectory: IpcInvoke<'fs:mkdir'>;
  createTextFile: IpcInvoke<'fs:createTextFile'>;
  openNative: IpcInvoke<'fs:openNative'>;
  /**
   * Run a user-configured shell command (Settings → Commands) on a file/folder.
   * Main quotes the path + opens a terminal window; resolves `{ ok: true }`
   * once launched. Rejects with `Error(COMMAND_PATH_BLOCKED)` if the path can't
   * be safely substituted (e.g. `%` on Windows), or the assertWithinAllowedRoot
   * error if the path is outside a configured location.
   */
  runCommand: IpcInvoke<'shell:runCommand'>;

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
  zipDirectory: IpcInvoke<'fs:zipDirectory'>;

  /**
   * Zips an explicit set of entries (a multi-selection, all in one folder) into
   * the user-named `zipPath`. Rejects if `zipPath` already exists. Resolves with
   * the archive path.
   */
  zipEntries: IpcInvoke<'fs:zipEntries'>;

  /** Opens the OS recycle bin / trash. */
  openTrash: IpcInvoke<'shell:openTrash'>;

  /** Reveal a file/folder in the OS file manager. */
  revealPath: IpcInvoke<'shell:revealPath'>;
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
  revealAndSelect: IpcInvoke<'shell:revealAndSelect'>;

  // EXIF / GPS extraction for the Mapique perspective.
  extractGps: IpcInvoke<'exif:extractGps'>;
  // P3-4: EXIF extraction cache. Persists "already tried" results in
  // `index.db` so reopening a directory doesn't re-decode every image.
  loadExifProcessed: IpcInvoke<'exif:load-processed'>;
  /** Batched write — one IPC + one SQLite transaction per batch instead of
   *  per image (used by the Mapique folder EXIF extractor). */
  markExifProcessedMany: IpcInvoke<'exif:mark-processed-many'>;
  clearExifProcessed: IpcInvoke<'exif:clear-processed'>;

  // Index (Phase 2)
  buildLocationIndex: IpcInvoke<'index:build'>;
  /** Filename/path/tags fuzzy search via FTS5 (plan §6.6 P2). */
  queryIndex: IpcInvoke<'index:query'>;
  /** Structured (advanced) search compiled to SQL. */
  advancedIndex: IpcInvoke<'index:advanced'>;
  /** Structured search. Keep the sort unchanged when continuing a page. */
  advancedIndexPage: IpcInvoke<'index:advancedPage'>;
  /** Distinct tags across the index (for the advanced-search tag picker). */
  indexTags: IpcInvoke<'index:tags'>;
  /** Index status: row count, whether it has content (`ready`), and whether an
   *  index was ever built (`exists` — the flag incremental rebuilds gate on).
   *  `error` explains an index that cannot be used (`.whale` is a link); the
   *  status then reads as not built. */
  indexStatus: IpcInvoke<'index:status'>;
  /** Server-pushed build progress for `buildLocationIndex` /
   *  `buildFulltextIndex` (docs/04 §10). Returns an unsubscribe function. */
  onIndexProgress: (cb: (ev: IndexProgressEvent) => void) => () => void;
  /** Server-pushed external file changes under configured locations
   *  (docs/04 §10, fs.watch). Returns an unsubscribe function. */
  onDirChanged: (cb: (ev: DirChangedEvent) => void) => () => void;

  // Full-text index (Phase 2) — keyed by an arbitrary directory root.
  buildFulltextIndex: IpcInvoke<'fulltext:build'>;
  searchFulltext: IpcInvoke<'fulltext:search'>;
  hasFulltextIndex: IpcInvoke<'fulltext:has'>;
  /** Sync `settings.fulltextPaths` to main so the fs.watch layer can rebuild
   *  those indexes on external change (docs/04 §10). */
  syncFulltextPaths: IpcInvoke<'fulltext:syncPaths'>;

  // Sidecar metadata (`.whale/<file>.json`)
  readSidecarsDetailed: IpcInvoke<'sidecar:readManyDetailed'>;
  /** JSON-encoded names and SidecarReadResult avoid a per-tag contextBridge copy. */
  directorySidecars: IpcInvoke<'sidecar:directorySnapshot'>;
  // H.24 R7: read sidecars for an arbitrary set of file paths in a single
  // round trip. The renderer (DirectoryContentContextProvider) groups the
  // recursive scan's flat entry list by parent directory, but the key in the
  // returned record is the FULL input path so that two same-named files in
  // different subdirs don't collide. Missing entries are omitted.
  readSidecardsForPathsDetailed: IpcInvoke<'sidecar:readForPathsDetailed'>;
  recoverCorruptSidecar: IpcInvoke<'sidecar:recoverCorrupt'>;
  resolveSidecarOwnership: IpcInvoke<'sidecar:resolveOwnership'>;
  writeSidecar: IpcInvoke<'sidecar:write'>;
  /** Batch form used by external import: avoids one wsd.json rewrite per file. */
  writeSidecars: IpcInvoke<'sidecar:writeMany'>;
  listMetadataRetries: IpcInvoke<'sidecar:listRetries'>;
  retryMetadata: IpcInvoke<'sidecar:retry'>;
  discardMetadataRetry: IpcInvoke<'sidecar:discardRetry'>;
  onMetadataRetriesChanged: (cb: () => void) => () => void;
  editTags: IpcInvoke<'sidecar:editTags'>;
  canEditCollection: IpcInvoke<'collection:canEdit'>;
  editCollectionTags: IpcInvoke<'collection:editTags'>;
  refreshCollectionIndex: IpcInvoke<'collection:refreshIndex'>;
  reviewCollectionTags: IpcInvoke<'collection:reviewTags'>;
  verifyCollectionTags: IpcInvoke<'collection:verifyTags'>;

  // Folder metadata (`.whale/wsm.json`) — read returns {} if absent; write
  // merges the given keys (never clobbers untouched fields).
  readFolderMeta: IpcInvoke<'folderMeta:read'>;
  writeFolderMeta: IpcInvoke<'folderMeta:write'>;

  // Per-location tag library (`.whale/wtaglib.json`): the location's vocabulary
  // — currently just a free-form description per tag, editable from both the
  // right-side tag library panel and the file tray. One tag, one description
  // per location; descriptions are NOT inherited from a parent location.
  readTagLibrary: IpcInvoke<'tagLibrary:read'>;
  setTagLibraryDescription: IpcInvoke<'tagLibrary:setDescription'>;
  clearTagLibraryDescription: IpcInvoke<'tagLibrary:clearDescription'>;

  // Per-location, user-authored tag relationships (`.whale/wrel.json`).
  readSemanticRelations: IpcInvoke<'semanticRelations:read'>;
  upsertSemanticRelation: IpcInvoke<'semanticRelations:upsert'>;
  deleteSemanticRelation: IpcInvoke<'semanticRelations:delete'>;
  deleteSemanticRelations: IpcInvoke<'semanticRelations:deleteMany'>;
  inspectSemanticRelationPaths: IpcInvoke<'semanticRelations:inspectPaths'>;
  openSemanticPathDialog: IpcInvoke<'dialog:openSemanticPath'>;

  // File thumbnails (`.whale/thumbs/<file>.jpg`): `getThumbnail` returns the
  // cached data: URL, generating the thumbnail first when there is none yet
  // (null when the file yields no thumbnail). See plan §6.6 P1.
  getThumbnail: IpcInvoke<'thumbnail:get'>;

  // Folder thumbnails / backgrounds (`wst.jpg` / `wsb.jpg`).
  loadFolderThumbnail: IpcInvoke<'thumbnail:loadFolder'>;
  loadFolderBackground: IpcInvoke<'thumbnail:loadFolderBackground'>;
  setFolderThumbnail: IpcInvoke<'thumbnail:setFolderThumbnail'>;
  setFolderBackground: IpcInvoke<'thumbnail:setFolderBackground'>;
  clearFolderThumbnail: IpcInvoke<'thumbnail:clearFolderThumbnail'>;
  clearFolderBackground: IpcInvoke<'thumbnail:clearFolderBackground'>;

  // Phase 4 — Extension system (viewers / editors / revisions)
  loadExtensionRegistry: IpcInvoke<'ext:loadRegistry'>;
  /** Deletes one revision. `filePath` binds the revision to its owner file. */
  deleteRevision: IpcInvoke<'ext:deleteRevision'>;
  writeFileWithRevision: IpcInvoke<'ext:writeFile'>;
  listRevisions: IpcInvoke<'ext:listRevisions'>;
  restoreRevision: IpcInvoke<'ext:restoreRevision'>;
  cleanupRevisions: IpcInvoke<'ext:cleanupRevisions'>;
  /** Read the libheif-js wasm bundled into the heic-viewer extension, so it can
   *  be passed to emscripten as `wasmBinary` (see the heic-viewer getLibheif()
   *  loader). */
  getHeicWasm: IpcInvoke<'ext:getHeicWasm'>;
  /** Native "save as" dialog for images; resolves to the chosen path or null. */
  saveImageDialog: IpcInvoke<'dialog:saveImage'>;
  /** Native JSON save dialog; the chosen path receives a one-shot write grant. */
  saveTextDialog: IpcInvoke<'dialog:saveText'>;
  /** Atomically overwrite a .json export at an allowed or native-picked path. */
  writeTextFile: IpcInvoke<'fs:writeTextFile'>;
  /** Write a base64-encoded file (e.g. an exported chart image) to disk. */
  writeBinaryFile: IpcInvoke<'fs:writeBinaryFile'>;
  /** Capture a rectangle of the focused BrowserWindow as a base64 PNG.
   *  Used to export perspectives that cannot be read from canvas due to
   *  cross-origin content (Leaflet tiles, React Flow DOM/SVG). */
  captureRegion: IpcInvoke<'window:captureRegion'>;
  /** Frameless title-bar window controls (minimize / maximize-toggle / close). */
  windowMinimize: IpcInvoke<'window:minimize'>;
  windowMaximizeToggle: IpcInvoke<'window:maximizeToggle'>;
  windowClose: IpcInvoke<'window:close'>;
  windowIsMaximized: IpcInvoke<'window:isMaximized'>;
  /** Subscribe to maximize state changes (for the toggle button icon). Returns an unsubscribe. */
  onWindowMaximizeChange: (callback: (maximized: boolean) => void) => () => void;
  /** Start a native OS drag of a file (Electron webContents.startDrag) so it can
   *  be dropped into sandboxed extension iframes (e.g. an image into Excalidraw).
   *  Fire-and-forget; must be called during the renderer's dragstart. */
  startFileDrag: (filePath: string) => void;

  // Local MCP server (Settings → Integrations). Config is main-process
  // owned (docs/21); these poll status and push decisions only.
  /** Snapshot: running / port / endpoint / token / readOnly / sessions. */
  mcpGetStatus: IpcInvoke<'mcp:getStatus'>;
  /** Bring the listener up/down to match. Resolves fresh status. */
  mcpSetEnabled: IpcInvoke<'mcp:setEnabled'>;
  /** Read-only mode refuses every mutating tool call. */
  mcpSetReadOnly: IpcInvoke<'mcp:setReadOnly'>;
  /** New bearer token (invalidates configured clients until updated). */
  mcpRegenerateToken: IpcInvoke<'mcp:regenerateToken'>;
  /** Answer a pushed approval request (from onMcpApprovalRequest). */
  mcpResolveApproval: IpcInvoke<'mcp:resolveApproval'>;
  /** Unanswered approval requests (dialog remount after a reload). */
  mcpPendingApprovals: IpcInvoke<'mcp:pendingApprovals'>;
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
  mcpCompleteAddLocation: IpcInvoke<'mcp:completeAddLocation'>;

  // Windows folder sharing (Settings → Folder sharing, docs/22). Main owns
  // the intended state; apply raises one UAC prompt and makes Windows match.
  /** Persisted intent next to what Windows currently has. */
  getWinShareStatus: () => Promise<WinShareStatus>;
  /** Apply the whole draft; creating or changing accounts needs the password set. */
  applyWinShare: (req: WinShareApplyRequest) => Promise<WinShareApplyResult>;
  /**
   * Turn the keep-awake switch on or off (docs/22 §3.7): while on, WhaleTag
   * keeps the computer from sleeping on its own so the shares stay reachable.
   * Applies at once, without a UAC prompt; answers a fresh snapshot.
   */
  setShareKeepAwake: (enabled: boolean) => Promise<WinShareStatus>;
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
  persistRead: IpcInvoke<'persist:read'>;
  listCollectionReceiptTemps: IpcInvoke<'persist:listReceiptTemps'>;
  manageCollectionReceiptTemp: IpcInvoke<'persist:manageReceiptTemp'>;
  persistWrite: IpcInvoke<'persist:write'>;
  persistDelete: IpcInvoke<'persist:delete'>;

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
  appCheckForUpdates: IpcInvoke<'app:update-check'>;
  /** Begin downloading the previously-detected update. Idempotent per session. */
  appDownloadUpdate: IpcInvoke<'app:update-download'>;
  /**
   * Push the Settings → About "check at startup" flag to the main process.
   * Main previously always ran the startup check with its enabled default, so
   * the toggle only changed the UI. Also (dis)arms an already-scheduled check.
   */
  appSetAutoUpdateCheck: IpcInvoke<'app:update-set-auto-check'>;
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
