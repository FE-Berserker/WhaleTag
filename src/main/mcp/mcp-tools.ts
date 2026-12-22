import path from 'path';
import { existsSync, lstatSync, realpathSync } from 'fs';
import { realpath, stat } from 'fs/promises';
import { BrowserWindow } from 'electron';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { request } from '../index-worker-host';
import {
  indexSyncState,
  noteManualFulltextRebuild,
  noteManualRebuild,
  whenIndexSettled,
  type IndexKind,
  type IndexSettleState,
} from '../dir-watcher';
import {
  assertLexicallyWithinAllowedRoot,
  assertNotLocationRoot,
  assertWithinAllowedRoot,
  assertWritable,
  getRawAllowedRoots,
  isConfiguredRoot,
  isNetworkOrDevicePath,
  isReadOnlyPath,
  onAllowedRootsChanged,
} from '../allowed-roots';
import { readSidecardsForPaths, updateFileTags, mutateSidecar } from '../sidecar';
import { readTagLibrary } from '../tag-library';
import { assertRealMetaPath } from '../meta-dir';
// IMPORTANT: do not import from '../fulltext' here. That module pulls in
// index-db.ts, whose production guard ("must be required from the index
// utilityProcess worker") crashes the PACKAGED app at startup when bundled
// into the main process. Extraction goes through request() below; only the
// size cap comes from this dependency-free module.
import { MAX_PDF_BYTES } from '../fulltext-limits';
import { readTextFile, listDirectoryLimited } from '../services/fs-read';
import {
  moveEntry,
  renameEntry,
  copyEntry,
  createDirectory,
  createTextFile,
  assertDeletable,
  deletePath,
  zipEntries,
} from '../services/fs-write';
import { confirmPermanentDelete } from '../permanent-delete';
import { visibleApprovalText } from '../visible-text';
import { DELETE_CANCELLED } from '../../shared/trash';
import { normalizeSmartTags } from '../../shared/smart-tags';
import { loadMcpConfig } from './mcp-config';
import { requestApproval } from './mcp-approval';
import { isMcpApprovalWindow } from './mcp-approval-window';
import { requestLocationAddition } from './mcp-location-requests';
import { createSmartTagCatalog } from './mcp-smart-tag-catalog';
import { flushKnownRootsWrites, rememberPickedRoot } from '../known-roots';
import { canonicalPathKey, foldPath, isSameOrDescendantPath } from '../path-fold';

/**
 * Tool surface exposed to external AI clients over the local MCP server
 * (docs/21). Three groups, matching the workflows the server exists for:
 *
 *   discovery  — locations / search / list tags / browse (read-only, no approval)
 *   reading    — file text + sidecar metadata (read-only, no approval;
 *                this is the input side of "summarize my documents")
 *   organizing — tags & description (sidecar-only, auto-allowed: they never
 *                touch user files); rename / move / copy / zip / create
 *                folder / create text file (auto-allowed: none of them
 *                destroys data — nothing ever overwrites — and every path
 *                stays fenced to configured locations and writable mode);
 *                whale_delete_files and whale_add_location (user approval,
 *                fail-closed): deletion is the one destructive operation,
 *                and adding a location widens what every other tool touches.
 *
 * Every tool routes through the same main-process modules the renderer's IPC
 * uses — nothing re-implements FS logic here, so allowed-roots confinement,
 * sidecar co-movement, the recycle bin and the index worker all apply
 * verbatim.
 *
 * Index consistency (docs/21 §5): the search tools never invent an index
 * (an unindexed location is an error that names whale_build_index), they let
 * a rebuild the dir-watcher already scheduled land before answering, and
 * every write tool refreshes the paths it changed before it returns — a
 * client never has to ask the user to rebuild by hand to see its own work.
 */

/** Raw (display-correct) roots as last pushed by the renderer. */
let rawRoots: string[] = [];

/**
 * MCP is stricter than the renderer-facing IPC: BOTH ends of a mutation must
 * sit inside configured locations (the renderer's own move/copy exempt the
 * destination for drag-and-drop UX; an external client gets no such leeway).
 */
function assertBothEndsInside(source: string, dest: string): void {
  assertWithinAllowedRoot(source);
  assertWithinAllowedRoot(dest);
}

/** Search indexes live at configured location roots, never in arbitrary subdirectories. */
function assertLocationRoot(rootPath: string): void {
  assertWithinAllowedRoot(rootPath);
  if (!isConfiguredRoot(rootPath)) {
    throw new Error('rootPath must be a configured location root returned by whale_roots');
  }
}

/**
 * Where `whale_rename` puts an entry: the same directory, under a new last
 * segment. The name is validated here because a separator would silently turn
 * a rename into a move; every other rule (`.whale`, the allowed-roots fence,
 * the location root, read-only locations, never overwriting) is enforced by
 * `renameEntry` itself, exactly as for the renderer's `fs:rename`.
 */
function renameTarget(itemPath: string, newName: string): string {
  const bad = (why: string): never => {
    throw new Error(`Invalid newName ${JSON.stringify(newName)}: ${why}`);
  };
  if (/[\\/]/.test(newName) || newName === '.' || newName === '..') {
    bad('expected a bare entry name without any path; use whale_move_files to move');
  }
  // Control characters cannot be typed or displayed, and Win32 strips a
  // leading/trailing space or trailing dot instead of storing it.
  // eslint-disable-next-line no-control-regex -- the pattern is the point: no control character may become a file name
  if (/[\u0000-\u001f\u007f-\u009f]/.test(newName)) bad('control characters are not allowed');
  if (newName.trim() !== newName) bad('it must not start or end with whitespace');
  if (process.platform === 'win32' && newName.endsWith('.')) bad('it must not end with a dot');
  const source = path.resolve(itemPath);
  const target = path.resolve(path.dirname(source), newName);
  // Backstop for platform oddities such as drive-relative `C:name`: a rename
  // never leaves the parent directory.
  if (path.dirname(target) !== path.dirname(source)) {
    bad('a rename must stay in the same directory; use whale_move_files to move');
  }
  return target;
}

// A location root is a container, not an entry: `assertNotLocationRoot` (from
// ../allowed-roots, shared with the IPC entry points) refuses it, because an
// external client could otherwise tag/describe a root — the sidecar would land
// one directory ABOVE the boundary — or delete/move the whole workspace behind
// a single approval dialog.

/** whale_read_text decodes the whole file, so refuse absurd sizes up front. */
const MAX_TEXT_READ_BYTES = 16 * 1024 * 1024;

const PATH_PREFIX_DESCRIPTION =
  "Optional root-relative directory scope (for example 'Projects/2026'). " +
  "Includes that directory and its descendants, never similarly-prefixed siblings; " +
  "filtering happens before result limits. Matching is case-sensitive. " +
  "Empty searches the whole location.";

/** A batch where every item failed must not be reported as a successful call. */
function batchResult<T extends { errors: { path: string; error: string }[] }>(
  data: T,
  total: number
): TextResult & { isError?: true } {
  const res = ok(data);
  if (data.errors.length > 0 && data.errors.length >= total) {
    return { ...res, isError: true };
  }
  return res;
}

function fail(tool: string, e: unknown): { content: { type: 'text'; text: string }[]; isError: true } {
  const message = e instanceof Error ? e.message : String(e);
  return {
    content: [{ type: 'text', text: `${tool} failed: ${message}` }],
    isError: true,
  };
}

type TextResult = { content: { type: 'text'; text: string }[] };
function ok(data: unknown): TextResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 1) }] };
}

function ensureWritable(): void {
  if (loadMcpConfig().readOnly) {
    throw new Error('server is in read-only mode (enable writes in WhaleTag settings)');
  }
}

function canonicalRootKey(raw: string): string {
  try {
    return foldPath(realpathSync(raw));
  } catch {
    return foldPath(path.resolve(raw));
  }
}

function existingLocationRoot(rootPath: string): string | undefined {
  const key = canonicalRootKey(rootPath);
  return rawRoots.find((root) => canonicalRootKey(root) === key);
}

function locationDisplayName(raw: string): string {
  return visibleApprovalText(raw).trim().slice(0, 200) || 'Location';
}

// Adding a location spans main, Redux persistence and the allowed-roots push.
// Serialize the whole operation so two clients cannot both pass the duplicate
// check and add the same path before the first renderer acknowledgement.
let locationAdditionQueue: Promise<void> = Promise.resolve();
function serializeLocationAddition<T>(operation: () => Promise<T>): Promise<T> {
  const run = locationAdditionQueue.then(operation, operation);
  locationAdditionQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/**
 * Approval gate for the two tools that still need it: whale_delete_files
 * and whale_add_location. Read-only check first, then the user approval
 * dialog; resolves only when the user explicitly allowed it. Every other
 * file operation (rename / move / copy / zip / create) goes through ensureWritable()
 * plus the path fences instead — see "organizing" at the top of this file.
 *
 * The read-only state is re-checked AFTER the (up to 60 s) wait: turning
 * read-only on while a dialog is pending must stop the write, not be
 * overridden by an approval the user gave before the policy change.
 */
async function approve(tool: string, summary: string, details: string[]): Promise<void> {
  ensureWritable();
  // The summary and details quote tool arguments, which come from the
  // (untrusted) MCP client. Strip control and bidi-override characters here,
  // once for every tool, so nothing a client sends can reorder, hide or
  // truncate what the approval dialog shows the user.
  const shown = {
    summary: visibleApprovalText(summary),
    details: details.map(visibleApprovalText),
  };
  const allowed = await requestApproval({ tool, ...shown });
  if (!allowed) {
    throw new Error('the user denied this operation');
  }
  ensureWritable();
}

/** Approval-dialog details: FULL paths (basenames hide too much from the
 *  user), capped with an explicit count of what is not shown. */
function shortList(items: string[], max = 20): string[] {
  const shown = items.slice(0, max);
  const rest = items.length - shown.length;
  return rest > 0 ? [...shown, `… and ${rest} more not shown`] : shown;
}

// ---- search-index consistency (docs/21 §5) --------------------------------
//
// The file/tag index of a location is `<root>/.whale/index.db`, owned by the
// index worker. This module only routes builds and targeted refreshes to it
// and checks for the file's existence itself — it must never open the DB
// (see the import note at the top of this file).

/** Same ceiling as the dir-watcher: past it a full walk is cheaper. */
const MAX_TARGETED_REFRESH_PATHS = 1000;
/** How long a read tool lets a rebuild the dir-watcher already scheduled land. */
const INDEX_SETTLE_WAIT_MS = 5000;

const NO_FILE_INDEX =
  'this location has no file/tag index yet. Call whale_build_index with this ' +
  'rootPath first (a write: MCP writes must be enabled in WhaleTag settings ' +
  'and the location must not be read-only)';
const NO_FULLTEXT_INDEX =
  'this location has no full-text index yet. Call whale_build_fulltext with ' +
  'this rootPath first';

function fileIndexExists(rootPath: string): boolean {
  return existsSync(path.join(rootPath, '.whale', 'index.db'));
}

/**
 * The on-disk-cased absolute form of `target`. Index rows are stored under
 * the exact spelling the indexer saw (`files.path` is a case-sensitive
 * primary key), so a targeted refresh must repeat that spelling or it adds a
 * duplicate row instead of updating — or fails to remove — the old one.
 *
 * A symlink is NOT resolved: the indexer records the link itself, so only a
 * genuine case difference between the given and the real path is applied.
 */
function casedPath(target: string): string {
  const abs = path.resolve(target);
  try {
    const real = realpathSync.native(abs);
    return foldPath(real) === foldPath(abs) ? real : abs;
  } catch {
    // Gone (deleted / moved away): the parent still carries the true case.
    try {
      return path.join(realpathSync.native(path.dirname(abs)), path.basename(abs));
    } catch {
      return abs;
    }
  }
}

/**
 * Refuse a target that reaches its place through a symbolic link or junction
 * inside the location. The index worker lists a directory target recursively
 * and lstats only the final component, so `link/sub` — `link` being a junction
 * to a tree outside every location — would index that outside tree's names,
 * sizes and tags, none of which the other tools will read through the link.
 * The full walk never descends into a linked folder; the targeted refresh must
 * not either. A linked FILE as the final component is still accepted: the
 * full walk indexes it through its target.
 *
 * A component that no longer exists ends the check — nothing below it can
 * exist either, and the refresh is what removes its stored rows.
 */
function assertNoLinkAbove(rootAbs: string, abs: string, target: string): void {
  const parts = path.relative(rootAbs, abs).split(path.sep);
  let current = rootAbs;
  // Every component but the last has to be a real directory.
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part);
    let isLink: boolean;
    try {
      isLink = lstatSync(current).isSymbolicLink();
    } catch {
      return;
    }
    if (isLink) {
      throw new Error(
        `paths must not pass through a symbolic link or junction inside rootPath, got: ${target}`
      );
    }
  }
}

/**
 * Validate one `whale_build_index.paths` entry — absolute or relative to
 * `rootPath` — and return the root-relative, on-disk-cased, forward-slash
 * form the index worker expects. Strictly inside the location: the root
 * itself (in any spelling) and anything outside it are refused, and so is a
 * path that only exists through a linked folder.
 */
function rootRelativeTarget(rootPath: string, target: string): string {
  if (target.includes('\0')) {
    throw new Error('paths must not contain NUL characters');
  }
  const rootAbs = casedPath(path.resolve(rootPath));
  const lexicalAbs = path.resolve(rootPath, target);
  if (!isSameOrDescendantPath(rootAbs, lexicalAbs)) {
    throw new Error(`paths must name files or folders inside rootPath, got: ${target}`);
  }
  // Checked on the unresolved spelling: `casedPath` of an existing path
  // behind the link lands outside the location and would report the less
  // useful "not inside rootPath" — the link is the reason, so it must be named.
  assertNoLinkAbove(rootAbs, lexicalAbs, target);
  const abs = casedPath(lexicalAbs);
  const rel = path.relative(rootAbs, abs).split(path.sep).join('/');
  // `C:\DATA` or `C:\Data\` is the root: the worker reads an empty path as
  // "walk everything", which a caller of the targeted mode did not ask for.
  if (rel === '') {
    throw new Error(`paths must name files or folders inside rootPath, got: ${target}`);
  }
  return rel;
}

/**
 * The configured spelling of a location root. `assertLocationRoot` accepts
 * every spelling that resolves to a configured root, but the index worker keys
 * its per-root build chain on the string it is handed: `c:\Data` next to
 * `C:\Data` would run two full builds on the same `index.db` at once. Run
 * `assertLocationRoot` first.
 */
function configuredRoot(rootPath: string): string {
  const key = canonicalPathKey(rootPath);
  return rawRoots.find((root) => canonicalPathKey(root) === key) ?? rootPath;
}

/**
 * Guard for the tools that read the file/tag index: the location must be a
 * configured root that already has an index. Unlike the worker's plain read
 * paths this never creates an empty `index.db` for a location nobody indexed
 * — that would turn "not indexed" into a silent, sticky zero-result answer.
 *
 * Resolves once a file/tag rebuild the dir-watcher has scheduled is over (or
 * after {@link INDEX_SETTLE_WAIT_MS}), so a search right after an external
 * change does not answer from the old index. A slow or failing full-text
 * pass does not hold it up: that is a different index.
 */
async function openFileIndex(rootPath: string): Promise<IndexSettleState> {
  assertLocationRoot(rootPath);
  if (!fileIndexExists(rootPath)) {
    throw new Error(NO_FILE_INDEX);
  }
  return whenIndexSettled(rootPath, INDEX_SETTLE_WAIT_MS);
}

/**
 * Appended to read results that did not wait for an in-flight rebuild. Names
 * the build tool for the index kind that was read — except that a failing
 * file/tag index is what to rebuild first even for the full-text index, whose
 * incremental build reads its rows.
 */
function settleNote(
  rootPath: string,
  state: IndexSettleState,
  kind: IndexKind
): { indexSyncPending?: true; note?: string } {
  if (state !== 'timeout' && state !== 'error') return {};
  const build =
    kind === 'files' || indexSyncState(rootPath) === 'error' ? 'whale_build_index' : 'whale_build_fulltext';
  return {
    indexSyncPending: true,
    note:
      state === 'timeout'
        ? `A rebuild triggered by recent changes under this location was still running after ${INDEX_SETTLE_WAIT_MS / 1000} s, so these results may lag behind the disk. Call again, or ${build} to rebuild now.`
        : `The automatic rebuild of this index failed and is being retried, so these results may be stale. Call ${build} with this rootPath to rebuild it now and see the error.`,
  };
}

/** One location's file/tag index state after a write tool ran. */
type IndexSync = {
  rootPath: string;
  status: 'refreshed' | 'error';
  /** How many changed paths were re-checked. */
  paths: number;
  error?: string;
};

/**
 * `root`-relative forward-slash path of `target`, or null when outside.
 *
 * The indexer stores a file under the spelling the full walk used: that walk
 * never descends into a linked FOLDER, so rows behind such a link live under
 * the real folder, while a linked FILE is recorded under the link's own name.
 * So the folder part of the target is resolved and the final name is kept as
 * given. A target that is already gone (delete, move) still has its folder.
 */
function relativeUnder(root: string, target: string): string | null {
  const real = (p: string): string => {
    try {
      return realpathSync.native(p);
    } catch {
      return p;
    }
  };
  const resolvedTarget = path.join(real(path.dirname(target)), path.basename(target));
  for (const [r, t] of [
    [real(root), resolvedTarget],
    [root, target],
  ]) {
    if (!isSameOrDescendantPath(r, t)) continue;
    const rel = path.relative(r, t);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join('/');
    }
  }
  return null;
}

/**
 * Bring the file/tag index back in line with what a write tool just changed,
 * before the tool answers. The dir-watcher would get there on its own ~2 s
 * later, and only for paths it actually watches (per-dir mode, folders
 * created a moment ago); it drops `.whale/**` events on purpose, so a tag
 * written to a sidecar stays invisible to whale_search until this refresh.
 *
 * Only locations that already have an index are refreshed — never create one
 * unprompted (same rule as the watcher). A failed refresh is reported, not
 * hidden: the write itself already succeeded, so the tool result stays
 * successful and carries `indexSync[].status = "error"`.
 *
 * `touched` must be on-disk-cased (see {@link casedPath}) and captured
 * before a move/delete removes the source.
 */
async function syncIndexAfterWrite(touched: readonly string[]): Promise<IndexSync[]> {
  const out: IndexSync[] = [];
  if (touched.length === 0) return out;
  for (const rootPath of rawRoots) {
    if (!fileIndexExists(rootPath)) continue;
    const rels: string[] = [];
    for (const p of touched) {
      const rel = relativeUnder(rootPath, p);
      if (rel) rels.push(rel);
    }
    if (rels.length === 0) continue;
    try {
      await request('index:refreshPaths', { rootPath, paths: rels });
      out.push({ rootPath, status: 'refreshed', paths: rels.length });
    } catch (e) {
      console.warn(`[mcp] file/tag index refresh after a write failed for ${rootPath}:`, e);
      out.push({
        rootPath,
        status: 'error',
        paths: rels.length,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return out;
}

/** `indexSync` only when there is something to report. */
function withIndexSync(sync: IndexSync[]): { indexSync?: IndexSync[] } {
  return sync.length > 0 ? { indexSync: sync } : {};
}

/** Register every tool on a (per-session) McpServer instance. */
export function registerMcpTools(server: McpServer): void {
  // ---- discovery ----------------------------------------------------------

  server.registerTool(
    'whale_roots',
    {
      title: 'Configured locations',
      description:
        'List the location roots WhaleTag has open, with their search-index status ' +
        'and the next step to take when a search index is missing or stale (hint). ' +
        'File tools require a rootPath from this list. Call this first, or use ' +
        'whale_add_location to add an existing directory as a new location.',
    },
    async () => {
      try {
        const roots = await Promise.all(
          rawRoots.map(async (rootPath) => {
            try {
              const status = await request('index:status', { rootPath });
              let fulltext = false;
              try {
                fulltext = await request('fulltext:has', { rootPath });
              } catch {
                fulltext = false;
              }
              const sync = indexSyncState(rootPath);
              const fulltextSync = indexSyncState(rootPath, 'fulltext');
              // Say what the next step is instead of leaving "0 files" to be
              // read as an empty location (docs/21 §5).
              const hints: string[] = [];
              const serverReadOnly = loadMcpConfig().readOnly;
              if (status.error) {
                // indexStatus refused the index store itself — a `.whale` that
                // is a link (meta-dir.ts). `exists: false` then means "unusable",
                // not "never built": pointing at whale_build_index would only
                // bounce the client into the same refusal.
                hints.push(
                  'The file/tag index of this location is unusable (see error). whale_search, whale_advanced_search and whale_list_tags do not work here, and neither does whale_build_index until the cause is fixed.'
                );
              } else if (!status.exists) {
                hints.push(
                  isReadOnlyPath(rootPath)
                    ? 'No file/tag index yet, and the location is read-only, so whale_build_index is refused here: build it from the WhaleTag search bar.'
                    : serverReadOnly
                      ? 'No file/tag index yet. MCP is in read-only mode, so whale_build_index is refused: enable MCP writes in WhaleTag settings, or build it once from the WhaleTag search bar. From then on the index keeps itself up to date.'
                      : 'No file/tag index yet: call whale_build_index with this rootPath, then whale_build_fulltext if you need content search.'
                );
              } else if (!status.ready) {
                hints.push(
                  'The file/tag index lists no files. If the location is not empty, call whale_build_index to rebuild it (an interrupted build leaves an empty index).'
                );
              }
              // Each index kind gets its own verdict and its own build tool.
              if (sync === 'error') {
                hints.push(
                  'Automatic indexing of this location is failing (the watcher keeps retrying), so search results may be stale: call whale_build_index with this rootPath to rebuild it and surface the error.'
                );
              }
              if (sync !== 'error' && fulltextSync === 'error') {
                hints.push(
                  'The automatic full-text rebuild of this location is failing (the watcher keeps retrying), so whale_fulltext_search results may be stale: call whale_build_fulltext with this rootPath to rebuild it and surface the error.'
                );
              }
              if (sync === 'pending' || fulltextSync === 'pending') {
                hints.push(
                  `Indexing is in progress: search tools wait up to ${INDEX_SETTLE_WAIT_MS / 1000} s for it, then answer.`
                );
              } else if (sync === 'unwatched') {
                hints.push('Not watched for external changes: files changed by other programs only enter the index on the next whale_build_index.');
              }
              return {
                rootPath,
                ...status,
                fulltextIndexed: fulltext,
                locationReadOnly: isReadOnlyPath(rootPath),
                indexSync: sync,
                fulltextSync,
                ...(hints.length > 0 ? { hint: hints.join(' ') } : {}),
              };
            } catch (e) {
              // Surface the failure: an index worker that is down must not look
              // like a location that happens to contain zero files. The sync
              // fields come from the watcher and are still meaningful.
              return {
                rootPath,
                count: 0,
                ready: false,
                exists: false,
                fulltextIndexed: false,
                locationReadOnly: isReadOnlyPath(rootPath),
                indexSync: indexSyncState(rootPath),
                fulltextSync: indexSyncState(rootPath, 'fulltext'),
                error: e instanceof Error ? e.message : String(e),
                hint: "The index worker could not report this location (see error). whale_search and the other index tools fail the same way until it is back.",
              };
            }
          })
        );
        return ok({ roots, readOnly: loadMcpConfig().readOnly });
      } catch (e) {
        return fail('whale_roots', e);
      }
    }
  );

  server.registerTool(
    'whale_add_location',
    {
      title: 'Add location',
      description:
        'Add an existing directory to WhaleTag as a location, without restarting the app. ' +
        'Expands the files MCP can read and requires explicit user approval in the app window. ' +
        'After the acknowledgement, file/tag tools can use it and its configuration is persisted. ' +
        'Search indexes are separate: call whale_build_index on the new rootPath ' +
        '(whale_build_fulltext for content search), then whale_roots.',
      inputSchema: {
        path: z
          .string()
          .min(1)
          .describe('Absolute path of an existing directory to add'),
        name: z
          .string()
          .max(200)
          .optional()
          .describe('Display name; blank or omitted uses the directory name'),
        readOnly: z
          .boolean()
          .default(false)
          .describe('Protect this location from all MCP/renderer writes'),
      },
    },
    async ({ path: requestedPath, name, readOnly }) =>
      serializeLocationAddition(async () => {
        try {
          ensureWritable();
          if (!path.isAbsolute(requestedPath)) {
            throw new Error('path must be absolute');
          }
          // An agent-chosen UNC / WebDAV / device path must not reach
          // `realpath` before the user has approved it: on Windows the
          // resolve itself opens the SMB session and authenticates as the
          // logged-on user (NetNTLMv2 hash disclosure; the distinct error
          // text and latency are an intranet oracle). It may only be
          // resolved when it already names something inside a location the
          // user added themselves — then the share is theirs, not the
          // agent's (see isNetworkOrDevicePath).
          if (isNetworkOrDevicePath(requestedPath)) {
            try {
              assertLexicallyWithinAllowedRoot(requestedPath);
            } catch {
              throw new Error(
                'Refused: a network (UNC) or device path is not resolved by ' +
                  'whale_add_location. Add the share as a location from the app first.'
              );
            }
          }
          const rootPath = await realpath(requestedPath);
          const info = await stat(rootPath);
          if (!info.isDirectory()) {
            throw new Error('path is not a directory');
          }

          const existing = existingLocationRoot(rootPath);
          if (existing) {
            return ok({
              added: false,
              alreadyConfigured: true,
              rootPath: existing,
              message: 'Location already configured; its name and access mode are unchanged.',
            });
          }

          const displayName = locationDisplayName(
            name?.trim() || path.basename(rootPath) || rootPath
          );
          await approve(
            'whale_add_location',
            'Add a new WhaleTag location with the path and access shown below?',
            [
              `Name: ${displayName}`,
              `Path: ${visibleApprovalText(rootPath)}`,
              `Access: ${readOnly ? 'read-only' : 'read and write'}`,
              'This expands the directories external MCP clients can read.',
            ]
          );

          // The user may have added the same directory through the UI while the
          // approval dialog was open. Treat that as idempotent success.
          const addedWhileWaiting = existingLocationRoot(rootPath);
          if (addedWhileWaiting) {
            return ok({
              added: false,
              alreadyConfigured: true,
              rootPath: addedWhileWaiting,
              message: 'Location already configured; its name and access mode are unchanged.',
            });
          }

          // fs-roots accepts renderer pushes only for user-picked/approved roots.
          // Record the explicit approval before the renderer sends its new list.
          rememberPickedRoot(rootPath);
          await flushKnownRootsWrites();
          await requestLocationAddition({
            path: rootPath,
            name: displayName,
            readOnly,
          });
          return ok({
            added: true,
            rootPath,
            name: displayName,
            readOnly,
            persisted: true,
            indexing: {
              triggered: false,
              hint:
                'The location is not indexed yet. Call whale_build_index with its ' +
                'rootPath to build the file/tag index (whale_search, ' +
                'whale_advanced_search and whale_list_tags read it), then ' +
                'whale_build_fulltext if you need content search.',
            },
          });
        } catch (e) {
          return fail('whale_add_location', e);
        }
      })
  );

  server.registerTool(
    'whale_search',
    {
      title: 'Search files',
      description:
        'FTS trigram search over file names, paths and tags within a location. ' +
        'Reads the location\'s file/tag index: whale_roots shows whether one exists; ' +
        'if whale_roots reports exists=false (or this tool answers "no file/tag index ' +
        'yet"), call whale_build_index with the same rootPath — no WhaleTag UI needed. ' +
        'Best for "find files like X". Use whale_advanced_search for tag/size/date filters.',
      inputSchema: {
        rootPath: z.string().describe('Location root from whale_roots'),
        q: z.string().min(1).describe('Search text (matches name/path/tags)'),
        pathPrefix: z.string().default('').describe(PATH_PREFIX_DESCRIPTION),
        limit: z.number().int().min(1).max(50).default(25).describe('Max results (server caps at 50)'),
      },
    },
    async ({ rootPath, q, pathPrefix, limit }) => {
      try {
        const state = await openFileIndex(rootPath);
        const hits = await request('index:query', { rootPath, q, pathPrefix });
        return ok({ count: hits.length, results: hits.slice(0, limit), ...settleNote(rootPath, state, 'files') });
      } catch (e) {
        return fail('whale_search', e);
      }
    }
  );

  server.registerTool(
    'whale_advanced_search',
    {
      title: 'Advanced search',
      description:
        'Structured file search: all filters AND together. Reads the location\'s ' +
        'file/tag index (see whale_roots; build it with whale_build_index when ' +
        'exists=false). Tag names match the location vocabulary (see whale_list_tags). ' +
        'Sizes in bytes, times in epoch ms.',
      inputSchema: {
        rootPath: z.string(),
        pathPrefix: z.string().default('').describe(PATH_PREFIX_DESCRIPTION),
        text: z.string().default(''),
        tags: z.array(z.string()).default([]),
        tagMatch: z.enum(['all', 'any']).default('all'),
        excludeTags: z.array(z.string()).default([]),
        type: z.enum(['any', 'files', 'folders']).default('any'),
        extensions: z.array(z.string()).default([]),
        sizeMinBytes: z.number().int().nullable().default(null),
        sizeMaxBytes: z.number().int().nullable().default(null),
        modifiedAfter: z.number().int().nullable().default(null),
        modifiedBefore: z.number().int().nullable().default(null),
        limit: z.number().int().min(1).max(300).default(50),
      },
    },
    async ({ rootPath, pathPrefix, limit, ...query }) => {
      try {
        const state = await openFileIndex(rootPath);
        const hits = await request('index:advanced', {
          rootPath,
          pathPrefix,
          q: {
            text: query.text ?? '',
            tags: query.tags ?? [],
            tagMatch: query.tagMatch ?? 'all',
            excludeTags: query.excludeTags ?? [],
            type: query.type ?? 'any',
            extensions: query.extensions ?? [],
            sizeMinBytes: query.sizeMinBytes ?? null,
            sizeMaxBytes: query.sizeMaxBytes ?? null,
            modifiedAfter: query.modifiedAfter ?? null,
            modifiedBefore: query.modifiedBefore ?? null,
          },
        });
        return ok({ count: hits.length, results: hits.slice(0, limit), ...settleNote(rootPath, state, 'files') });
      } catch (e) {
        return fail('whale_advanced_search', e);
      }
    }
  );

  server.registerTool(
    'whale_fulltext_search',
    {
      title: 'Search file contents',
      description:
        'Full-text search over document CONTENTS (text, code, md, PDF…) with a match ' +
        'snippet per hit. Requires the location\'s full-text index (fulltextIndexed in ' +
        'whale_roots); if this tool answers "no full-text index yet", call ' +
        'whale_build_fulltext with the same rootPath.',
      inputSchema: {
        rootPath: z.string(),
        q: z.string().min(1),
        pathPrefix: z.string().default('').describe(PATH_PREFIX_DESCRIPTION),
        limit: z.number().int().min(1).max(100).default(25),
      },
    },
    async ({ rootPath, q, pathPrefix, limit }) => {
      try {
        assertLocationRoot(rootPath);
        // Same "never fake an answer from a missing index" rule as the
        // file/tag tools above (docs/21 §5).
        if (!(await request('fulltext:has', { rootPath }))) {
          throw new Error(NO_FULLTEXT_INDEX);
        }
        // Only the full-text pass is waited for here: a file/tag rebuild of
        // its own does not delay this index (docs/21 §5).
        const state = await whenIndexSettled(rootPath, INDEX_SETTLE_WAIT_MS, 'fulltext');
        const hits = await request('fulltext:search', { rootPath, q, pathPrefix });
        return ok({ count: hits.length, results: hits.slice(0, limit), ...settleNote(rootPath, state, 'fulltext') });
      } catch (e) {
        return fail('whale_fulltext_search', e);
      }
    }
  );

  server.registerTool(
    'whale_build_index',
    {
      title: 'Build file/tag index',
      description:
        '(Re)build the file/tag index of a location — the index whale_search, ' +
        'whale_advanced_search and whale_list_tags read. Call it when whale_roots ' +
        'reports exists=false, when a search answers "no file/tag index yet", or ' +
        'when results lag behind the disk (indexSyncPending / indexSync=unwatched). ' +
        'Writes only the app-owned .whale/index.db, never user files — but it is a ' +
        'write: refused in read-only mode and in read-only locations. The other ' +
        'write tools refresh what they change in this index themselves, so it ' +
        'does not need rebuilding after them (the full-text index is separate: ' +
        'whale_build_fulltext).',
      inputSchema: {
        rootPath: z.string().describe('Location root from whale_roots'),
        paths: z
          .array(z.string())
          .max(MAX_TARGETED_REFRESH_PATHS)
          .optional()
          .describe(
            'Optional: re-check only these files/folders (absolute or relative to ' +
              'rootPath) instead of walking the whole location; leave it out ' +
              'entirely for a full build. Ignored while the location has no index ' +
              'yet (the first call is always a full build). Entries must lie ' +
              'strictly inside rootPath and may not pass through a symbolic link ' +
              'or junction inside it.'
          ),
      },
    },
    async ({ rootPath, paths }) => {
      try {
        // Writes <root>/.whale/index.db — a mutating tool, so read-only mode
        // AND the location's own read-only mark apply (docs/21 §4.5).
        ensureWritable();
        assertLocationRoot(rootPath);
        assertWritable(rootPath);
        const root = configuredRoot(rootPath);
        // A `.whale` that is a link would put the index somewhere else than
        // this location. Refuse before the walk, not after it (meta-dir.ts).
        assertRealMetaPath(root, path.join(root, '.whale'));
        const targets = paths?.map((p) => rootRelativeTarget(root, p)) ?? [];
        if (paths && targets.length === 0) {
          throw new Error('paths must name at least one file or folder inside rootPath; omit it to rebuild the whole location');
        }
        if (targets.length > 0 && fileIndexExists(root)) {
          const res = await request('index:refreshPaths', { rootPath: root, paths: targets });
          return ok({ rootPath: root, mode: 'targeted', paths: targets.length, indexed: res.count });
        }
        const res = await request('index:build', { rootPath: root });
        // A full rebuild supersedes whatever the watcher was still retrying.
        noteManualRebuild(root);
        return ok({ rootPath: root, mode: 'full', indexed: res.count, ready: res.count > 0 });
      } catch (e) {
        return fail('whale_build_index', e);
      }
    }
  );

  server.registerTool(
    'whale_build_fulltext',
    {
      title: 'Build full-text index',
      description:
        '(Re)build the content index for a location (incremental — only changed files ' +
        'are re-extracted). Needed once before whale_fulltext_search works. Can take a ' +
        'while on large locations.',
      inputSchema: { rootPath: z.string() },
    },
    async ({ rootPath }) => {
      try {
        // Writes the fulltext DB — a mutating tool, so read-only mode applies
        // (docs/21 §4: read-only refuses every mutating tool), and so does the
        // location's own read-only mark.
        ensureWritable();
        assertLocationRoot(rootPath);
        assertWritable(rootPath);
        const root = configuredRoot(rootPath);
        const res = await request('fulltext:build', { rootPath: root });
        // Supersedes whatever the watcher was still retrying for this root.
        noteManualFulltextRebuild(root);
        return ok({ indexed: res.count });
      } catch (e) {
        return fail('whale_build_fulltext', e);
      }
    }
  );

  server.registerTool(
    'whale_list_tags',
    {
      title: 'List tags',
      description:
        'All tags present in the location index plus the tag library descriptions ' +
        '(the existing location vocabulary, not a complete built-in catalog). Use ' +
        'whale_smart_tag_catalog for canonical smart-tag semantics before tagging.',
      inputSchema: { rootPath: z.string() },
    },
    async ({ rootPath }) => {
      try {
        assertLocationRoot(rootPath);
        // The tag library lives in .whale/ and is readable without an index;
        // the tag list is not. Say so instead of returning a bare empty list
        // (docs/21 §5) — the client can then call whale_build_index.
        if (!fileIndexExists(rootPath)) {
          const library = await readTagLibrary(rootPath);
          return ok({
            tags: [],
            descriptions: library,
            indexReady: false,
            note: `${NO_FILE_INDEX} Tag counts are unavailable until then.`,
          });
        }
        const state = await whenIndexSettled(rootPath, INDEX_SETTLE_WAIT_MS);
        const [tags, library] = await Promise.all([
          request('index:tags', { rootPath }),
          readTagLibrary(rootPath),
        ]);
        return ok({
          tags,
          descriptions: library,
          indexReady: true,
          ...settleNote(rootPath, state, 'files'),
        });
      } catch (e) {
        return fail('whale_list_tags', e);
      }
    }
  );

  server.registerTool(
    'whale_list_directory',
    {
      title: 'List a directory',
      description: 'One level of a directory (folders first, alphabetical).',
      inputSchema: {
        path: z.string().describe('Absolute directory path'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(5000)
          .default(1000)
          .describe('Max entries to return (the directory may hold more)'),
      },
    },
    async ({ path: dirPath, limit }) => {
      try {
        assertWithinAllowedRoot(dirPath);
        // A flat directory with tens of thousands of files used to serialize
        // the whole listing into one JSON-RPC response (tens of MB) with no
        // cap, unlike whale_read_text's 16 MiB guard. Truncate and let the
        // client page by narrowing the path. The limit is pushed down into the
        // listing itself, so only the entries that are actually returned get
        // stat'ed — a 100k-file directory no longer costs 100k stats.
        const { entries, total } = await listDirectoryLimited(dirPath, limit);
        return ok({
          count: total,
          truncated: total > limit,
          entries: entries.map((e) => ({
            name: e.name,
            path: e.path,
            isDirectory: e.isDirectory,
            size: e.size,
            modified: e.modified,
            extension: e.extension,
          })),
        });
      } catch (e) {
        return fail('whale_list_directory', e);
      }
    }
  );

  // ---- reading ------------------------------------------------------------

  server.registerTool(
    'whale_read_text',
    {
      title: 'Read a text file',
      description:
        'Read a text file as UTF-8 (legacy encodings like GBK auto-detected). Returns ' +
        'a character window via offset/limit plus totalLength for paging. Refuses files ' +
        'above 16 MiB — use whale_extract_text (capped) for very large documents.',
      inputSchema: {
        path: z.string(),
        offset: z.number().int().min(0).default(0).describe('Character offset to start at'),
        limit: z.number().int().min(1).max(200000).default(20000).describe('Max characters to return'),
      },
    },
    async ({ path: filePath, offset, limit }) => {
      try {
        assertWithinAllowedRoot(filePath);
        // The whole file is decoded before slicing, so a multi-GB log would
        // OOM the main process even though the client asked for 20k chars.
        const info = await stat(filePath);
        if (!info.isFile()) {
          throw new Error(`Not a file: ${filePath}`);
        }
        if (info.size > MAX_TEXT_READ_BYTES) {
          throw new Error(
            `File is ${info.size} bytes; whale_read_text caps at ${MAX_TEXT_READ_BYTES}. ` +
              'Use whale_extract_text for a capped extract.'
          );
        }
        const text = await readTextFile(filePath);
        const totalLength = text.length;
        const slice = text.slice(offset, offset + limit);
        return ok({
          totalLength,
          offset,
          returned: slice.length,
          truncated: offset + slice.length < totalLength,
          text: slice,
        });
      } catch (e) {
        return fail('whale_read_text', e);
      }
    }
  );

  server.registerTool(
    'whale_extract_text',
    {
      title: 'Extract document text',
      description:
        'Extract plain text for summarization from a single document — supports PDF ' +
        '(via pdf.js), HTML (tags stripped) and text-like files (md, code, configs). ' +
        'Whitespace is collapsed and the result is capped. For plain text files with ' +
        'exact formatting / paging prefer whale_read_text.',
      inputSchema: { path: z.string() },
    },
    async ({ path: filePath }) => {
      try {
        assertWithinAllowedRoot(filePath);
        const info = await stat(filePath);
        const ext = path.extname(filePath).slice(1).toLowerCase();
        if (ext === 'pdf' && info.size > MAX_PDF_BYTES) {
          return {
            content: [
              {
                type: 'text' as const,
                text: `whale_extract_text: PDF is ${info.size} bytes; the extraction cap is ${MAX_PDF_BYTES} (128 MiB). Use a PDF splitter for very large documents.`,
              },
            ],
            isError: true,
          };
        }
        // Extraction runs in the index utilityProcess: pdfjs work is
        // CPU-heavy (must stay off the main event loop) and importing
        // fulltext.ts directly would pull index-db.ts into the main bundle
        // (crashes the packaged app — see the import note at the top).
        const text = await request('fulltext:extract', {
          fullPath: filePath,
          ext,
          size: info.size,
        });
        if (text === null) {
          return {
            content: [
              {
                type: 'text' as const,
                text: `whale_extract_text: no extractable text (${ext || 'no extension'}; office formats are not supported)`,
              },
            ],
            isError: true,
          };
        }
        return ok({ path: filePath, length: text.length, text });
      } catch (e) {
        return fail('whale_extract_text', e);
      }
    }
  );

  server.registerTool(
    'whale_smart_tag_catalog',
    {
      title: 'Smart tag catalog',
      description:
        'Return the canonical smart-tag vocabulary for Kanban workflow, urgency ' +
        'quadrants, ratings, dynamic dates, periods and WGS-84 map coordinates. ' +
        'Read this before semantic tagging; no location or existing index is required.',
      inputSchema: {},
    },
    async () => {
      try {
        return ok(createSmartTagCatalog());
      } catch (e) {
        return fail('whale_smart_tag_catalog', e);
      }
    }
  );

  server.registerTool(
    'whale_get_meta',
    {
      title: 'Read file metadata',
      description:
        "Batch-read WhaleTag sidecar metadata (tags, description, color) for up to 200 " +
        'files. Paths without metadata are omitted. Note: files can also carry tags ' +
        'embedded in their name (name[tag1 tag2].ext) — those appear in search results.',
      inputSchema: {
        paths: z.array(z.string()).min(1).max(200),
      },
    },
    async ({ paths }) => {
      try {
        for (const p of paths) assertWithinAllowedRoot(p);
        const metas = await readSidecardsForPaths(paths);
        return ok({ metas });
      } catch (e) {
        return fail('whale_get_meta', e);
      }
    }
  );

  // ---- organizing: metadata (sidecar-only, auto-allowed) ------------------

  server.registerTool(
    'whale_apply_tags',
    {
      title: 'Add/remove tags',
      description:
        'Add and/or remove tags on files. Merge-safe against concurrent UI edits; ' +
        'existing tags/description are preserved. Stored in .whale/ sidecar metadata ' +
        '— user file names and contents are never modified. Within built-in ' +
        'workflow values, quadrant, rating, date or period families the newest ' +
        'value wins. Custom workflow stages are not automatically recognized: ' +
        'remove every previous stage explicitly in the same call. Use exact canonical ' +
        'stored values from whale_smart_tag_catalog (for example 5star, not star5); ' +
        'UI aliases are not resolved by this tool. Use whale_list_tags to discover ' +
        'custom values already present in the location. Where the location has a ' +
        'file/tag index, it is refreshed before this tool answers (see indexSync in ' +
        'the result), so whale_search finds the new tags right away.',
      inputSchema: {
        paths: z.array(z.string()).min(1).max(500),
        // 200 characters per tag matches what the tag editor accepts: an
        // unbounded string would be persisted into every file's sidecar.
        add: z.array(z.string().max(200)).max(50).default([]),
        remove: z.array(z.string().max(200)).max(50).default([]),
      },
    },
    async ({ paths, add, remove }) => {
      try {
        ensureWritable();
        const removeSet = new Set(remove ?? []);
        const results: unknown[] = [];
        const errors: { path: string; error: string }[] = [];
        const tagged: string[] = [];
        for (const p of paths) {
          try {
            assertNotLocationRoot(p);
            assertWithinAllowedRoot(p);
            const res = await updateFileTags(p, (current) => {
              const kept = current.filter((t) => !removeSet.has(t));
              // Normalize smart tags (rating/workflow/quadrant/date) exactly
              // like the renderer's tag-edit paths — an external client must
              // not write shapes the UI would never produce.
              return normalizeSmartTags([...kept, ...(add ?? [])]);
            });
            results.push({ path: p, before: res.before, after: res.after });
            tagged.push(casedPath(p));
          } catch (e) {
            errors.push({ path: p, error: e instanceof Error ? e.message : String(e) });
          }
        }
        // Tags are index columns: refresh now so the very next whale_search
        // sees them (the dir-watcher drops .whale/** events on purpose).
        const indexSync = await syncIndexAfterWrite(tagged);
        return batchResult(
          { updated: results.length, results, errors, ...withIndexSync(indexSync) },
          paths.length
        );
      } catch (e) {
        return fail('whale_apply_tags', e);
      }
    }
  );

  server.registerTool(
    'whale_write_description',
    {
      title: 'Write a description',
      description:
        "Write a file's description (sidecar metadata, visible and searchable in " +
        'WhaleTag). This is the recommended landing spot for summaries: it lives in ' +
        '.whale/ metadata and never touches the user file itself.',
      inputSchema: {
        path: z.string(),
        description: z.string().max(10000),
      },
    },
    async ({ path: filePath, description }) => {
      try {
        ensureWritable();
        assertNotLocationRoot(filePath);
        assertWithinAllowedRoot(filePath);
        // Locked read-modify-write so a concurrent tag edit to the same file
        // can't be clobbered by a stale snapshot (merge-over-wipe).
        await mutateSidecar(filePath, (current) => ({
          ...current,
          description,
        }));
        return ok({ path: filePath, descriptionLength: description.length });
      } catch (e) {
        return fail('whale_write_description', e);
      }
    }
  );

  // ---- organizing: file operations ----------------------------------------
  // Only deletion is approval-gated. Rename / move / copy / zip / create never
  // destroy data (nothing overwrites; delete goes to the recycle bin), so they
  // run on ensureWritable() + the path fences alone: read-only mode and
  // allowed-roots confinement are now the only gates, and each tool checks
  // them BEFORE touching the filesystem.

  server.registerTool(
    'whale_move_files',
    {
      title: 'Move files',
      description:
        'Move files/folders into a destination folder. Never overwrites (a name clash ' +
        'fails that entry). Sidecar metadata and thumbnails move along automatically. ' +
        'Runs without user approval unless the server is read-only.',
      inputSchema: {
        paths: z.array(z.string()).min(1).max(200),
        destDir: z.string().describe('Destination directory (must be inside a configured location)'),
      },
    },
    async ({ paths, destDir }) => {
      try {
        ensureWritable();
        for (const p of paths) {
          assertNotLocationRoot(p);
          assertBothEndsInside(p, path.join(destDir, path.basename(p)));
        }
        const errors: { path: string; error: string }[] = [];
        let moved = 0;
        const touched: string[] = [];
        for (const p of paths) {
          // Capture the source spelling before it disappears: index rows are
          // keyed by exact path, so the old row can only be purged by it.
          const source = casedPath(p);
          const target = path.join(destDir, path.basename(p));
          try {
            await moveEntry(p, target);
            moved += 1;
            touched.push(source, casedPath(target));
          } catch (e) {
            errors.push({ path: p, error: e instanceof Error ? e.message : String(e) });
          }
        }
        const indexSync = await syncIndexAfterWrite(touched);
        return batchResult({ moved, errors, ...withIndexSync(indexSync) }, paths.length);
      } catch (e) {
        return fail('whale_move_files', e);
      }
    }
  );

  server.registerTool(
    'whale_rename',
    {
      title: 'Rename files and folders',
      description:
        'Rename files/folders in place (same directory; use whale_move_files to move). ' +
        'Never overwrites: a name clash — including a letter-case-only change on Windows ' +
        'or macOS — fails that entry. Sidecar metadata (tags, description) and thumbnails ' +
        'follow automatically. Runs without user approval unless the server is read-only.',
      inputSchema: {
        items: z
          .array(
            z.object({
              path: z
                .string()
                .describe('Existing file or folder (must be inside a configured location)'),
              newName: z.string().min(1).max(255).describe('New name for the entry itself, without any path'),
            })
          )
          .min(1)
          .max(200),
      },
    },
    async ({ items }) => {
      try {
        ensureWritable();
        // Validate the whole batch before the first write: a bad name or an
        // out-of-fence path is a client bug, not a per-item failure.
        const plan = items.map((item) => {
          assertNotLocationRoot(item.path);
          const target = renameTarget(item.path, item.newName);
          assertBothEndsInside(item.path, target);
          return { item, target };
        });
        const results: { from: string; to: string }[] = [];
        const errors: { path: string; error: string }[] = [];
        const touched: string[] = [];
        for (const { item, target } of plan) {
          // Capture the old spelling before it disappears: index rows are
          // keyed by exact path, so the old row can only be purged by it.
          const source = casedPath(item.path);
          try {
            if (!existsSync(item.path)) throw new Error(`No such file or folder: ${item.path}`);
            await renameEntry(item.path, target);
            results.push({ from: source, to: casedPath(target) });
            touched.push(source, casedPath(target));
          } catch (e) {
            errors.push({ path: item.path, error: e instanceof Error ? e.message : String(e) });
          }
        }
        const indexSync = await syncIndexAfterWrite(touched);
        return batchResult(
          { renamed: results.length, results, errors, ...withIndexSync(indexSync) },
          items.length
        );
      } catch (e) {
        return fail('whale_rename', e);
      }
    }
  );

  server.registerTool(
    'whale_copy_files',
    {
      title: 'Copy files',
      description:
        'Copy files/folders into a destination folder (recursive). Never overwrites. ' +
        'Sidecar metadata and thumbnails are carried along. ' +
        'Runs without user approval unless the server is read-only.',
      inputSchema: {
        paths: z.array(z.string()).min(1).max(200),
        destDir: z.string(),
      },
    },
    async ({ paths, destDir }) => {
      try {
        ensureWritable();
        for (const p of paths) {
          assertNotLocationRoot(p);
          assertBothEndsInside(p, path.join(destDir, path.basename(p)));
        }
        const errors: { path: string; error: string }[] = [];
        let copied = 0;
        const touched: string[] = [];
        for (const p of paths) {
          const target = path.join(destDir, path.basename(p));
          try {
            await copyEntry(p, target);
            copied += 1;
            touched.push(casedPath(target));
          } catch (e) {
            errors.push({ path: p, error: e instanceof Error ? e.message : String(e) });
          }
        }
        const indexSync = await syncIndexAfterWrite(touched);
        return batchResult({ copied, errors, ...withIndexSync(indexSync) }, paths.length);
      } catch (e) {
        return fail('whale_copy_files', e);
      }
    }
  );

  server.registerTool(
    'whale_create_folder',
    {
      title: 'Create a folder',
      description:
        'Create a folder (idempotent). Runs without user approval unless the server is read-only.',
      inputSchema: { path: z.string() },
    },
    async ({ path: dirPath }) => {
      try {
        ensureWritable();
        assertWithinAllowedRoot(dirPath);
        await createDirectory(dirPath);
        const indexSync = await syncIndexAfterWrite([casedPath(dirPath)]);
        return ok({ created: dirPath, ...withIndexSync(indexSync) });
      } catch (e) {
        return fail('whale_create_folder', e);
      }
    }
  );

  server.registerTool(
    'whale_delete_files',
    {
      title: 'Delete files',
      description:
        'Delete files/folders after user approval. By default they move to the OS recycle bin ' +
        '(recoverable). On a Windows network share or other volume without a recycle bin, the ' +
        'default call returns TRASH_UNAVAILABLE without deleting anything; retry with ' +
        'permanent=true ONLY when the user explicitly intends irreversible deletion. Permanent ' +
        'mode additionally asks the user to confirm the named items in a native main-process ' +
        'dialog. Sidecar metadata is cleaned up.',
      inputSchema: {
        paths: z.array(z.string()).min(1).max(200),
        permanent: z.boolean().optional().describe(
          'Irreversibly delete instead of using the recycle bin. Requires an additional native ' +
          'confirmation. Omit or use false for recoverable deletion.'
        ),
      },
    },
    async ({ paths, permanent = false }) => {
      try {
        for (const p of paths) {
          assertNotLocationRoot(p);
          assertWithinAllowedRoot(p);
          // Never ask about a path that the permanent operation would refuse.
          if (permanent) assertDeletable(p);
        }
        await approve(
          'whale_delete_files',
          permanent
            ? `Permanently delete ${paths.length} item${paths.length === 1 ? '' : 's'}; this cannot be undone`
            : `Delete ${paths.length} item${paths.length === 1 ? '' : 's'} (to recycle bin)`,
          shortList(paths)
        );
        if (permanent) {
          // The MCP approval can be a path-free system toast. Irreversible
          // deletion also needs the native prompt that names the actual items.
          const confirmed = await confirmPermanentDelete(
            paths,
            BrowserWindow.getAllWindows().find(
              (win) => !win.isDestroyed() && !isMcpApprovalWindow(win)
            ) ?? null
          );
          if (!confirmed) {
            throw new Error(`${DELETE_CANCELLED}: the permanent delete was cancelled`);
          }
          // The native dialog is a second wait: policy may have changed while
          // it was open. deletePath re-checks each location before every rm.
          ensureWritable();
        }
        const errors: { path: string; error: string }[] = [];
        let deleted = 0;
        const touched: string[] = [];
        for (const p of paths) {
          // Spelling captured before the entry is gone (see whale_move_files).
          const source = casedPath(p);
          try {
            // The MCP global flag is separate from deletePath's per-location
            // checks; policy may change during a slow network batch.
            ensureWritable();
            await deletePath(p, !permanent);
            deleted += 1;
            touched.push(source);
          } catch (e) {
            errors.push({ path: p, error: e instanceof Error ? e.message : String(e) });
          }
        }
        const indexSync = await syncIndexAfterWrite(touched);
        return batchResult(
          { deleted, permanent, errors, ...withIndexSync(indexSync) },
          paths.length
        );
      } catch (e) {
        return fail('whale_delete_files', e);
      }
    }
  );

  server.registerTool(
    'whale_zip_files',
    {
      title: 'Zip files',
      description:
        'Package files/folders into a zip archive (OS tool, no size limit). The archive ' +
        'path must not exist yet. Runs without user approval unless the server is read-only.',
      inputSchema: {
        paths: z.array(z.string()).min(1).max(500),
        zipPath: z.string().describe('Absolute archive path to create (must not exist)'),
      },
    },
    async ({ paths, zipPath }) => {
      try {
        ensureWritable();
        for (const p of paths) assertWithinAllowedRoot(p);
        assertWithinAllowedRoot(zipPath);
        const archive = await zipEntries(paths, zipPath);
        const indexSync = await syncIndexAfterWrite([casedPath(zipPath)]);
        return ok({ archive, ...withIndexSync(indexSync) });
      } catch (e) {
        return fail('whale_zip_files', e);
      }
    }
  );

  server.registerTool(
    'whale_create_text_file',
    {
      title: 'Create a text file',
      description:
        'Create a UTF-8 text file (e.g. a Markdown report consolidating findings). ' +
        'Refuses to overwrite an existing file. Runs without user approval unless the server is read-only.',
      inputSchema: {
        path: z.string(),
        content: z.string().max(1000000),
      },
    },
    async ({ path: filePath, content }) => {
      try {
        ensureWritable();
        assertWithinAllowedRoot(filePath);
        await createTextFile(filePath, content);
        const indexSync = await syncIndexAfterWrite([casedPath(filePath)]);
        return ok({
          created: filePath,
          bytes: Buffer.byteLength(content, 'utf8'),
          ...withIndexSync(indexSync),
        });
      } catch (e) {
        return fail('whale_create_text_file', e);
      }
    }
  );
}

/** Keep rawRoots in sync with renderer pushes (called by mcp-server init). */
export function watchRawRoots(): () => void {
  // initMcpServer may run after the renderer's first push. Seed the snapshot
  // instead of leaving whale_roots empty until the next location change.
  rawRoots = getRawAllowedRoots();
  return onAllowedRootsChanged((roots) => {
    rawRoots = roots;
  });
}
