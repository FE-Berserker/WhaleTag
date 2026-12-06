import path from 'path';
import { existsSync, promises as fsp } from 'fs';
import { META_DIR } from '../shared/whale-meta';
import { atomicWriteBytes } from './atomic-write';
import { foldPath, isSameOrDescendantPath } from './path-fold';
import { metaDirRedirect, metaPathIsReal } from './meta-dir';
import type { RevisionInfo } from '../shared/extension-types';

const REVISIONS_DIR = 'revisions';

function revisionsDirFor(filePath: string): string {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  return path.join(dir, META_DIR, REVISIONS_DIR, base);
}

class InvalidRevisionPathError extends Error {
  constructor() {
    super('Invalid revision path');
    this.name = 'InvalidRevisionPathError';
  }
}

/**
 * Walks `.whale` → `revisions` → `<file name>` with `lstat`, which looks at
 * each entry and never follows it, and throws when a step is a link: anything
 * able to write under `.whale/` could redirect the revision folder — or a
 * single revision — and have restore read through it. Returns the resolved
 * revision folder. Rejects with `ENOENT` when the folder is gone.
 */
async function assertRevisionFolderIsReal(filePath: string): Promise<string> {
  const fileDir = path.dirname(path.resolve(filePath));
  const resolvedDir = path.resolve(revisionsDirFor(filePath));
  let current = fileDir;
  for (const segment of path.relative(fileDir, resolvedDir).split(path.sep)) {
    current = path.join(current, segment);
    if ((await fsp.lstat(current)).isSymbolicLink()) throw new InvalidRevisionPathError();
  }
  return resolvedDir;
}

/**
 * Binds a renderer-supplied revision path to the revision folder of the file
 * it claims to belong to, and returns the path to act on.
 *
 * The lexical prefix check that used to stand alone was not enough (see
 * {@link assertRevisionFolderIsReal}): the revision itself must also be a
 * regular file directly inside the folder — a link in its place is refused
 * before whatever it points at is touched.
 *
 * Rejects with an `ENOENT` code when the revision (or its folder) is gone.
 */
async function resolveRevisionPath(
  filePath: string,
  revisionPath: string
): Promise<string> {
  if (typeof revisionPath !== 'string' || revisionPath.length === 0) {
    throw new InvalidRevisionPathError();
  }
  // Lexical gate first — a path that is not even spelled like a revision of
  // this file is refused before anything on disk is touched.
  const resolvedRev = path.resolve(revisionPath);
  const spelledDir = path.resolve(revisionsDirFor(filePath));
  if (
    !isSameOrDescendantPath(spelledDir, resolvedRev) ||
    foldPath(path.dirname(resolvedRev)) !== foldPath(spelledDir)
  ) {
    throw new InvalidRevisionPathError();
  }
  const resolvedDir = await assertRevisionFolderIsReal(filePath);
  const stat = await fsp.lstat(resolvedRev);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new InvalidRevisionPathError();
  return path.join(resolvedDir, path.basename(resolvedRev));
}

/**
 * Encodes an ISO timestamp so it is safe as a filename on Windows/Unix.
 * Colons are not allowed on Windows, so we replace them with dashes.
 */
function encodeTimestamp(ts: string): string {
  return ts.replace(/:/g, '-');
}

/** Last millisecond handed out — keeps two backups from sharing a filename. */
let lastRevisionMs = 0;

/**
 * Returns a timestamp whose revision filename is still free. Two saves in the
 * same millisecond used to write to the same path (the second silently
 * clobbered the first); bumping the clock by 1 ms keeps the ISO format — and
 * therefore the list order — intact.
 */
function nextTimestamp(revDir: string, ext: string): string {
  let ms = Math.max(Date.now(), lastRevisionMs + 1);
  for (let i = 0; i < 1000; i += 1) {
    const encoded = encodeTimestamp(new Date(ms).toISOString());
    if (!existsSync(path.join(revDir, `${encoded}${ext}`))) {
      lastRevisionMs = ms;
      return encoded;
    }
    ms += 1;
  }
  throw new Error('Could not allocate a unique revision timestamp');
}

/** Reverse of encodeTimestamp. */
function decodeTimestamp(encoded: string): string {
  // ISO strings contain colons at fixed positions; dashes elsewhere are date separators.
  // 2026-06-29T10-30-00.000Z -> 2026-06-29T10:30:00.000Z
  return encoded.replace(/T(\d{2})-(\d{2})-(\d{2}\.\d{3}Z)$/, 'T$1:$2:$3');
}

/**
 * Backs up the current content of `filePath` to its revisions folder.
 * If the file does not exist, this is a no-op (nothing to backup).
 */
export async function backupRevision(filePath: string): Promise<void> {
  if (!existsSync(filePath)) return;

  // Byte-exact backup. Reading as utf8 silently replaced every invalid
  // sequence (GBK text, any binary payload) with U+FFFD, and restoring wrote
  // that damage back over the original — a one-click corruption.
  const content = await fsp.readFile(filePath);
  const ext = path.extname(filePath);
  const revDir = revisionsDirFor(filePath);

  // The same refusal as restore and delete (assertRevisionFolderIsReal): a
  // `.whale` or `revisions` that is a link must not receive the backup — nor
  // have an existing file there overwritten under a fresh revision name. The
  // non-throwing walk fits here because the folders may not exist yet.
  const redirect = metaDirRedirect(path.dirname(path.resolve(filePath)), revDir);
  if (redirect) throw redirect;
  await fsp.mkdir(revDir, { recursive: true });
  const timestamp = nextTimestamp(revDir, ext);
  const revPath = path.join(revDir, `${timestamp}${ext}`);

  await atomicWriteBytes(revPath, content);
}

/** Lists all revisions for a file, newest first. An unusable folder lists nothing. */
export async function listRevisions(filePath: string): Promise<RevisionInfo[]> {
  // Fail closed like the old `existsSync` did for every unreadable folder: a
  // missing one, one that cannot be inspected, or one redirected by a link
  // (restore and delete refuse it, so it must not be offered either).
  const revDir = await assertRevisionFolderIsReal(filePath).catch(() => null);
  if (!revDir) return [];

  const entries = await fsp.readdir(revDir).catch(() => []);
  const revisions: RevisionInfo[] = [];
  // Revisions are `<encoded timestamp><ext>`; slice the source file's own
  // extension rather than the last dot — a file without an extension used to
  // lose the `.000Z` of its timestamp to the final-dot heuristic.
  const ext = path.extname(filePath);

  for (const entry of entries) {
    const fullPath = path.join(revDir, entry);
    // lstat: a link planted in the folder is not a revision (resolveRevisionPath
    // refuses it on restore/delete, so it must not be offered either).
    const stat = await fsp.lstat(fullPath).catch(() => null);
    if (!stat || !stat.isFile()) continue;

    const encoded =
      ext && entry.endsWith(ext) ? entry.slice(0, -ext.length) : entry;
    revisions.push({
      timestamp: decodeTimestamp(encoded),
      path: fullPath,
      size: stat.size,
    });
  }

  return revisions.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

/**
 * Restores a revision back to the original file path.
 * Verifies that the revision actually belongs to this file — as a regular
 * file inside its revision folder, links refused (resolveRevisionPath).
 */
export async function restoreRevision(
  filePath: string,
  revisionPath: string
): Promise<void> {
  // Bind first: an invalid revision must not even trigger the safety backup.
  const revision = await resolveRevisionPath(filePath, revisionPath);

  // Restoring overwrites the current bytes with no undo — a single mis-click on
  // an old entry used to destroy the newest edit permanently (the history only
  // ever held older versions). Back the current content up FIRST so the restore
  // itself is recoverable from the same list; if that backup cannot be written,
  // refuse rather than overwrite an unprotected file.
  try {
    await backupRevision(filePath);
  } catch (error) {
    throw new Error(
      `Refused to restore: could not back up the current content first (${
        error instanceof Error ? error.message : String(error)
      })`,
      { cause: error }
    );
  }

  // Restore raw bytes (see backupRevision): a utf8 round-trip would corrupt
  // non-UTF-8 content that the backup now preserves exactly. Carry the current
  // permission bits over: the rename would otherwise replace the file with the
  // temp's default mode (0o666 & ~umask), silently widening `0600` files.
  const mode = await fsp.stat(filePath).then(
    (stat) => stat.mode & 0o777,
    () => undefined
  );
  const content = await fsp.readFile(revision);
  await atomicWriteBytes(filePath, content, mode === undefined ? undefined : { mode });
}

/**
 * Deletes a single revision file. Binds the revision to `filePath` (same
 * check as {@link restoreRevision}) so a compromised renderer can't
 * turn this into an arbitrary-path delete — `force: true` bypasses the
 * recycle bin entirely. A revision that is already gone counts as deleted.
 */
export async function deleteRevision(
  filePath: string,
  revisionPath: string
): Promise<void> {
  let revision: string;
  try {
    revision = await resolveRevisionPath(filePath, revisionPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  await fsp.rm(revision, { force: true });
}

/**
 * Cleans up revisions older than `maxAgeDays` under a location root.
 * Removes files and prunes empty directories.
 */
export async function cleanupRevisionsForLocation(
  locationRoot: string,
  maxAgeDays: number
): Promise<void> {
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  const revRoot = path.join(locationRoot, META_DIR, REVISIONS_DIR);
  if (!existsSync(revRoot)) return;
  // `cleanupDir` removes files: behind a linked `.whale` (or `revisions`) those
  // would be somebody else's. The read/restore/delete side refuses the same
  // layout (assertRevisionFolderIsReal).
  if (!metaPathIsReal(locationRoot, revRoot)) return;
  try {
    await cleanupDir(revRoot, cutoff);
  } catch (error) {
    // Best-effort maintenance. The IPC cleans every location with Promise.all;
    // one unreadable root (permissions, unplugged drive) must not reject the
    // whole pass and hide that every other root was cleaned.
    console.warn(
      '[revisions] failed to clean up revisions under:',
      revRoot,
      error
    );
  }
}

async function cleanupDir(dir: string, cutoff: number): Promise<void> {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await cleanupDir(fullPath, cutoff).catch((e) => {
        // One unreadable subtree must not abort cleanup of its siblings.
        console.warn('[revisions] failed to scan a revision folder:', fullPath, e);
      });
      const remaining = await fsp.readdir(fullPath).catch((e) => {
        // Keep the directory (and log it): an unreadable revision folder must
        // not be treated as empty and removed with its contents unknown.
        console.warn('[revisions] failed to inspect a revision folder:', fullPath, e);
        return [entry.name];
      });
      if (remaining.length === 0) {
        await fsp.rmdir(fullPath).catch((e) => {
          console.warn('[revisions] failed to prune an empty revision folder:', fullPath, e);
        });
      }
    } else if (entry.isFile()) {
      const stat = await fsp.stat(fullPath).catch(() => null);
      if (stat && stat.mtime.getTime() < cutoff) {
        await fsp.rm(fullPath, { force: true }).catch((e) => {
          console.warn('[revisions] failed to delete an expired revision:', fullPath, e);
        });
      }
    }
  }
}
