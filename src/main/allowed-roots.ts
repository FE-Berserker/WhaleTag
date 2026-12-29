import path from 'path';
import { lstatSync, promises as fsp, realpathSync, statSync } from 'fs';
import { foldPath, isSameOrDescendantPath } from './path-fold';

/**
 * Roots the renderer has registered as configured locations. Destructive /
 * in-place writes (delete, create, mkdir, rename) are confined to these —
 * defense-in-depth so a compromised renderer can't touch files outside any
 * location. Move/copy check both ends — source and destination must each
 * lie inside a location (there is no drag-out exemption here).
 *
 * Since 2026-07-18 the same assert also gates the sensitive read/exec
 * channels (`fs:readFile`, `fs:readTextFile`, `fs:openNative`) — reading or
 * OS-launching a path outside every configured location is refused as well
 * (docs/13 §2 / §10).
 *
 * Security default: when no roots are registered, all destructive writes are
 * refused. The previous "first run allows everything" behavior made it possible
 * for a compromised renderer to call `fs:setAllowedRoots([])` and disable the
 * guard entirely.
 */
const allowedRoots = new Set<string>();
// Keep each registered spelling tied to its own target, including aliases.
const configuredTargets = new Map<string, string>();

/**
 * Realpath of one directory, keyed on the directory's own identity.
 *
 * `resolveGuardPath` used to run `realpathSync` on every path it was asked
 * about, and the thumbnail / search-index channels ask once per visible cell:
 * a folder of ten thousand files meant ten thousand full resolves, each one
 * walking the whole path and opening a handle per level on the main thread.
 * Almost all of those cells share ONE directory, so the walk is done once per
 * directory and remembered under its `(dev, ino)` identity — the numbers the
 * OS assigns to the physical folder, not to any spelling of its path.
 *
 * The identity check is what keeps this as strict as the uncached call: a
 * `stat` follows links, so the moment the directory — or ANY of its ancestors
 * — is replaced by a link to somewhere else, the stat reports the new
 * target's `(dev, ino)`, the entry misses, and the directory is resolved
 * afresh. A link that happens to lead to the very same physical folder
 * (same inode) resolves to the same real path anyway, so a hit there is
 * harmless. Nothing here is time-based: there is no TTL during which a
 * swapped link would go unnoticed.
 *
 * `ino` is 0 on a few filesystems (FAT, some network shares); such a
 * directory is never cached, because `dev` alone does not identify it.
 */
interface DirRealEntry {
  real: string;
  dev: number;
  ino: number;
}

const dirRealCache = new Map<string, DirRealEntry>();
/** Hot paths need one entry per open folder; the bound only caps a long session. */
const DIR_REAL_CACHE_MAX = 1024;

function realpathOfDir(dir: string): string {
  // Throws whatever `realpathSync(dir)` would throw for a vanished /
  // unreadable directory — the caller's ENOENT handling stays the same.
  const st = statSync(dir);
  const key = path.resolve(dir);
  const hit = dirRealCache.get(key);
  if (hit && hit.dev === st.dev && hit.ino === st.ino) {
    // Refresh LRU position.
    dirRealCache.delete(key);
    dirRealCache.set(key, hit);
    return hit.real;
  }
  const real = realpathSync(dir);
  if (st.ino !== 0) {
    if (dirRealCache.size >= DIR_REAL_CACHE_MAX) {
      // Map iterates in insertion order: the first entry is the oldest.
      const oldest = dirRealCache.keys().next().value;
      if (oldest !== undefined) dirRealCache.delete(oldest);
    }
    dirRealCache.set(key, { real, dev: st.dev, ino: st.ino });
  }
  return real;
}

/**
 * Resolve `target` through symlinks for the security check.
 *
 * The path itself may not exist yet (e.g. a new file inside the location), so
 * we `realpathSync` what exists and append the unresolved tail. This prevents
 * symlink escapes: if a directory inside a location is a symlink pointing
 * outside, any write targeting a path below it resolves to the outside path
 * and is rejected.
 *
 * A directory, a link, or anything whose `lstat` fails is resolved exactly as
 * before (full `realpathSync`, or the ENOENT walk up to the first existing
 * ancestor). Only a plain file takes the shortcut — its parent's realpath
 * plus its own name — because a non-link file's realpath IS its parent's
 * realpath plus its name. The parent is resolved through `realpathOfDir`,
 * which verifies the folder's identity on every call.
 */
function resolveGuardPath(target: string): string {
  try {
    const st = lstatSync(target);
    // A link (or anything exotic) is resolved in full: the whole point of
    // the guard is where a link leads.
    if (st.isSymbolicLink()) return realpathSync(target);
    // A plain directory is resolved — and cached — as itself.
    if (st.isDirectory()) return realpathOfDir(target);
    // A plain file: its parent's realpath plus its own name.
    return path.join(realpathOfDir(path.dirname(target)), path.basename(target));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      const parent = path.dirname(target);
      // Reached the filesystem root without finding an existing ancestor.
      if (parent === target) throw e;
      return path.join(resolveGuardPath(parent), path.basename(target));
    }
    throw e;
  }
}

/**
 * Pure string check: is `target` lexically under (or equal to) one of the
 * configured roots — in the raw renderer-pushed form OR in the symlink-resolved
 * form (`allowedRoots`)? Never touches the filesystem.
 *
 * SECURITY: `resolveGuardPath` runs `realpathSync` on whatever path it is
 * handed, i.e. the main process TOUCHED the target before anything was
 * compared against the roots. A compromised renderer — or any MCP client, in
 * read-only mode, without a single approval — could hand it
 * `\\attacker.example\s\x`: on Windows the SMB session is opened and
 * authenticated with the logged-on user's credentials (NetNTLMv2 hash
 * disclosure), the `\\host@port\s\` form can route through the WebDAV
 * redirector (when that service runs) to an arbitrary host:port, and the
 * distinct error text / latency is an intranet oracle. This gate refuses such
 * a path before any syscall; for paths that ARE under a root the realpath
 * comparison afterwards still catches symlink escapes.
 *
 * `path.resolve` only normalises the string (absolute, `..` collapsed,
 * separators unified) — no filesystem access. Case follows the platform policy
 * (`isSameOrDescendantPath`), so `c:\data\x` under root `C:\Data` passes on
 * Windows/macOS and is refused on Linux exactly like the realpath stage.
 */
function isLexicallyInsideRoots(
  target: string,
  extraRoots?: ReadonlySet<string>
): boolean {
  let resolved: string;
  try {
    resolved = path.resolve(target);
  } catch {
    // Non-string / malformed payload: nothing may be touched for it.
    return false;
  }
  for (const root of configuredTargets.keys()) {
    if (isSameOrDescendantPath(root, resolved)) return true;
  }
  for (const root of allowedRoots) {
    if (isSameOrDescendantPath(root, resolved)) return true;
  }
  for (const root of extraRoots ?? []) {
    if (isSameOrDescendantPath(root, resolved)) return true;
  }
  return false;
}

/**
 * Filesystem-free half of {@link assertWithinAllowedRoot}: throws the same
 * "Refused" errors when `target` is not even lexically under a configured
 * root, WITHOUT resolving symlinks. Call it first on paths that would
 * otherwise be stat'ed / opened before the full guard runs (the
 * `whale-file://` protocol handler, shell reveal) so an attacker-chosen path
 * is rejected before anything on disk — or on the network — is touched.
 */
export function assertLexicallyWithinAllowedRoot(target: string): void {
  if (allowedRoots.size === 0) {
    throw new Error(`Refused: no configured locations, cannot write ${target}`);
  }
  if (!isLexicallyInsideRoots(target)) {
    throw new Error(
      `Refused: path is outside any configured location (${target})`
    );
  }
  // Still filesystem-free (path.resolve only normalises the string).
  if (isUnderOneOf(foldPath(path.resolve(target)), protectedDirs)) {
    throw new Error(refusedProtected(target));
  }
}

/**
 * True for a path that makes the OS open a network session or a device
 * namespace as soon as anything stats or resolves it: UNC shares
 * (`\\server\share`), the WebDAV redirector spellings (`\\host@port\share`,
 * `\\host@SSL\share`) and the Win32 device namespaces (`\\.\`, `\\?\`). Both
 * separators count — `path.resolve` normalises `//server/share` to
 * `\\server\share` — and so does everything below such a share. Filesystem-
 * free: it only normalises the string. Never true off Windows, where no
 * spelling of a path opens a network session.
 *
 * `assertWithinAllowedRoot` already keeps such a path away from `realpathSync`
 * through the lexical root check above. The gate is for the tools that
 * resolve a path from OUTSIDE the locations before the user has approved
 * anything (`whale_add_location`): there the SMB session — authenticated
 * with the logged-on user's credentials — would be opened by the resolve
 * itself, not by anything the user asked for.
 */
export function isNetworkOrDevicePath(target: string): boolean {
  if (process.platform !== 'win32') return false;
  try {
    return path.resolve(target).startsWith('\\\\');
  } catch {
    // Not a string: nothing may be touched for it either.
    return true;
  }
}

/**
 * True for the Win32 device namespaces (`\\.\`, `\\?\` — the latter also as
 * `\\?\UNC\server\share`, which is a UNC path in a spelling no location
 * ever has). Unlike a UNC share, which is a legitimate network location the
 * user may open, nothing in these namespaces is a folder of a location: a
 * channel that accepts location paths refuses such a spelling outright,
 * whether or not it would pass the root check. Filesystem-free.
 */
export function isDeviceNamespacePath(target: string): boolean {
  if (process.platform !== 'win32') return false;
  try {
    const resolved = path.resolve(target);
    return resolved.startsWith('\\\\?\\') || resolved.startsWith('\\\\.\\');
  } catch {
    // Not a string: nothing may be touched for it either.
    return true;
  }
}

/**
 * Throws if `target` is not inside one of the configured location roots.
 * Refuses every write when no roots are configured (no "empty means allow"
 * bypass). Symlinks are resolved before the check to prevent escapes.
 *
 * Two stages: a lexical gate that never touches the filesystem (see
 * `isLexicallyInsideRoots` — keeps attacker-supplied UNC paths from ever
 * reaching `realpathSync`), then the realpath comparison for symlink escapes.
 */
export function assertWithinAllowedRoot(target: string): void {
  assertLexicallyWithinAllowedRoot(target);
  // foldPath: case-fold on case-insensitive FS (win/mac), exact on Linux —
  // see path-fold.ts. Folding on ext4 would let /photos slip under /Photos.
  const norm = foldForRootCompare(resolveGuardPath(target));
  for (const root of allowedRoots) {
    const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep;
    if (norm === root || norm.startsWith(rootPrefix)) {
      // Checked on the resolved path too, so a link inside the location that
      // leads into the data folder is refused like the plain spelling.
      if (isUnderOneOf(norm, protectedDirs)) throw new Error(refusedProtected(target));
      return;
    }
  }
  throw new Error(
    `Refused: path is outside any configured location (${target})`
  );
}

/**
 * Fold a resolved or offline path with identical UNC-root semantics. In
 * particular, realpathSync('\\\\host\\share') has no trailing separator while
 * path.resolve('\\\\host\\share') has one; comparing those two spellings used
 * to reject the root itself even when it was present in allowedRoots.
 */
function foldForRootCompare(raw: string): string {
  return foldPath(path.resolve(raw));
}

/** True when `target` is `root` or lies below one of `roots` (already folded). */
function isUnderOneOf(target: string, roots: readonly string[]): boolean {
  for (const root of roots) {
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    if (target === root || target.startsWith(prefix)) return true;
  }
  return false;
}

function refusedProtected(target: string): string {
  return `Refused: ${target} is inside the app's own data folder, which no file channel may touch`;
}

/**
 * Folders no file channel may read or write, even when a configured location
 * contains them (folded like `allowedRoots`).
 *
 * WhaleTag's data folder holds the persisted store, the approved-command
 * list and the known-roots trust record. A user who opens a parent of it —
 * all of `%APPDATA%`, a home directory — would otherwise hand a compromised
 * renderer the files that decide what the renderer itself may do next
 * launch: rewriting `approved-command-templates.json` turns every later
 * `shell:runCommand` into a no-approval launch, deleting `known-roots.json`
 * re-arms the first-run trust prompt, and the persisted store is writable
 * state the app restores as its own.
 */
const protectedDirs: string[] = [];

/**
 * Replace the protected folders. Pass real, existing directories.
 *
 * One folder goes in under two spellings, because readers hand in either.
 * `isProtectedDir` compares spellings and never touches the filesystem: a
 * caller that resolved its path natively (win-share before sharing a folder)
 * hands in the native `realpath` result, which expands 8.3 short names
 * (`C:\Users\RUNNER~1`, the spelling `os.tmpdir()` has on a GitHub Windows
 * runner) and links; the guards in `assertWithinAllowedRoot` ask with the JS
 * `realpath`, which keeps a short name as written. Registered once, the other
 * spelling walked straight through.
 *
 * Not covered, because it cannot be had without a syscall per check: a path
 * spelled by a short name under a folder registered by its long name. Such a
 * path still fails the location check unless the location itself is spelled
 * the same short way (docs/09 §10).
 */
export function setProtectedDirs(dirs: readonly string[]): void {
  protectedDirs.length = 0;
  dirRealCache.clear();
  const remember = (entry: string): void => {
    if (!protectedDirs.includes(entry)) protectedDirs.push(entry);
  };
  for (const dir of dirs ?? []) {
    try {
      remember(foldPath(realpathSync.native(dir)));
    } catch {
      /* not there (yet): the spelling below still registers it */
    }
    try {
      remember(foldPath(realpathSync(dir)));
    } catch {
      remember(foldPath(path.resolve(dir)));
    }
  }
}

/**
 * True when `target` is (or is below) a protected folder. Filesystem-free:
 * compares the normalised spelling, so pass a path that is already resolved
 * when it may contain links (win-share hands in a native `realpath` result).
 */
export function isProtectedDir(target: string): boolean {
  if (protectedDirs.length === 0) return false;
  try {
    return isUnderOneOf(foldPath(path.resolve(target)), protectedDirs);
  } catch {
    return false;
  }
}

/**
 * Throws the data-folder refusal for `target` when `isProtectedDir` holds.
 * Filesystem-free like it: the spelling is all that is judged.
 */
export function assertNotProtectedDir(target: string): void {
  if (isProtectedDir(target)) throw new Error(refusedProtected(target));
}

/**
 * True when `target` is (or is above) a protected folder. Filesystem-free
 * like `isProtectedDir`; win-share asks with the native `realpath` result of
 * the folder it is about to share, because the grants a share puts on a
 * folder are inheritable: a share of a folder above the data folder would
 * hand the access users the data folder too, over SMB as at the console.
 */
export function containsProtectedDir(target: string): boolean {
  if (protectedDirs.length === 0) return false;
  try {
    const base = foldPath(path.resolve(target));
    const prefix = base.endsWith(path.sep) ? base : base + path.sep;
    return protectedDirs.some((dir) => dir === base || dir.startsWith(prefix));
  } catch {
    return false;
  }
}

/**
 * The Windows directory or a program-files root that `real` is or lies above
 * — or null. The root itself and anything containing it are refused; their
 * sub-folders are not: a program may keep shareable data in one, and the
 * grants then stay inside that sub-folder. Pass a native `realpath` result,
 * as win-share does for a folder it is about to share (the grant a share
 * puts on a folder is inheritable Modify, and Windows itself is never meant
 * to be handed out); the roots are resolved natively too, so short names
 * and links compare. Decided here, next to the protected folders, so that
 * what is never handed out has one list.
 */
export function systemRootAtOrBelow(real: string): string | null {
  const roots = [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)']];
  const self = foldPath(path.resolve(real)).replace(/[\\/]+$/, '') + path.sep;
  for (const root of roots) {
    if (!root) continue;
    let rootReal: string;
    try {
      rootReal = realpathSync.native(root);
    } catch {
      continue;
    }
    const base = foldPath(rootReal).replace(/[\\/]+$/, '') + path.sep;
    if (self === base) return rootReal;
    if (self.startsWith(base)) continue;
    if (base.startsWith(self)) return rootReal;
  }
  return null;
}

/**
 * True when `target` resolves to one of the configured location roots itself
 * (not merely inside one). Callers use it to refuse whole-workspace actions —
 * a root is a container the user opened, not an entry to delete/move/tag.
 */
export function isConfiguredRoot(target: string): boolean {
  if (allowedRoots.size === 0) return false;
  if (!isLexicallyInsideRoots(target)) return false;
  let norm: string;
  try {
    norm = foldForRootCompare(resolveGuardPath(target));
  } catch {
    norm = foldForRootCompare(target);
  }
  return allowedRoots.has(norm);
}

/**
 * Throws when `target` is one of the configured location roots itself.
 *
 * A root is a container the user opened, not an entry inside it: deleting,
 * moving or renaming it is a whole-workspace action the renderer never offers,
 * and some writes aimed at it land OUTSIDE the boundary (a file sidecar lives
 * in `dirname(target)/.whale/`). The MCP tools already refused roots; the IPC
 * entry points did not, so a compromised renderer could reach the same
 * operations. Hoisted here so both surfaces share one check.
 */
export function assertNotLocationRoot(target: string): void {
  if (isConfiguredRoot(target)) {
    throw new Error(
      'Refused: target is a configured location root, not an entry inside one'
    );
  }
}

/**
 * Read-only subset of the configured locations.
 *
 * "Read only" used to be a renderer-only convention: every write path
 * (delete/move/tag/revision/sidecar) still accepted a path inside such a
 * location, so a compromised or buggy renderer — or an external MCP client —
 * could modify a location the user explicitly marked as protected. The
 * renderer now pushes the read-only subset alongside the roots, and every
 * write entry point refuses paths inside it. Kept folded like allowedRoots so
 * `C:\Foo` / `c:\foo` cannot slip through.
 */
const readOnlyRoots = new Set<string>();

/**
 * Replace the read-only subset. Roots are folded the same way as
 * `setAllowedRoots`; callers pass only locations that are ALSO configured
 * roots (the IPC handler filters against the accepted set).
 */
export function setReadOnlyRoots(roots: string[]): void {
  readOnlyRoots.clear();
  dirRealCache.clear();
  for (const r of roots ?? []) {
    try {
      readOnlyRoots.add(foldForRootCompare(realpathSync(r)));
    } catch {
      readOnlyRoots.add(foldForRootCompare(r));
    }
  }
}

/**
 * True when `target` sits inside (or is) a read-only location. A path that
 * cannot be resolved still folds by `path.resolve`, mirroring the guard above.
 */
export function isReadOnlyPath(target: string): boolean {
  if (readOnlyRoots.size === 0) return false;
  // Outside every root lexically → cannot be inside a read-only one either;
  // refuse without touching the filesystem (see isLexicallyInsideRoots).
  //
  // Every caller fences its path with assertWithinAllowedRoot first, so only
  // one kind of path reaches this return: a path main itself handed to the
  // renderer after a native dialog (picked-sources.ts). Those callers must use
  // assertWritableResolved — a link on the way can still lead into a
  // read-only location.
  if (!isLexicallyInsideRoots(target, readOnlyRoots)) return false;
  let norm: string;
  try {
    norm = foldForRootCompare(resolveGuardPath(target));
  } catch {
    norm = foldForRootCompare(target);
  }
  return landsInReadOnlyRoot(norm);
}

function landsInReadOnlyRoot(norm: string): boolean {
  for (const root of readOnlyRoots) {
    const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep;
    if (norm === root || norm.startsWith(rootPrefix)) return true;
  }
  return false;
}

/**
 * Throws when the location containing `target` is read-only.
 *
 * Written as a separate assert (not folded into `assertWithinAllowedRoot`) so
 * the message tells the user which rule they hit — the renderer surfaces the
 * IPC error text verbatim for MCP/e.g. extension saves.
 */
export function assertWritable(target: string): void {
  if (isReadOnlyPath(target)) {
    throw new Error(
      `Refused: the location containing this path is read-only (${target})`
    );
  }
}

/**
 * `assertWritable` for a path that lies OUTSIDE every location on purpose: one
 * main itself handed to the renderer after a native dialog (picked-sources.ts).
 *
 * Such a path never passes the lexical fence, so `isReadOnlyPath` answers
 * "not read-only" without looking at the disk — the right default for anything
 * a renderer might name. But a junction in the picked folder can still lead
 * into a read-only location, and the user's read-only mark must hold there
 * too. The path is trusted (the user picked it), so resolving it is allowed
 * here and only here; never call this on a renderer-supplied path.
 */
export function assertWritableResolved(target: string): void {
  if (readOnlyRoots.size === 0) return;
  let norm: string;
  try {
    norm = foldForRootCompare(resolveGuardPath(target));
  } catch {
    norm = foldForRootCompare(target);
  }
  if (landsInReadOnlyRoot(norm)) {
    throw new Error(
      `Refused: the location containing this path is read-only (${target})`
    );
  }
}

/** Replace the configured location roots with a new list. */
export function setAllowedRoots(roots: string[]): void {
  configuredTargets.clear();
  allowedRoots.clear();
  dirRealCache.clear();
  for (const r of roots ?? []) {
    let target: string;
    try {
      target = foldForRootCompare(realpathSync(r));
    } catch {
      // Fall back to resolved path if the location is temporarily unreachable.
      target = foldForRootCompare(r);
    }
    configuredTargets.set(r, target);
    allowedRoots.add(target);
  }
  for (const l of rootsListeners) {
    try {
      l(roots ?? []);
    } catch {
      // A broken listener must never break the root sync.
    }
  }
}

/** Returns a snapshot of the currently configured location roots. */
export function getAllowedRoots(): string[] {
  return Array.from(allowedRoots);
}

/** Display-correct paths from the latest renderer push, including for late subscribers. */
export function getRawAllowedRoots(): string[] {
  return Array.from(configuredTargets.keys());
}

/** Probe only an exact registered location. No arbitrary path lookups and no
 * synchronous filesystem calls while a disconnected share is being checked. */
export async function checkLocationRoot(rootPath: string): Promise<boolean> {
  const expected = configuredTargets.get(rootPath);
  if (!expected) throw new Error('Refused: not a registered location');
  assertLexicallyWithinAllowedRoot(rootPath);
  try {
    const real = await fsp.realpath(rootPath);
    if (foldForRootCompare(real) !== expected || configuredTargets.get(rootPath) !== expected) return false;
    if (isUnderOneOf(expected, protectedDirs)) throw new Error(refusedProtected(rootPath));
    const dir = await fsp.opendir(real);
    await dir.close();
    return configuredTargets.get(rootPath) === expected;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

type RootsListener = (rawRoots: string[]) => void;
const rootsListeners = new Set<RootsListener>();

/**
 * Subscribe to raw (un-folded) root pushes — e.g. the MCP server surfaces the
 * configured locations to external AI clients and needs display-correct
 * paths, not the case-folded guard strings. Returns an unsubscribe.
 */
export function onAllowedRootsChanged(listener: RootsListener): () => void {
  rootsListeners.add(listener);
  return () => {
    rootsListeners.delete(listener);
  };
}
