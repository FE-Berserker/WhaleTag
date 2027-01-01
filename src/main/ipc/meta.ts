import path from 'path';
import { typedHandle } from './typed';
import { canEditCollection, refreshCollectionIndex, reviewCollectionTags, verifyCollectionTags } from '../collection-tags';
import { journalCollectionTags } from '../collection-journal';
import {
  editDirectoryTags,
  directorySidecars,
  readSidecarsDetailed,
  readSidecardsForPathsDetailed,
  recoverCorruptSidecar,
  resolveSidecarOwnership,
  writeSidecar,
  writeSidecars,
} from '../sidecar';
import { isSafeSidecarName } from '../sidecar-identity';
import { hasMetaDirSegment } from '../meta-dir';
import { mapWithConcurrency } from '../concurrency';
import { readFolderMeta, writeFolderMeta } from '../folder-meta';
import {
  readTagLibrary,
  setTagLibraryDescription,
  clearTagLibraryDescription,
} from '../tag-library';
import {
  deleteSemanticRelation,
  deleteSemanticRelations,
  readSemanticRelations,
  inspectSemanticRelationPaths,
  upsertSemanticRelation,
} from '../semantic-relations';
import { normalizeSemanticRelationDraft } from '../../shared/semantic-relations';
import {
  assertLexicallyWithinAllowedRoot,
  assertNotLocationRoot,
  assertWritable,
  assertWithinAllowedRoot,
  getRawAllowedRoots,
} from '../allowed-roots';
import {
  captureIdentity, discardMetadataRetry, flushMetadataRetries, readMetadataRetryList, queueTagStamp, retryMetadata, trackMetadataWork,
} from '../services/metadata-retry';
import { syncIndexAfterWrite } from '../index-write-sync';
import type { SidecarMeta, FolderMeta } from '../../shared/whale-meta';
import type { RecoverCorruptSidecarRequest, TagEdit, TagEditResult } from '../../shared/ipc-types';

/**
 * `.whale/` metadata handlers: sidecars, folder meta, per-location tag
 * library. Split out of the old god-registrar `ipc.ts` (docs/01 §13) —
 * behavior is verbatim; since then the two batch reads are fenced like every
 * other handler in this file.
 */

/** Every path must sit inside a configured location — one stray path rejects
 *  the whole batch before any read happens.
 *
 *  The realpath stage runs once per distinct directory, the lexical gate per
 *  file. The batch read only derives `<dir>/.whale/` from each path and never
 *  opens the file itself, so the directory is the real boundary; a recursive
 *  scan of 10 000 entries used to pay 10 000 `realpath` calls (about 0.35 s
 *  on the main thread) for what is usually a few dozen directories. */
function assertEachWithinAllowedRoot(paths: string[]): void {
  const dirs = new Set<string>();
  for (const target of paths) {
    assertLexicallyWithinAllowedRoot(target);
    dirs.add(path.dirname(target));
  }
  for (const dir of dirs) assertWithinAllowedRoot(dir);
}

/** The write fence shared by the single and batch sidecar channels. */
function assertSidecarWriteAllowed(filePath: string): void {
  assertWithinAllowedRoot(filePath); // writes <dir>/.whale/
  // A sidecar for a location ROOT would land one directory above the boundary.
  assertNotLocationRoot(filePath);
  assertWritable(filePath);
}

/**
 * Shape check for one sidecar patch, shared by the single and batch channels
 * and run before any directory is committed: the renderer is untrusted, so a
 * malformed value must be refused, not merged. Messages are matched by
 * boundary-guards tests.
 */
function assertSidecarPatch(filePath: unknown, meta: unknown): void {
  const patch = meta as SidecarMeta | null | undefined;
  if (
    typeof filePath !== 'string' ||
    !patch ||
    typeof patch !== 'object' ||
    Array.isArray(patch) ||
    (patch.tags !== undefined &&
      (!Array.isArray(patch.tags) ||
        patch.tags.some((tag) => typeof tag !== 'string')))
  ) {
    throw new Error('Refused: sidecar update needs a file path and valid metadata');
  }
  for (const key of ['color', 'description', 'created', 'modified'] as const) {
    const value = patch[key];
    if (value !== undefined && typeof value !== 'string') {
      throw new Error(`Refused: sidecar ${key} must be a string`);
    }
  }
}

/** Sidecar events are hidden from the watcher, so refresh their files here. */
async function refreshSidecarIndex(filePaths: string[]): Promise<void> {
  // The sidecar is already durable here. A derived-index failure is reported
  // by syncIndexAfterWrite, but must not reject the successful metadata write
  // and invite the renderer to retry it as though nothing had been saved.
  await syncIndexAfterWrite(filePaths, getRawAllowedRoots());
}

function isStringList(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  for (const item of value) {
    if (typeof item !== 'string') return false;
  }
  return true;
}

/** Validate the wire shape before committing anything. Path refusals are
 * per item, and disk failures per directory, as in the UI's partial-save contract. */
async function editTags(
  edits: TagEdit[], workflowValues: string[], origin?: 'file-operation'
): Promise<TagEditResult[]> {
  if (!Array.isArray(edits) || !isStringList(workflowValues)) {
    throw new Error('Refused: invalid tag edit batch');
  }
  const groups = new Map<string, number[]>();
  const results = new Array<TagEditResult>(edits.length);
  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i];
    if (typeof edit?.filePath !== 'string' || !isStringList(edit.add) || !isStringList(edit.remove)) {
      throw new Error('Refused: invalid tag edit');
    }
    if (origin === 'file-operation' && (edit.remove.length || !edit.add.length || hasMetaDirSegment(edit.filePath))) {
      throw new Error('Refused: expected a tag addition after a file operation');
    }
    const dir = path.dirname(edit.filePath);
    const group = groups.get(dir) ?? [];
    group.push(i);
    groups.set(dir, group);
  }

  const workflow = new Set(workflowValues);
  await mapWithConcurrency([...groups.values()], 4, async (indices) => {
    const allowed: number[] = [];
    for (const [offset, i] of indices.entries()) {
      // The realpath fences are synchronous. Give Electron a turn during a
      // large selection without splitting the atomic directory commit.
      if (offset && offset % 64 === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      try {
        assertSidecarWriteAllowed(edits[i].filePath);
        allowed.push(i);
      } catch (error) {
        results[i] = { error: error instanceof Error ? error.message : String(error) };
      }
    }
    if (!allowed.length) return;
    const identities = origin === 'file-operation'
      ? await mapWithConcurrency(allowed, 8, (i) => captureIdentity(edits[i].filePath))
      : undefined;
    const observed = new Map<string, string[]>();
    try {
      const tags = await editDirectoryTags(allowed.map((i) => edits[i]), workflow,
        identities ? (filePath, previous) => { observed.set(filePath, previous); } : undefined);
      allowed.forEach((i, index) => { results[i] = { tags: tags[index] }; });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      allowed.forEach((i, index) => {
        results[i] = { error: message };
        if (identities) queueTagStamp(edits[i], workflowValues, identities[index], observed.get(edits[i].filePath));
      });
    }
  });
  const committed = new Set<string>();
  results.forEach((result, i) => {
    if ('tags' in result) committed.add(edits[i].filePath);
  });
  if (origin === 'file-operation' && committed.size < edits.length) await flushMetadataRetries();
  if (committed.size) await refreshSidecarIndex([...committed]);
  return results;
}

export function registerMetaHandlers(): void {
  typedHandle('collection:canEdit', (_event, rootPath) => canEditCollection(rootPath));
  typedHandle('collection:editTags', (_event, rootPath, edits, workflowValues, operationId) =>
    journalCollectionTags(rootPath, edits, workflowValues, operationId));
  typedHandle('collection:refreshIndex', (_event, rootPath, paths) => refreshCollectionIndex(rootPath, paths));
  typedHandle('collection:reviewTags', (_event, rootPath, paths) => reviewCollectionTags(rootPath, paths));
  typedHandle('collection:verifyTags', (_event, rootPath, proofs, pendingIndex) =>
    verifyCollectionTags(rootPath, proofs, pendingIndex));
  typedHandle('sidecar:listRetries', () => readMetadataRetryList());
  typedHandle('sidecar:discardRetry', (_event, id) => discardMetadataRetry(id));
  typedHandle('sidecar:retry', async (_event, ids, workflow) => {
    if (!isStringList(ids) || !isStringList(workflow)) throw new Error('Refused: invalid retry request');
    const synced = await retryMetadata(ids, workflow);
    if (synced.length) await refreshSidecarIndex(synced);
    return synced.length;
  });
  typedHandle('sidecar:editTags', (_event, edits, workflowValues, origin) =>
    trackMetadataWork(() => editTags(edits, workflowValues, origin)));
  // ---- Sidecar metadata (`.whale/<file>.json`) ----
  // H.24 R7: batch-read sidecars for a recursive scan (files spread across
  // many subdirs) in one IPC round trip. Falls back to per-file legacy reads
  // for subdirs whose aggregated wsd.json doesn't exist yet (plan §N1).
  // Reads are confined like every other handler in this file (docs/13 §2, §10).
  typedHandle(
    'sidecar:readManyDetailed',
    (_event, dirPath: string, names: string[]) => {
      assertWithinAllowedRoot(dirPath);
      return readSidecarsDetailed(dirPath, names);
    }
  );
  typedHandle('sidecar:directorySnapshot', (_event, dirPath, namesJson) => {
    assertWithinAllowedRoot(dirPath);
    return directorySidecars(dirPath, namesJson);
  });
  typedHandle('sidecar:readForPathsDetailed', (_event, filePaths: string[]) => {
    assertEachWithinAllowedRoot(filePaths);
    return readSidecardsForPathsDetailed(filePaths);
  });
  // Recovery is a separate explicit channel: only the renderer's confirmed
  // corrupt-issue action calls it. The service repeats all root/hash checks.
  typedHandle(
    'sidecar:recoverCorrupt',
    (_event, request: RecoverCorruptSidecarRequest) => {
      assertWithinAllowedRoot(request.dirPath);
      assertWritable(request.dirPath); // recovery rewrites <dir>/.whale/
      return recoverCorruptSidecar(request);
    }
  );

  typedHandle('sidecar:resolveOwnership', async (_event, request) => {
    if (
      typeof request?.dirPath !== 'string' || !path.isAbsolute(request.dirPath) ||
      hasMetaDirSegment(request.dirPath) ||
      !isSafeSidecarName(request.sourceName) || !isSafeSidecarName(request.targetName) ||
      request.sourceName === request.targetName ||
      typeof request.token !== 'string' || !/^[a-f0-9]{64}$/.test(request.token) ||
      !isStringList(request.workflowValues)
    ) {
      throw new Error('Refused: invalid sidecar ownership confirmation');
    }
    const { dirPath, sourceName, targetName } = request;
    assertWithinAllowedRoot(dirPath);
    assertWritable(dirPath);
    // A child may be a separate read-only location or a link outside the parent.
    const paths = [path.join(dirPath, sourceName), path.join(dirPath, targetName)];
    for (const filePath of paths) assertSidecarWriteAllowed(filePath);
    const result = await resolveSidecarOwnership(request);
    if (result.status === 'resolved') await refreshSidecarIndex(paths);
    return result;
  });

  typedHandle(
    'sidecar:write',
    async (_event, filePath: string, meta: SidecarMeta) => {
      // A patch: it replaces the fields it names and keeps the rest.
      assertSidecarPatch(filePath, meta);
      assertSidecarWriteAllowed(filePath);
      await writeSidecar(filePath, meta);
      await refreshSidecarIndex([filePath]);
    }
  );
  typedHandle(
    'sidecar:writeMany',
    async (
      _event,
      updates: { filePath: string; meta: SidecarMeta }[]
    ) => {
      if (!Array.isArray(updates)) {
        throw new Error('Refused: sidecar updates must be an array');
      }
      // Validate the whole batch before the service commits any directory.
      for (const update of updates) {
        assertSidecarPatch(update?.filePath, update?.meta);
        assertSidecarWriteAllowed(update.filePath);
      }
      await writeSidecars(updates);
      await refreshSidecarIndex(updates.map((update) => update.filePath));
    }
  );

  // ---- Folder metadata (`.whale/wsm.json`): tags/color/description + view prefs ----
  // Reads are confined too (docs/13 §10): the metadata of a directory is still
  // data about a location the user did not grant access to.
  typedHandle('folderMeta:read', (_event, dirPath: string) => {
    assertWithinAllowedRoot(dirPath);
    return readFolderMeta(dirPath);
  });

  typedHandle(
    'folderMeta:write',
    (_event, dirPath: string, patch: Partial<FolderMeta>) => {
      assertWithinAllowedRoot(dirPath); // writes under <dir>/.whale/
      assertWritable(dirPath);
      return writeFolderMeta(dirPath, patch);
    }
  );

  // ---- Per-location tag library (`.whale/wtaglib.json`): one description per tag ----
  typedHandle('tagLibrary:read', (_event, locationRoot: string) => {
    assertWithinAllowedRoot(locationRoot); // wtaglib lives under <root>/.whale/
    return readTagLibrary(locationRoot);
  });

  typedHandle(
    'tagLibrary:setDescription',
    (
      _event,
      locationRoot: string,
      tag: string,
      description: string
    ) => {
      assertWithinAllowedRoot(locationRoot);
      assertWritable(locationRoot); // wtaglib lives under <root>/.whale/
      return setTagLibraryDescription(locationRoot, tag, description);
    }
  );

  typedHandle(
    'tagLibrary:clearDescription',
    (_event, locationRoot: string, tag: string) => {
      assertWithinAllowedRoot(locationRoot);
      assertWritable(locationRoot);
      return clearTagLibraryDescription(locationRoot, tag);
    }
  );

  // ---- User-authored tag relationships (`.whale/wrel.json`) ----
  typedHandle('semanticRelations:read', (_event, locationRoot: string) => {
    assertWithinAllowedRoot(locationRoot);
    return readSemanticRelations(locationRoot);
  });
  typedHandle('semanticRelations:upsert', (_event, locationRoot: string, draft) => {
    assertWithinAllowedRoot(locationRoot);
    assertWritable(locationRoot);
    return upsertSemanticRelation(locationRoot, normalizeSemanticRelationDraft(draft));
  });
  typedHandle('semanticRelations:delete', (_event, locationRoot: string, id: string) => {
    assertWithinAllowedRoot(locationRoot);
    assertWritable(locationRoot);
    if (typeof id !== 'string' || !id) throw new Error('Refused: relationship id is required');
    return deleteSemanticRelation(locationRoot, id);
  });
  typedHandle('semanticRelations:deleteMany', (_event, locationRoot: string, ids: string[]) => {
    assertWithinAllowedRoot(locationRoot);
    assertWritable(locationRoot);
    return deleteSemanticRelations(locationRoot, ids);
  });
  typedHandle('semanticRelations:inspectPaths', (_event, locationRoot: string, paths: string[]) => {
    assertWithinAllowedRoot(locationRoot);
    return inspectSemanticRelationPaths(locationRoot, paths);
  });
}
