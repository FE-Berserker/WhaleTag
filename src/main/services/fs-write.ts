/**
 * File operations shared by every transport that can change a location: the
 * `fs:*` IPC handlers (src/main/ipc/fs-write.ts) and the MCP tools
 * (src/main/mcp/mcp-tools.ts). Nothing here knows about `ipcMain`, the
 * renderer event or approval dialogs — those belong to the transports.
 *
 * The allowed-root / read-only / own-subtree guards stay INSIDE these
 * functions on purpose. Two transports call them, and one enforcement point
 * cannot be forgotten by either (docs/13 §10).
 *
 * IMPORTANT (file-manager mindset): every function here rejects on failure so
 * the caller can surface the error and suppress optimistic UI updates.
 * Never resolve a failed IO with a success sentinel.
 */

import path from 'path';
import { constants, existsSync, realpathSync, statSync, promises as fsp } from 'fs';
import { shell } from 'electron';
import { execFile, type ExecFileOptions } from 'child_process';
import { nextAvailableName } from '../../shared/dedupe-name';
import type { FileTransferResult, ImportExternalResult } from '../../shared/ipc-types';
import { TRASH_UNAVAILABLE } from '../../shared/trash';
import { assertNoPendingOwnership, removeSidecar, moveSidecar, copySidecar } from '../sidecar';
import { removeThumbnail, moveThumbnail, copyThumbnail } from '../thumbnail';
import { invalidateRecursiveScan } from '../recursive-cache';
import { atomicWriteBytes, atomicWriteText } from '../atomic-write';
import { mapWithConcurrency } from '../concurrency';
import { withLock } from '../dir-lock';
import { hasMetaDirSegment } from '../meta-dir';
import {
  assertNoPendingMove, startCrossVolumeMove, captureIdentity, finishMoveCleanup, flushMetadataRetries,
  queueTransfer, trackMetadataWork,
} from './metadata-retry';
import { importSidecars, type ImportedFile } from './import-sidecars';
import { isTrashAvailable } from './trash-support';
import {
  assertNotLocationRoot,
  assertNotProtectedDir,
  assertWritable,
  assertWritableResolved,
  assertWithinAllowedRoot,
} from '../allowed-roots';
import { CASE_INSENSITIVE_FS, foldPath, isSameOrDescendantPath } from '../path-fold';
import { PYTHON_ZIP_SCRIPT, pythonZipPairs } from '../desktop-linux';
import { isPickedFile } from '../picked-sources';

/**
 * `.whale` belongs to the app, and no file operation may change it — on
 * either side of a move/copy, source or destination (see `hasMetaDirSegment`
 * for what goes wrong otherwise). The list never shows the folder, so only a
 * hand-written IPC or MCP call reaches these entry points with such a path;
 * the gate is lexical and runs before anything touches the filesystem.
 */
export function assertNotMetaDirPath(target: string): void {
  if (hasMetaDirSegment(target)) {
    throw new Error(
      `Refused: ${target} is WhaleTag's metadata folder (.whale) or lies inside it, ` +
        'which no file operation may change'
    );
  }
}

/**
 * Creates a directory, together with any parent that is missing. Refuses when
 * the folder is already there, the way `createTextFile` refuses a file: "New
 * folder" naming an existing folder used to report success and change nothing.
 *
 * The refusal matters most for "new folder with tag", which writes the tag
 * right after creating the entry. Against an existing folder that write stamped
 * the new tag over the tags and description the folder already carried.
 */
export async function createDirectory(dirPath: string): Promise<void> {
  assertNotMetaDirPath(dirPath);
  assertWithinAllowedRoot(dirPath);
  assertWritable(dirPath);
  await fsp.mkdir(path.dirname(dirPath), { recursive: true });
  try {
    await fsp.mkdir(dirPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`File already exists: ${dirPath}`, { cause: err });
    }
    throw err;
  }
  // A new subfolder changes its ancestors' recursive listings — invalidate
  // them (best-effort, mirrors the cache cleanup in the other fs handlers).
  await invalidateRecursiveScan(dirPath).catch(() => undefined);
}

/**
 * Creates a UTF-8 text file. Rejects if it already exists — never silently
 * clobber an existing file (data-safety).
 */
export async function createTextFile(filePath: string, content: string): Promise<void> {
  assertNotMetaDirPath(filePath);
  assertWithinAllowedRoot(filePath);
  assertWritable(filePath);
  try {
    // Atomic no-clobber create: an existsSync + writeFile pair would allow a
    // second process to create the file in between and then get overwritten.
    await fsp.writeFile(filePath, content, { encoding: 'utf8', flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`File already exists: ${filePath}`, { cause: err });
    }
    throw err;
  }
}

/**
 * Re-resolve the parent at publish time so an export junction cannot land in
 * `.whale` — or in the app's own data folder. The target file does not exist
 * yet, so only its parent can be resolved; `setProtectedDirs` registers that
 * folder by this (native) spelling as well, which is what a picked junction
 * into it resolves to.
 */
function assertExportTargetAllowed(filePath: string): void {
  const target = path.join(realpathSync.native(path.dirname(filePath)), path.basename(filePath));
  assertNotMetaDirPath(target);
  assertNotProtectedDir(target);
}

/**
 * Writes a base64-encoded file (e.g. exported chart image) to disk.
 *
 * Inside the locations this is an ordinary write. Outside them the only path
 * that passes is one the user just named in the native "Save image as…"
 * dialog — main handed it to the renderer and takes it back once
 * (picked-sources.ts). A read-only location still refuses, picked or not,
 * including through a junction in the picked folder (assertWritableResolved),
 * and so does the app's own data folder (assertExportTargetAllowed).
 */
export async function writeBinaryFile(filePath: string, base64: string): Promise<void> {
  assertNotMetaDirPath(filePath);
  if (isPickedFile(filePath, 'image-export')) {
    // Deliberately outside every location: no lexical fence. Resolve the path
    // instead, so the read-only mark holds wherever the write really lands.
    assertWritableResolved(filePath);
  } else {
    assertWithinAllowedRoot(filePath);
    assertWritable(filePath);
  }
  assertExportTargetAllowed(filePath);
  await atomicWriteBytes(filePath, Buffer.from(base64, 'base64'), { beforePublish: assertExportTargetAllowed });
}

/** UTF-8 counterpart of writeBinaryFile for user-named JSON exports (same fences). */
export async function writeTextFile(filePath: string, content: string): Promise<void> {
  if (path.extname(filePath).toLowerCase() !== '.json') throw new Error('Text exports must use the .json extension');
  assertNotMetaDirPath(filePath);
  if (isPickedFile(filePath, 'text-export')) assertWritableResolved(filePath);
  else {
    assertWithinAllowedRoot(filePath);
    assertWritable(filePath);
  }
  assertExportTargetAllowed(filePath);
  await atomicWriteText(filePath, content, { beforePublish: assertExportTargetAllowed });
}

/**
 * Deletes a file or directory tree.
 *
 * - `useTrash=true` (default): moves to the system trash via shell.trashItem —
 *   recoverable. A path that no longer exists is treated as already-deleted
 *   (success) so the renderer's optimistic UI never reports a failure for
 *   something already gone. If trashing fails we RE-THROW rather than silently
 *   escalating to a permanent delete: the user asked for recoverable removal,
 *   and destroying data behind their back is worse than surfacing the error.
 *   The same refusal (`Error(TRASH_UNAVAILABLE + ': …')`, BEFORE anything is
 *   touched) covers volumes that have no Recycle Bin at all — Windows network
 *   shares and removable drives, where `shell.trashItem` would not fail but
 *   delete permanently and resolve (see trash-support.ts). The renderer turns
 *   that rejection into an explicit "permanently delete?" confirm. MCP keeps
 *   the same refusal by default; only an explicit `permanent=true` tool call,
 *   followed by MCP approval and main's native confirmation, uses the rm path.
 * - `useTrash=false`: permanent `rm` (force:false → a missing path rejects).
 *
 * Either way the entry's sidecar is removed best-effort — sidecars are
 * app-internal metadata, not user data, so they need not be recoverable.
 */
/**
 * Every path check `deletePath` makes, without touching anything: metadata
 * folder, allowed roots, read-only locations, location roots. Exported so the
 * IPC layer can refuse a permanent delete BEFORE showing its native prompt
 * (the user should never be asked about a path that will be refused anyway).
 */
export function assertDeletable(targetPath: string): void {
  assertNotMetaDirPath(targetPath);
  assertWithinAllowedRoot(targetPath);
  assertWritable(targetPath);
  // Deleting a whole location would drop every file (and its metadata) that
  // makes that location useful; the renderer treats roots as containers, so
  // only an out-of-band renderer/MCP call could ever ask for it.
  assertNotLocationRoot(targetPath);
}

export async function deletePath(targetPath: string, useTrash = true): Promise<void> {
  assertDeletable(targetPath);
  await assertNoPendingOwnership(targetPath);
  // App-internal metadata (sidecar entry + thumbnail) is removed best-effort —
  // it need not be recoverable the way user data is. Failures are logged (a
  // stale sidecar would otherwise resurrect tags for a deleted path on the
  // next scan) instead of failing the delete the user already completed.
  const cleanupMeta = () =>
    Promise.all([
      removeSidecar(targetPath).catch((e) =>
        console.warn('[fs-write] failed to drop the sidecar after delete:', targetPath, e)
      ),
      removeThumbnail(targetPath).catch((e) =>
        console.warn('[fs-write] failed to drop the thumbnail after delete:', targetPath, e)
      ),
      invalidateRecursiveScan(targetPath).catch((e) =>
        console.warn('[fs-write] failed to invalidate the scan cache after delete:', targetPath, e)
      ),
    ]);

  if (useTrash) {
    if (!existsSync(targetPath)) {
      await cleanupMeta(); // already gone — nothing to trash
      return;
    }
    // Refuse before touching anything: on a volume without a Recycle Bin
    // shell.trashItem would delete permanently and still resolve.
    if (!(await isTrashAvailable(targetPath))) {
      throw new Error(
        `${TRASH_UNAVAILABLE}: the Recycle Bin is not available on this volume (network shares and removable drives have none); recoverable deletion is not possible there`
      );
    }
    await shell.trashItem(targetPath); // re-throws on failure — no silent hard-delete
    await cleanupMeta();
    return;
  }

  await fsp.rm(targetPath, { recursive: true, force: false });
  await cleanupMeta();
}

/**
 * Picks a non-colliding archive path for `dirPath`: `<dir>.zip`, then
 * `<dir> (1).zip`, `<dir> (2).zip`, … — so packaging never clobbers an existing
 * file (data-safety, consistent with the never-overwrite rule elsewhere).
 */
function freeZipPath(dirPath: string): string {
  const base = `${dirPath}.zip`;
  if (!existsSync(base)) return base;
  for (let i = 1; ; i += 1) {
    const candidate = `${dirPath} (${i}).zip`;
    if (!existsSync(candidate)) return candidate;
  }
}

/**
 * Absolute ancestor chain of `p`, root first (`['/', '/a', '/a/b']`).
 * Used to find the deepest directory containing every zip source.
 */
function ancestorChain(p: string): string[] {
  const chain: string[] = [];
  let current = path.resolve(p);
  for (;;) {
    chain.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return chain.reverse();
}

/**
 * Deepest directory that contains every source. Archives are built from this
 * directory so entries keep their relative layout for sources from different
 * folders — `zip -r` with `cwd: dirname(sources[0])` silently dropped or
 * duplicated the rest (an MCP client can select across locations).
 */
export function commonParentDir(sources: string[]): string {
  if (sources.length === 0) {
    throw new Error('commonParentDir requires at least one path');
  }
  let common = ancestorChain(path.dirname(path.resolve(sources[0])));
  for (const source of sources.slice(1)) {
    const chain = ancestorChain(path.dirname(path.resolve(source)));
    let i = 0;
    while (i < common.length && i < chain.length && common[i] === chain[i]) {
      i += 1;
    }
    common = common.slice(0, i);
  }
  if (common.length === 0) {
    return path.parse(path.resolve(sources[0])).root;
  }
  return common[common.length - 1];
}

/** Injectable process runner used by the bounded ZIP implementation and tests. */
export type OsZipRunner = (
  file: string,
  args: string[],
  options: ExecFileOptions
) => Promise<void>;

const OS_ZIP_PROCESS_OPTIONS = {
  timeout: 120_000,
  killSignal: 'SIGKILL',
  maxBuffer: 1024 * 1024,
} satisfies ExecFileOptions;

function normalizeOsZipProcessError(error: unknown): unknown {
  if (!error || typeof error !== 'object') return error;
  const processError = error as NodeJS.ErrnoException & {
    killed?: boolean;
    signal?: string;
  };
  if (processError.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return new Error('ZIP packaging output exceeded the 1 MiB limit.');
  }
  if (processError.killed && processError.signal) {
    return new Error('ZIP packaging timed out after 120 seconds.');
  }
  return error;
}

const execFileRunner: OsZipRunner = (file, args, options) =>
  new Promise<void>((resolve, reject) => {
    execFile(file, args, options, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });

/** Publish behaviour of {@link runOsZip}: what to do when the name is taken. */
export interface OsZipPublishOptions {
  /**
   * Asked for a fresh destination when the previous one was taken while the
   * OS tool was running (an auto-named archive simply moves on to ` (1)`).
   * Without it the collision is surfaced as "A file already exists at" — the
   * user chose that name, so it is neither suffixed nor clobbered.
   */
  nextZipPath?: () => string;
}

/**
 * Whether a failed exclusive copy means "something already owns that name"
 * rather than "the copy itself failed". `COPYFILE_EXCL` reports a taken file
 * as EEXIST; an existing DIRECTORY surfaces as EPERM on Windows and EISDIR on
 * POSIX, which is why those codes are only trusted when a folder is there.
 */
function archiveNameTaken(error: NodeJS.ErrnoException, archive: string): boolean {
  if (error.code === 'EEXIST') return true;
  if (!['EACCES', 'EPERM', 'EISDIR'].includes(error.code ?? '')) return false;
  try {
    return statSync(archive).isDirectory();
  } catch {
    return false;
  }
}

/** The copy only ever creates regular files; a folder there is never ours. */
function isRegularFile(target: string): boolean {
  try {
    return statSync(target).isFile();
  } catch {
    return false;
  }
}

/**
 * Moves the finished staging archive to `archive` WITHOUT replacing anything
 * that appeared there meanwhile. `rename` would silently overwrite it (POSIX
 * rename semantics, MOVEFILE_REPLACE_EXISTING on Windows) — and the caller's
 * existence check ran up to 120 s ago, before the OS tool even started. The
 * exclusive copy fails with EEXIST instead and works on every filesystem the
 * OS supports (a hard link, the other no-replace primitive, does not exist on
 * exFAT/FAT32 volumes — exactly where "zip to a USB stick" lands). It costs
 * one more write of the finished archive; the staging copy is removed once the
 * real one is complete, and a copy that fails midway takes its truncated
 * result with it so it cannot be mistaken for a finished archive.
 */
class ArchiveNameTakenError extends Error {}

async function publishArchive(staging: string, archive: string): Promise<void> {
  try {
    await fsp.copyFile(staging, archive, constants.COPYFILE_EXCL);
  } catch (error) {
    const copyError = error as NodeJS.ErrnoException;
    if (archiveNameTaken(copyError, archive)) {
      throw new ArchiveNameTakenError(`A file already exists at: ${archive}`, {
        cause: copyError,
      });
    }
    if (isRegularFile(archive)) {
      await fsp.rm(archive, { force: true }).catch((cleanupError: unknown) => {
        console.warn('[fs-write] could not remove the truncated archive:', cleanupError);
      });
    }
    throw copyError;
  }
  await fsp.rm(staging, { force: true }).catch((cleanupError: unknown) => {
    console.warn('[fs-write] could not remove the staging archive:', cleanupError);
  });
}

/**
 * Packaging follows links: Compress-Archive and `zip -r` both descend into a
 * directory junction / symlink and put the TARGET's content into the archive.
 * A link planted inside a location (a downloaded or synced folder can carry
 * one) could point at any folder on disk, and packaging would quietly copy
 * that content into a file the user then hands to someone. So before the OS
 * tool runs, every link at or below the sources is resolved and refused
 * unless its target is itself inside a configured location (and not in the
 * app's own data folder) and not an ancestor of the link — a link back into
 * its own tree would make the tool walk until the path overflows.
 *
 * Regular files and folders are only listed, never read; a link that dangles
 * is left to the tool (there is nothing to copy). Listing errors propagate:
 * the tool would hit the same folder and fail anyway, and a folder this
 * cannot look into is not one it should vouch for.
 */
export async function assertNoEscapingLinks(sources: readonly string[]): Promise<void> {
  for (const source of sources) {
    await checkTreeForLinks(path.resolve(source), []);
  }
}

async function checkTreeForLinks(target: string, ancestors: string[]): Promise<void> {
  const stats = await fsp.lstat(target).catch(() => null);
  if (stats === null) return; // missing: the tool reports it, nothing to copy
  if (stats.isSymbolicLink()) {
    await assertLinkStaysInLocations(target, ancestors);
    return;
  }
  if (!stats.isDirectory()) return;
  const entries = await fsp.readdir(target, { withFileTypes: true });
  ancestors.push(target);
  try {
    for (const entry of entries) {
      await checkTreeForLinks(path.join(target, entry.name), ancestors);
    }
  } finally {
    ancestors.pop();
  }
}

async function assertLinkStaysInLocations(
  linkPath: string,
  ancestors: readonly string[]
): Promise<void> {
  const target = await fsp.realpath(linkPath).catch(() => null);
  if (target === null) return; // dangling
  if (ancestors.some((folder) => isSameOrDescendantPath(target, folder))) {
    throw new Error(
      `Refused: ${linkPath} links back into its own folder tree (${target}); packaging it would copy that content into the archive`
    );
  }
  let inside = true;
  try {
    assertWithinAllowedRoot(target);
  } catch {
    inside = false;
  }
  if (!inside) {
    throw new Error(
      `Refused: ${linkPath} is a symbolic link or junction to ${target}, outside the configured locations; packaging it would copy that content into the archive`
    );
  }
}

/**
 * Runs the OS's built-in zip tool (no bundled dependency): PowerShell's
 * Compress-Archive on Windows, the `zip` CLI elsewhere. `sources` are absolute
 * paths to files/folders inside configured locations; on POSIX the archive is
 * built from their deepest common parent so entries keep relative names.
 *
 * The OS tool writes a unique staging archive beside the destination. Only a
 * complete success publishes it to the user-visible path — never over a file
 * that appeared there while the tool ran (see `publishArchive`); timeout,
 * output-limit and tool failures clean the staging file instead of leaving a
 * partial ZIP that would block retry. The staging name still ends in .zip for
 * PowerShell. Resolves with the path the archive ended up at.
 */
export async function runOsZip(
  sources: string[],
  zipPath: string,
  runner: OsZipRunner = execFileRunner,
  platform: NodeJS.Platform = process.platform,
  publish: OsZipPublishOptions = {}
): Promise<string> {
  const archive = path.resolve(zipPath);
  const staging = `${archive}.tmp-${process.pid}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2)}.zip`;
  const options = { ...OS_ZIP_PROCESS_OPTIONS };

  try {
    await assertNoEscapingLinks(sources);
    if (platform === 'win32') {
      // -LiteralPath: treat names verbatim (no wildcard globbing). Single quotes
      // are PowerShell string delimiters; escape by doubling. Multiple sources
      // are passed as a comma-separated list.
      const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;
      const literal = sources.map(psQuote).join(',');
      const command = `Compress-Archive -LiteralPath ${literal} -DestinationPath ${psQuote(
        staging
      )}`;
      await runner(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', command],
        options
      );
    } else {
      // `zip -r` from the shared parent so entries are stored by relative name
      // (extract back to the same folder layout, not loose/absolute paths).
      const cwd = commonParentDir(sources);
      // A relative name that starts with "-" would be parsed by `zip` as a
      // switch (a folder literally called `-r` or `--exclude`); `./` names
      // the same target and can never read as an option.
      const entries = sources.map((s) => {
        const rel = path.relative(cwd, s);
        return rel.startsWith('-') ? `./${rel}` : rel;
      });
      try {
        await runner(
          'zip',
          ['-r', '-q', staging, ...entries],
          { ...options, cwd }
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        // `zip` is not installed by default on several distributions
        // (Ubuntu Desktop included); `python3` is. The fallback writes the
        // same relative layout (dirs walked, empty dirs skipped) so the
        // user still gets an archive instead of "打包失败" (docs/16 C-2).
        console.warn(
          '[fs-write] the zip CLI is not installed; falling back to python3 zipfile'
        );
        try {
          await runner(
            'python3',
            [
              '-c',
              PYTHON_ZIP_SCRIPT,
              JSON.stringify(pythonZipPairs(sources, cwd)),
              staging,
            ],
            { ...options, cwd }
          );
        } catch (pythonError) {
          const normalized = normalizeOsZipProcessError(pythonError);
          if (normalized !== pythonError) {
            console.warn('[fs-write] the python3 ZIP process failed:', pythonError);
          }
          const detail =
            normalized instanceof Error ? normalized.message : String(normalized);
          throw new Error(
            `zip is not installed and the python3 fallback failed: ${detail}`,
            { cause: pythonError }
          );
        }
      }
    }

    if (!existsSync(staging)) throw new Error('Archive was not created');
    let target = archive;
    let targetName = zipPath;
    for (let attempt = 0; ; attempt += 1) {
      try {
        await publishArchive(staging, target);
        break;
      } catch (error) {
        if (
          !(error instanceof ArchiveNameTakenError) ||
          !publish.nextZipPath ||
          attempt >= 64
        ) {
          throw error;
        }
        targetName = publish.nextZipPath();
        target = path.resolve(targetName);
      }
    }
    return targetName;
  } catch (error) {
    await fsp.rm(staging, { force: true }).catch((cleanupError: unknown) => {
      console.warn('[fs-write] could not remove the staging archive:', cleanupError);
    });
    const normalized = normalizeOsZipProcessError(error);
    if (normalized !== error) console.warn('[fs-write] the OS ZIP process failed:', error);
    throw normalized;
  }
}

/**
 * Zips a single directory into a sibling archive (auto-named to avoid clobber).
 * The SOURCE must sit inside a configured location; the archive itself is
 * treated like a move/copy destination (exempt), so packaging a location root —
 * whose sibling lives one level up — still works. Resolves with the archive path.
 */
export async function zipDirectory(dirPath: string): Promise<string> {
  assertNotMetaDirPath(dirPath);
  assertWithinAllowedRoot(dirPath);
  // The archive lands NEXT TO the folder, so packaging a read-only location
  // root would create a file inside it (when the parent is the location) —
  // refuse that even though reading the folder itself is allowed.
  const archivePath = freeZipPath(dirPath);
  assertWritable(archivePath);
  return runOsZip([dirPath], archivePath, undefined, undefined, {
    nextZipPath: () => freeZipPath(dirPath),
  });
}

/**
 * Zips an explicit set of entries (the file-list multi-selection) into a
 * user-named `zipPath`. Sources are confined to configured locations; the
 * destination is rejected if it already exists (the user chose the name, so a
 * collision is surfaced rather than silently suffixed or clobbered). The
 * check below only saves a 120 s build when the name is already taken — the
 * exclusive publish in `runOsZip` is what actually guarantees it.
 */
export async function zipEntries(paths: string[], zipPath: string): Promise<string> {
  if (!paths.length) throw new Error('Nothing selected to package');
  for (const p of paths) assertNotMetaDirPath(p);
  assertNotMetaDirPath(zipPath);
  for (const p of paths) assertWithinAllowedRoot(p);
  // The archive name is renderer user input joined to the current directory
  // (`..\..\evil.zip` must not escape the configured locations). zipDirectory
  // stays exempt: its destination is derived in main from a source path.
  assertWithinAllowedRoot(zipPath);
  assertWritable(zipPath);
  if (existsSync(zipPath)) {
    throw new Error(`A file already exists at: ${zipPath}`);
  }
  return runOsZip(paths, zipPath);
}

/**
 * A tree is never moved or copied into its own subtree. `fs.cp` would walk its
 * own output until paths overflow, and the cross-device move fallback would
 * delete the very source it is still copying from. The renderer refuses such
 * targets before asking (`moveValidationError`); the check lives here too
 * because the MCP tools build the destination from agent-supplied paths.
 *
 * A destination that names the source itself (`a` -> `A` on Windows) is left
 * to the existing-destination check, whose message says what is wrong.
 */
function assertNotOwnSubtree(sourcePath: string, destPath: string): void {
  const sameEntry =
    foldPath(path.resolve(sourcePath)) === foldPath(path.resolve(destPath));
  if (!sameEntry && isSameOrDescendantPath(sourcePath, destPath)) {
    throw new Error(`A folder cannot be moved or copied into itself: ${destPath}`);
  }
}

/** The file already reached its destination. Report sidecar errors separately
 * from replaceable caches and wait for the metadata write even if a cache fails. */
async function finishTransfer(
  action: 'move' | 'rename' | 'copy',
  source: string,
  target: string,
  targetId: string | undefined,
  sourceId: string | undefined,
  sourceFileId?: string
): Promise<FileTransferResult> {
  const copy = action === 'copy';
  const progress = {};
  const [metadata, ...caches] = await Promise.allSettled([
    copy ? copySidecar(source, target, progress) : moveSidecar(source, target, progress),
    copy ? copyThumbnail(source, target) : moveThumbnail(source, target),
    invalidateRecursiveScan(target),
    ...(copy ? [] : [invalidateRecursiveScan(source)]),
  ]);
  if (metadata.status === 'rejected') {
    queueTransfer(target, targetId, { kind: copy ? 'copy' : 'move', source, sourceId, sourceFileId, progress });
    await flushMetadataRetries();
    console.warn('[fs-write] metadata sync failed after ' + action, metadata.reason);
  }
  for (const cache of caches) {
    if (cache.status === 'rejected') console.warn('[fs-write] cache update failed after ' + action, cache.reason);
  }
  return { metadataSynced: metadata.status === 'fulfilled' };
}

/**
 * Rename (same-directory rename OR move) - shared by the `fs:rename` IPC and
 * the MCP tools. Never overwrites an existing destination; moves the sidecar
 * + thumbnail along best-effort.
 */
export function renameEntry(oldPath: string, newPath: string): Promise<FileTransferResult> {
  return trackMetadataWork(() => renameEntryImpl(oldPath, newPath));
}

async function renameEntryImpl(oldPath: string, newPath: string): Promise<FileTransferResult> {
  assertNotMetaDirPath(oldPath);
  assertNotMetaDirPath(newPath);
  assertWithinAllowedRoot(oldPath);
  assertWithinAllowedRoot(newPath);
  assertNotOwnSubtree(oldPath, newPath);
  assertNotLocationRoot(oldPath);
  // Renaming ONTO a root path — one whose folder is missing right now (a
  // detached drive, a parent renamed outside the app) — would put an entry
  // at the workspace path itself. The existence check catches the common
  // case; this refuses the intent, as moveEntry and copyEntry already do.
  assertNotLocationRoot(newPath);
  // Renaming a file inside a read-only location rewrites that location's
  // contents just as much as deleting would — refuse both ends.
  assertWritable(oldPath);
  assertWritable(newPath);
  if (path.dirname(oldPath) !== path.dirname(newPath)) await assertNoPendingOwnership(oldPath);
  // Serialize check+rename per destination folder: two concurrent renames into
  // the same folder could both pass the exists check and the loser would be
  // silently replaced (the renderer batches, and MCP clients parallelize calls).
  const [sourceId, sourceFileId] = await Promise.all([
    captureIdentity(path.dirname(oldPath)), captureIdentity(oldPath),
  ]);
  const targetId = await withLock(path.dirname(newPath), async () => {
    // Avoid silently overwriting an existing destination.
    if (existsSync(newPath)) {
      throw new Error(`A file already exists at: ${newPath}`);
    }
    await fsp.rename(oldPath, newPath);
    return captureIdentity(newPath);
  });
  return finishTransfer('rename', oldPath, newPath, targetId, sourceId, sourceFileId);
}

/**
 * Move an entry to an arbitrary destination (EXDEV-safe copy+delete fallback).
 * Shared by the `fs:move` IPC and the MCP tools.
 */
// Destination locks alone cannot serialize two moves of the same source
// into different directories before the first copy has been journaled.
const movingSources = new Set<string>();

export function moveEntry(oldPath: string, newPath: string): Promise<FileTransferResult> {
  return trackMetadataWork(async () => {
    const key = foldPath(path.resolve(oldPath));
    for (const pending of movingSources) {
      if (isSameOrDescendantPath(pending, key) || isSameOrDescendantPath(key, pending)) {
        throw new Error('Move already in progress for this source');
      }
    }
    movingSources.add(key);
    try {
      return await moveEntryImpl(oldPath, newPath);
    } finally {
      movingSources.delete(key);
    }
  });
}

async function moveEntryImpl(oldPath: string, newPath: string): Promise<FileTransferResult> {
  assertNotMetaDirPath(oldPath);
  assertNotMetaDirPath(newPath);
  // Both ends must be inside a registered location. The renderer is untrusted
  // (it is the process that renders user content), so the destination gets the
  // same fence as the source — otherwise this is an arbitrary "write any file
  // anywhere" primitive aimed at startup folders / ~/.ssh.
  assertWithinAllowedRoot(oldPath);
  assertWithinAllowedRoot(newPath);
  assertNotLocationRoot(oldPath);
  // A move INTO a root would replace the root path itself (the existence check
  // catches it today, but the intent is the same whole-workspace action).
  assertNotLocationRoot(newPath);
  assertNotOwnSubtree(oldPath, newPath);
  // Moving is a write on both sides — see renameEntry.
  assertWritable(oldPath);
  assertWritable(newPath);
  if (path.dirname(oldPath) !== path.dirname(newPath)) await assertNoPendingOwnership(oldPath);
  assertNoPendingMove(oldPath);
  let cleanupId: string | undefined;
  // Check+move is serialized per destination folder — see renameEntry.
  const [sourceId, sourceFileId] = await Promise.all([
    captureIdentity(path.dirname(oldPath)), captureIdentity(oldPath),
  ]);
  const targetId = await withLock(path.dirname(newPath), async () => {
    if (existsSync(newPath)) {
      throw new Error(`A file already exists at: ${newPath}`);
    }
    try {
      await fsp.rename(oldPath, newPath);
    } catch (e) {
      // rename fails with EXDEV across filesystems (e.g. C: -> D:, different
      // mounts). Fall back to copy-then-delete so the source stays intact
      // until the copy is durable (merge-over-wipe, never wipe-then-merge).
      if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
      if (!sourceId || !sourceFileId) throw new Error('Cannot verify cross-volume source identity');
      const move = await startCrossVolumeMove(oldPath, newPath, sourceId, sourceFileId);
      cleanupId = move.id;
      return move.targetId;
    }
    return captureIdentity(newPath);
  });
  if (cleanupId) {
    const metadataSynced = await finishMoveCleanup(cleanupId, []);
    await refreshMovedCaches(oldPath, newPath);
    return { metadataSynced };
  }
  return finishTransfer('move', oldPath, newPath, targetId, sourceId, sourceFileId);
}

export async function refreshMovedCaches(source: string, target: string): Promise<void> {
  const caches = await Promise.allSettled([
    moveThumbnail(source, target), invalidateRecursiveScan(source), invalidateRecursiveScan(target),
  ]);
  for (const cache of caches) {
    if (cache.status === 'rejected') console.warn('[fs-write] cache update failed after move', cache.reason);
  }
}

/**
 * Copy an entry (recursive for directories), carrying sidecar + thumbnail
 * best-effort. Shared by the `fs:copy` IPC and the MCP tools.
 */
export function copyEntry(sourcePath: string, destPath: string): Promise<FileTransferResult> {
  return trackMetadataWork(() => copyEntryImpl(sourcePath, destPath));
}

async function copyEntryImpl(sourcePath: string, destPath: string): Promise<FileTransferResult> {
  assertNotMetaDirPath(sourcePath);
  assertNotMetaDirPath(destPath);
  // Both ends fenced — see moveEntry. A copy to an unregistered destination is
  // the same escape primitive (copy a payload into a startup folder).
  assertWithinAllowedRoot(sourcePath);
  assertWithinAllowedRoot(destPath);
  // Copying a location root would duplicate the whole workspace (and its
  // `.whale/` metadata) as a sibling; copying ONTO one would replace it.
  assertNotLocationRoot(sourcePath);
  assertNotLocationRoot(destPath);
  assertNotOwnSubtree(sourcePath, destPath);
  // Copying FROM a read-only location is fine (it is a read); writing the
  // copy INTO one is not.
  assertWritable(destPath);
  // Serialized check+copy per destination folder. `force: false` is what makes
  // `errorOnExist` effective (Node defaults `force` to true and would silently
  // replace a file that appeared after the pre-check).
  const sourceId = await captureIdentity(sourcePath);
  const targetId = await withLock(path.dirname(destPath), async () => {
    if (existsSync(destPath)) {
      throw new Error(`A file already exists at: ${destPath}`);
    }
    await fsp.cp(sourcePath, destPath, {
      recursive: true,
      force: false,
      errorOnExist: true,
      // Keep relative symlinks relative — see moveEntry.
      verbatimSymlinks: true,
    });
    return captureIdentity(destPath);
  });
  return finishTransfer('copy', sourcePath, destPath, targetId, sourceId);
}

/**
 * Copy external files/folders (dragged in from outside the app) into `destDir`.
 * The destination must be inside a registered location (write safety); the
 * sources are arbitrary user-chosen paths (read only). Never overwrites — on a
 * name clash the copy gets a " (n)" suffix (data-safety: see CLAUDE.md). Best-
 * effort per file so one failure doesn't abort the batch.
 *
 * Source provenance: the renderer cannot reach this handler with a path of
 * its own. The preload turns each dropped File into a path with webUtils;
 * Windows clipboard paths are read in main and require a native confirmation
 * before they reach this importer (docs/13 §10).
 */
export function importExternal(...args: Parameters<typeof importExternalImpl>): Promise<ImportExternalResult> {
  return trackMetadataWork(() => importExternalImpl(...args));
}

async function importExternalImpl(
  sources: string[],
  destDir: string,
  invalidate: (changedPath: string) => Promise<void> = invalidateRecursiveScan,
  formatError: (source: string, error: unknown) => string = (_source, error) =>
    error instanceof Error ? error.message : String(error)
): Promise<ImportExternalResult> {
  assertNotMetaDirPath(destDir);
  assertWithinAllowedRoot(destDir);
  assertWritable(destDir); // dropping files in = writing the location
  if (
    !Array.isArray(sources) ||
    sources.some((source) => typeof source !== 'string' || source.length === 0)
  ) {
    // The preload only ever sends resolved, non-empty paths.
    throw new Error('Refused: import sources must be non-empty paths');
  }
  // Seed the taken-name set from the directory so dropped names never clash
  // with existing files or with each other within this batch.
  // A drop/paste destination is an existing folder chosen by the user. Do not
  // let a crafted source such as `C:\..` turn a missing destination into an
  // implicit directory creation or a copy into its parent.
  const taken = new Set<string>(await fsp.readdir(destDir));
  // P3-5 (perf audit): copy in parallel (cap 4) instead of serially — a
  // multi-hundred-file drag-drop used to copy one at a time. Name dedup stays
  // race-free: `nextAvailableName` + `taken.add` run synchronously before the
  // first `await`, so each source reserves its name atomically (JS is
  // single-threaded; nothing interleaves between them).
  const outcomes = await mapWithConcurrency(sources, 4, async (source) => {
    try {
      // External drops and clipboard imports must not manufacture a fresh
      // .whale metadata directory that WhaleTag would subsequently trust.
      assertNotMetaDirPath(source);
      const resolvedSource = path.resolve(source);
      assertNotMetaDirPath(resolvedSource);
      const sourceName = path.basename(resolvedSource);
      if (
        resolvedSource === path.parse(resolvedSource).root ||
        !sourceName ||
        sourceName === '.' ||
        sourceName === '..'
      ) {
        throw new Error('Refused: external import source must name a file or folder');
      }
      // Deduped with the filesystem's own case rule: on Windows a dropped
      // `Photo.JPG` next to `photo.jpg` becomes `photo (1).jpg` instead of
      // failing the copy with "already exists".
      const name = nextAvailableName(sourceName, taken, CASE_INSENSITIVE_FS);
      taken.add(name);
      const destPath = path.resolve(destDir, name);
      if (path.dirname(destPath) !== path.resolve(destDir)) {
        throw new Error('Refused: external import destination escapes its folder');
      }
      assertNotMetaDirPath(destPath);
      // Pasting `C:\Data\A` into `A` itself — the main thing the Windows
      // clipboard paste adds — would otherwise make `fs.cp` walk its own
      // output until the path limit or the disk gives out. The in-app move and
      // copy paths already refuse this; the import is the one that did not.
      assertNotOwnSubtree(resolvedSource, destPath);
      const sourceId = await captureIdentity(resolvedSource);
      await fsp.cp(resolvedSource, destPath, {
        recursive: true,
        // `force: false` is what makes `errorOnExist` effective: Node defaults
        // `force` to true and would silently replace a file that appeared
        // between the readdir snapshot above and this copy (merge-over-wipe).
        force: false,
        errorOnExist: true,
        // Keep relative symlinks relative — see moveEntry.
        verbatimSymlinks: true,
        // A normal-looking folder can itself contain metadata from another
        // Whale location (or an untrusted archive). Import user content only;
        // never materialize a nested `.whale` that the app would later trust.
        filter: (candidate) => {
          const relative = path.relative(resolvedSource, candidate);
          return relative === '' || !hasMetaDirSegment(relative);
        },
      });
      const targetId = await captureIdentity(destPath);
      try {
        await copyThumbnail(resolvedSource, destPath);
      } catch (error) {
        console.warn('[fs-write] importExternal thumbnail sync failed:', source, error);
      }
      return { source: resolvedSource, destPath, sourceId, targetId };
    } catch (e) {
      return { error: formatError(source, e) };
    }
  });
  const imported: ImportedFile[] = [];
  const errors: string[] = [];
  for (const o of outcomes) {
    // The outcome union carries `destPath?` / `error?`, so an `in` check does
    // not narrow under strictNullChecks (both keys exist on both arms).
    if (typeof o.destPath === 'string') imported.push(o);
    else errors.push(o.error ?? 'copy failed');
  }
  const importedPaths = imported.map(({ destPath }) => destPath);
  const metadataFailures: string[] = [];
  await importSidecars(imported, ({ destPath, targetId, sourceId, source }, error, meta) => {
    queueTransfer(destPath, targetId, { kind: 'import', source, sourceId, progress: { meta } });
    console.warn('[fs-write] copied without metadata:', destPath, error);
    metadataFailures.push(destPath);
  });
  if (metadataFailures.length) await flushMetadataRetries();
  // Every imported path has the same parent. Keep invalidateRecursiveScan's
  // changed-path contract: passing a file clears destDir itself plus ancestors;
  // passing destDir would start at its parent and miss destDir's own cache.
  if (importedPaths.length > 0) {
    try {
      await invalidate(importedPaths[0]);
    } catch (error) {
      // Cache maintenance is non-critical, but a failure must remain visible.
      console.warn('[fs-write] importExternal recursive cache invalidation failed:', destDir, error);
    }
  }
  return {
    copied: importedPaths.length, errors, importedPaths,
    ...(metadataFailures.length ? { metadataFailures } : {}),
  };
}
