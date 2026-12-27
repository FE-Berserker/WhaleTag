import path from 'path';
import { existsSync, promises as fsp } from 'fs';
import { typedHandle } from './typed';
import {
  backupRevision,
  listRevisions,
  restoreRevision,
  cleanupRevisionsForLocation,
  deleteRevision,
} from '../revisions';
import { atomicWriteBytes, atomicWriteText } from '../atomic-write';
import { encodeTextAs, readTextByteFormat } from '../text-decode';
import {
  assertWritable,
  assertWithinAllowedRoot,
  getAllowedRoots,
  isReadOnlyPath,
} from '../allowed-roots';
import { assertNotMetaDirPath } from '../services/fs-write';
import type { ExtensionRegistry } from '../../shared/extension-types';

/**
 * Extension-system handlers (`ext:*`): registry, revisions, bundled-asset
 * readers. Split out of the old god-registrar `ipc.ts`
 * (docs/01 §13) — behavior is verbatim.
 */

export function registerExtensionHandlers(): void {
  // ---- Phase 4: Extension system (viewers / editors / revisions) ----
  typedHandle('ext:loadRegistry', () => loadExtensionRegistry());

  typedHandle(
    'ext:deleteRevision',
    (_event, filePath: string, revisionPath: string) => {
      assertWithinAllowedRoot(filePath);
      assertWritable(filePath); // the revision list lives in the location
      return deleteRevision(filePath, revisionPath);
    }
  );

  // The metadata folder is closed to every file operation (docs/13 §2). These
  // two handlers rewrite a file in place, so without the same `.whale` guard
  // they were the one channel through which a file inside it could be
  // replaced: `wsd.json` (a folder's tags), `wtaglib.json`, `wrel.json`, a
  // revision snapshot.
  typedHandle(
    'ext:writeFile',
    (_event, filePath: string, content: string) => {
      // Editor saves are the most common write; confine them like every other
      // fs mutation (writeFileWithRevision does its own root check).
      assertNotMetaDirPath(filePath);
      assertWithinAllowedRoot(filePath);
      assertWritable(filePath);
      return writeFileWithRevision(filePath, content);
    }
  );

  typedHandle('ext:listRevisions', (_event, filePath: string) => {
    assertWithinAllowedRoot(filePath);
    return listRevisions(filePath);
  });

  typedHandle(
    'ext:restoreRevision',
    (_event, filePath: string, revisionPath: string) => {
      assertNotMetaDirPath(filePath);
      assertWithinAllowedRoot(filePath); // rewrites the file itself
      assertWritable(filePath);
      return restoreRevision(filePath, revisionPath);
    }
  );

  typedHandle('ext:cleanupRevisions', async (_event, maxAgeDays: number) => {
    if (
      typeof maxAgeDays !== 'number' ||
      !Number.isFinite(maxAgeDays) ||
      maxAgeDays < 0
    ) {
      throw new Error('Invalid maxAgeDays: expected a finite non-negative number');
    }
    // The renderer passes the configured location roots; clean each one.
    // Read-only locations are skipped: pruning their `.whale/revisions/` is
    // still a write inside a location the user protected.
    const roots = getAllowedRoots().filter((root) => !isReadOnlyPath(root));
    await Promise.all(
      roots.map((root) => cleanupRevisionsForLocation(root, maxAgeDays))
    );
  });

  typedHandle('ext:getHeicWasm', () => readHeicWasm());
}

// ---------------------------------------------------------------------------
// Bundled-asset readers (HEIC wasm) + registry.
// ---------------------------------------------------------------------------

/**
 * Reads the libheif-js wasm bundled into the heic-viewer extension's dist
 * folder, returning it as an ArrayBuffer. heic-viewer passes these bytes to
 * emscripten as `wasmBinary`, sidestepping the unreliable
 * `fetch('whale-extension://…')` path. Same root as the registry: the webpack
 * bundle lives in `dist/main/` (a single file — the source `ipc/` depth does
 * NOT survive bundling), extensions in `dist/extensions/`, so this is one
 * `..` up, exactly like `loadExtensionRegistry` below.
 */
// P3-5 (perf audit): the bundled wasm is immutable — cache the source bytes so
// reopening a HEIC file doesn't re-read from disk. Still returns a fresh copy.
let _heicWasmBuf: Buffer | undefined;
/** Resolves `libheif.wasm` from the main bundle's folder (`dist/main/`). */
export function heicWasmPathFor(mainDir: string): string {
  return path.join(mainDir, '..', 'extensions', 'heic-viewer', 'libheif.wasm');
}
async function readHeicWasm(): Promise<ArrayBuffer> {
  const fullPath = heicWasmPathFor(__dirname);
  if (!_heicWasmBuf) _heicWasmBuf = await fsp.readFile(fullPath);
  const out = new ArrayBuffer(_heicWasmBuf.byteLength);
  new Uint8Array(out).set(_heicWasmBuf);
  return out;
}

/** Reads the built-in extension registry from the packaged dist folder.
 *
 *  A missing file is legitimate (a build without bundled extensions): the
 *  renderer then shows "no extensions". A file that exists but cannot be read
 *  or parsed is NOT "no extensions" — throwing lets the renderer surface the
 *  failure (notice + error state) instead of silently pretending the user has
 *  none installed.
 *
 *  @param registryPath overridable for tests. */
export async function loadExtensionRegistry(
  registryPath: string = path.join(__dirname, '..', 'extensions', 'registry.json')
): Promise<ExtensionRegistry | null> {
  if (!existsSync(registryPath)) return null;
  let raw: string;
  try {
    raw = await fsp.readFile(registryPath, 'utf8');
  } catch (e) {
    throw new Error(
      `Failed to read extension registry at ${registryPath}: ${
        e instanceof Error ? e.message : String(e)
      }`,
      { cause: e }
    );
  }
  try {
    return JSON.parse(raw) as ExtensionRegistry;
  } catch (e) {
    throw new Error(
      `Malformed extension registry at ${registryPath}: ${
        e instanceof Error ? e.message : String(e)
      }`,
      { cause: e }
    );
  }
}

/** Error carrying Node's `ENOENT` code so IPC callers/tests can discriminate a
 *  stale save from a permission/IO failure (the message is user-visible). */
function fileGoneError(message: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(message);
  error.code = 'ENOENT';
  return error;
}

/**
 * Writes an editor save under the allowed roots, taking a revision snapshot
 * first.
 *
 * The parent directory AND the target file must still exist: an editor tab can
 * outlive the file on disk (the user renames/moves/deletes it in the file area
 * while the tab stays open). Renaming keeps the old-path tab open in some
 * flows, and blindly writing would RESURRECT the file the user just renamed
 * away — a silent duplicate is worse than a failed save. The thrown ENOENT
 * message is surfaced verbatim by the renderer's save handler
 * (`ExtensionHost.handleSave` → `notifyApp(t('extensionSaveError', …))`).
 *
 * Exported for tests; the `ext:writeFile` IPC handler is the only production
 * caller.
 */
export async function writeFileWithRevision(
  filePath: string,
  content: string
): Promise<void> {
  assertWithinAllowedRoot(filePath);
  const parentDir = path.dirname(filePath);
  if (!existsSync(parentDir)) {
    throw fileGoneError(
      `Cannot save ${filePath}: its directory no longer exists (ENOENT)`
    );
  }
  if (!existsSync(filePath)) {
    throw fileGoneError(
      `Cannot save ${filePath}: the file no longer exists — it may have been renamed or deleted (ENOENT)`
    );
  }
  await backupRevision(filePath);
  // Editors work on decoded text and never see the BOM (`decodeTextBuffer`
  // strips it), so they cannot put it back. Return the file to the byte
  // format it had: a UTF-8-BOM file keeps its marker and a UTF-16 file stays
  // UTF-16 instead of silently turning into plain UTF-8 on the first save.
  const format = await readTextByteFormat(filePath);
  if (format === 'utf8') {
    await atomicWriteText(filePath, content);
  } else {
    await atomicWriteBytes(filePath, encodeTextAs(content, format));
  }
}
