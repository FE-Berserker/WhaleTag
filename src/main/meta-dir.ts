/**
 * The `.whale/` metadata folder guard.
 *
 * Every byte the app writes into a location is derived from a user-owned path:
 * `<dir>/.whale/wsd.json` (tags), `<dir>/.whale/thumbs/<file>.jpg`,
 * `<root>/.whale/index.db`, revisions, the recursive-listing cache… The
 * `.whale` segment belongs to the app, but the folder above it is the user's —
 * and anything able to write inside the location can replace `.whale` (or a
 * folder under it) with a symbolic link or a junction. Every later write would
 * then follow the link: out of every configured location, into a *read-only*
 * location (the read-only mark is checked against the user file's path, never
 * the derived metadata path), or onto another disk. `assertWithinAllowedRoot`
 * cannot see it — it is handed the user file, not the metadata file.
 *
 * So the writers assert the derived path itself, right where it is derived:
 * from the owning folder down to the metadata file, every segment that exists
 * must be real (`lstat`: links are looked at, never followed). A link is
 * refused before anything is written; a segment that cannot be inspected fails
 * closed as well. A segment that does not exist ends the walk — nothing below
 * it can be redirected yet, and the `mkdir` that follows creates real folders.
 *
 * The walk starts at the OWNING FOLDER on purpose. The location root itself, or
 * a folder between it and the owner, may legitimately be a link (a relocated
 * Documents folder, a location added through a symlink) — the allowed-root
 * check on the user path resolves those.
 *
 * Pure `fs`/`path`: the index worker, the main process and the MCP tools all
 * import it. `revisions.ts` keeps an async variant of the same walk because its
 * read paths need the "folder is gone" distinction.
 */

import { lstatSync } from 'fs';
import { lstat } from 'fs/promises';
import path from 'path';
import { META_DIR } from '../shared/whale-meta';
import { CASE_INSENSITIVE_FS } from './path-fold';

/**
 * True when `.whale` is a segment of `target`: the path names the metadata
 * folder, something inside it, or something below such a folder. Filesystem-
 * free (`path.resolve` only normalises the string). Case follows the platform
 * policy — `.WHALE` on Windows/macOS is the same folder, so it counts; the
 * second parameter is the test seam.
 *
 * The file list never shows `.whale` (`isListedEntryName`), so no user flow
 * can aim a file operation at it — but both transports (IPC, MCP) take
 * renderer- or agent-supplied paths, and the mutating services refuse them on
 * this predicate (services/fs-write.ts `assertNotMetaDirPath`): a file moved
 * or created inside `<root>\.whale\` disappears from every view while it
 * still occupies the disk, and deleting, renaming or moving the folder itself
 * discards the location's tags and the only copy of its revision backups.
 */
export function hasMetaDirSegment(
  target: string,
  caseInsensitive: boolean = CASE_INSENSITIVE_FS
): boolean {
  let resolved: string;
  try {
    resolved = path.resolve(target);
  } catch {
    // Not a string: nothing may be touched for it, so report the risky kind.
    return true;
  }
  return resolved.split(path.sep).some((segment) => {
    // Win32 strips trailing dots/spaces in ordinary path spellings. Without
    // this fold `.whale.` and `.whale ` would bypass the guard and address the
    // real metadata directory on Windows.
    const winSegment =
      process.platform === 'win32' ? segment.replace(/[. ]+$/u, '') : segment;
    return caseInsensitive
      ? winSegment.toLowerCase() === META_DIR
      : winSegment === META_DIR;
  });
}

/** Thrown by {@link assertRealMetaPath}; `.link` is the offending entry. */
export class MetaDirRedirectedError extends Error {
  readonly link: string;

  constructor(link: string, owner: string) {
    super(
      `${link} is a symbolic link or junction: WhaleTag would write its metadata outside ${owner}. Replace the link with a real folder.`
    );
    this.name = 'MetaDirRedirectedError';
    this.link = link;
  }
}

type MetaWalk =
  | { kind: 'real' }
  | { kind: 'link'; link: string }
  | { kind: 'escapes' };

/**
 * Walks the segments from `owner` down to `target` (target included) with
 * `lstat`. Reports the first link, or that `target` is outside `owner` —
 * callers derive one from the other, so that is a programming error. Lets an
 * unreadable segment throw its own error (fail closed).
 */
function walkMetaPath(owner: string, target: string): MetaWalk {
  const segments = metaPathSegments(owner, target);
  if (segments === null) {
    return { kind: 'escapes' };
  }
  for (const current of segments) {
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'real' };
      throw error;
    }
    // A junction reports as a link too (libuv marks mount points as symlinks);
    // OneDrive-style placeholders do not, so a cloud-synced folder passes.
    if (stat.isSymbolicLink()) return { kind: 'link', link: current };
  }
  return { kind: 'real' };
}

/**
 * `owner` plus every folder from it down to `target` (target included), in
 * order; null when `target` is `owner` itself or lies outside it.
 */
function metaPathSegments(owner: string, target: string): string[] | null {
  const base = path.resolve(owner);
  const rel = path.relative(base, path.resolve(base, target));
  if (
    rel.length === 0 ||
    rel === '..' ||
    rel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(rel)
  ) {
    return null;
  }
  return rel.split(path.sep).map((_, i, all) => path.join(base, ...all.slice(0, i + 1)));
}

/** Paths derived from a picked directory must stay below it without following
 * a link, including a dangling link. The owner itself is trusted by the caller. */
export function assertUnlinkedDescendant(owner: string, target: string): void {
  const walk = walkMetaPath(owner, target);
  if (walk.kind === 'escapes') throw new Error('Refused: path escapes the selected folder: ' + target);
  if (walk.kind === 'link') throw new Error('Refused: symbolic link or junction: ' + walk.link);
}

/**
 * Refuses a metadata write whose path passes through a symbolic link or
 * junction below `owner` (see the module comment). Call it on the DERIVED path,
 * before the first `mkdir` / write / delete of that path.
 */
export function assertRealMetaPath(owner: string, target: string): void {
  const walk = walkMetaPath(owner, target);
  if (walk.kind === 'escapes') {
    throw new Error(`Refused: metadata path escapes its owner (${target})`);
  }
  if (walk.kind === 'link') {
    throw new MetaDirRedirectedError(walk.link, path.resolve(owner));
  }
}

/**
 * The refusal {@link assertRealMetaPath} would raise for this path, or null
 * when there is none to raise. Never throws — for status reports
 * (`indexStatus`) that describe the problem instead of failing.
 */
export function metaDirRedirect(owner: string, target: string): MetaDirRedirectedError | null {
  try {
    const walk = walkMetaPath(owner, target);
    return walk.kind === 'link'
      ? new MetaDirRedirectedError(walk.link, path.resolve(owner))
      : null;
  } catch {
    return null;
  }
}

/**
 * Non-throwing twin of {@link assertRealMetaPath} for best-effort work
 * (thumbnail cleanup, cache invalidation) and for reads of DERIVED data: an
 * index or a cache reached through a link is somebody else's file, so it is
 * treated as absent instead of trusted. False for anything the throwing twin
 * would refuse. User metadata (sidecars, tag descriptions) keeps being read as
 * before — only its writes are refused.
 */
export function metaPathIsReal(owner: string, target: string): boolean {
  try {
    return walkMetaPath(owner, target).kind === 'real';
  } catch {
    return false;
  }
}

/**
 * `metaPathIsReal` without the blocking call: the walk awaits each `lstat` on
 * the thread pool instead of stalling the main thread. For locations on a
 * network share, where one offline server would otherwise freeze the app.
 */
export async function metaPathIsRealAsync(owner: string, target: string): Promise<boolean> {
  const segments = metaPathSegments(owner, target);
  if (segments === null) return false;
  for (const current of segments) {
    let stat: Awaited<ReturnType<typeof lstat>>;
    try {
      stat = await lstat(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      return false;
    }
    if (stat.isSymbolicLink()) return false;
  }
  return true;
}
