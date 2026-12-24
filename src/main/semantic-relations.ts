import path from 'path';
import { randomUUID } from 'crypto';
import { promises as fsp, rmSync } from 'fs';
import { LOCATION_RELATIONS_FILE, META_DIR } from '../shared/whale-meta';
import {
  normalizeSemanticRelationDocument,
  normalizeSemanticRelationDraft,
  normalizeSemanticEndpoint,
  sameSemanticRelation,
  sameSemanticEndpoint,
  MAX_SEMANTIC_RELATION_BATCH_DELETE,
  type SemanticRelationBatchDeleteResult,
  type SemanticRelationDocument,
  type SemanticPathInspection,
  type SemanticRelation,
  type SemanticRelationDraft,
  type SemanticRelationEndpoint,
  type SemanticPathKind,
} from '../shared/semantic-relations';
import { atomicWriteJson } from './atomic-write';
import { withLock } from './dir-lock';
import { assertRealMetaPath, metaPathIsRealAsync } from './meta-dir';
import { CASE_INSENSITIVE_FS, isSameOrDescendantPath } from './path-fold';

const RELATIONS_VERSION = 2;
const MAX_RELATIONS = 10_000;
const MAX_RELATION_BYTES = 16 * 1024 * 1024;
let beforePublishForTest: (() => void) | null = null;

export function _setSemanticRelationsBeforePublishForTest(hook: (() => void) | null): void {
  beforePublishForTest = hook;
}

function relationsPath(locationRoot: string): string {
  return path.join(locationRoot, META_DIR, LOCATION_RELATIONS_FILE);
}

function isRelationDocument(value: unknown): value is SemanticRelationDocument {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const relations = (value as { relations?: unknown }).relations;
  return Array.isArray(relations) && relations.length <= MAX_RELATIONS && normalizeSemanticRelationDocument(value) !== null;
}

function emptyDocument(): SemanticRelationDocument {
  return { version: RELATIONS_VERSION, relations: [] };
}

/** Missing means empty; malformed or unreadable data must never look deleted. */
export async function readSemanticRelations(locationRoot: string): Promise<SemanticRelation[]> {
  const target = relationsPath(locationRoot);
  if (!(await metaPathIsRealAsync(locationRoot, target))) {
    throw new Error(`Failed to read semantic relationships at ${target}: metadata path is a symbolic link or junction`);
  }
  let raw: string;
  try {
    const stat = await fsp.stat(target);
    if (stat.size > MAX_RELATION_BYTES) throw new Error(`store exceeds ${MAX_RELATION_BYTES} bytes`);
    raw = await fsp.readFile(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error(`Failed to read semantic relationships at ${target}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_RELATION_BYTES) {
    throw new Error(`Malformed semantic relationships at ${target}: store exceeds ${MAX_RELATION_BYTES} bytes`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Malformed semantic relationships at ${target}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  const document = isRelationDocument(parsed) ? normalizeSemanticRelationDocument(parsed) : null;
  if (!document) {
    throw new Error(`Malformed semantic relationships at ${target}: expected version 1 or 2 and a valid relations array`);
  }
  return document.relations.map((relation) => ({ ...relation, source: { ...relation.source }, target: { ...relation.target } }));
}

const MAX_INSPECTION_PATHS = 2000;

async function inspectPath(realRoot: string, candidate: string): Promise<SemanticPathInspection> {
  let relativePath: string;
  try {
    const endpoint = normalizeSemanticEndpoint({ kind: 'file', path: candidate });
    relativePath = endpoint.kind === 'file' ? endpoint.path : candidate;
  } catch {
    return { path: candidate, status: 'unknown' };
  }
  const resolved = path.resolve(realRoot, relativePath);
  if (!isSameOrDescendantPath(realRoot, resolved, CASE_INSENSITIVE_FS)) return { path: relativePath, status: 'outside' };
  try {
    const real = await fsp.realpath(resolved);
    if (!isSameOrDescendantPath(realRoot, real, CASE_INSENSITIVE_FS)) return { path: relativePath, status: 'outside' };
    const stat = await fsp.stat(real);
    return {
      path: relativePath,
      status: stat.isFile() ? 'file' : stat.isDirectory() ? 'directory' : 'unknown',
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { path: relativePath, status: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unknown' };
  }
}

/** Bounded, read-only type/existence inspection confined to the location. */
export async function inspectSemanticRelationPaths(
  locationRoot: string,
  paths: string[]
): Promise<SemanticPathInspection[]> {
  if (!Array.isArray(paths) || paths.length > MAX_INSPECTION_PATHS || paths.some((candidate) => typeof candidate !== 'string' || candidate.length > 4096)) {
    throw new Error(`Semantic path inspection accepts at most ${MAX_INSPECTION_PATHS} valid paths`);
  }
  const realRoot = await fsp.realpath(locationRoot);
  const results: SemanticPathInspection[] = [];
  for (let offset = 0; offset < paths.length; offset += 32) {
    results.push(...await Promise.all(paths.slice(offset, offset + 32).map((candidate) => inspectPath(realRoot, candidate))));
  }
  return results;
}

export async function semanticEntryEndpointFromPath(
  locationRoot: string,
  pickedPath: string,
  expectedKind: SemanticPathKind
): Promise<Extract<SemanticRelationEndpoint, { kind: SemanticPathKind }>> {
  const realRoot = await fsp.realpath(locationRoot);
  const candidate = path.isAbsolute(pickedPath) ? path.resolve(pickedPath) : path.resolve(realRoot, pickedPath);
  if (!isSameOrDescendantPath(realRoot, candidate, CASE_INSENSITIVE_FS)) {
    throw new Error('The selected path is outside this location');
  }
  const real = await fsp.realpath(candidate);
  if (!isSameOrDescendantPath(realRoot, real, CASE_INSENSITIVE_FS)) {
    throw new Error('The selected path resolves outside this location');
  }
  const stat = await fsp.stat(real);
  if (expectedKind === 'file' ? !stat.isFile() : !stat.isDirectory()) {
    throw new Error(`The selected path is not a ${expectedKind}`);
  }
  const relative = path.relative(realRoot, real);
  if (!relative) throw new Error('The location root cannot be a relationship endpoint');
  const segments = relative.split(path.sep);
  if (segments.some((segment) => segment.toLowerCase() === '.whale')) {
    throw new Error('Whale metadata cannot be a relationship endpoint');
  }
  return { kind: expectedKind, path: segments.join('/') };
}

export async function canonicalizeSemanticRelationDraft(
  locationRoot: string,
  draft: SemanticRelationDraft,
  previous?: SemanticRelation
): Promise<SemanticRelationDraft> {
  const normalized = normalizeSemanticRelationDraft(draft, CASE_INSENSITIVE_FS);
  const canonicalize = async (
    endpoint: SemanticRelationEndpoint,
    previousEndpoint?: SemanticRelationEndpoint
  ): Promise<SemanticRelationEndpoint> => {
    if (previousEndpoint && sameSemanticEndpoint(endpoint, previousEndpoint, CASE_INSENSITIVE_FS)) return previousEndpoint;
    return endpoint.kind === 'tag' ? endpoint : semanticEntryEndpointFromPath(locationRoot, endpoint.path, endpoint.kind);
  };
  const source = await canonicalize(normalized.source, previous?.source);
  const target = await canonicalize(normalized.target, previous?.target);
  if (sameSemanticEndpoint(source, target, CASE_INSENSITIVE_FS)) throw new Error('An endpoint cannot relate to itself');
  return { ...normalized, source, target };
}

async function writeDocument(locationRoot: string, document: SemanticRelationDocument): Promise<void> {
  const target = relationsPath(locationRoot);
  assertRealMetaPath(locationRoot, target);
  const beforePublish = () => {
    beforePublishForTest?.();
    assertRealMetaPath(locationRoot, target);
  };
  const byteLength = Buffer.byteLength(JSON.stringify(document, null, 2), 'utf8');
  if (byteLength > MAX_RELATION_BYTES) {
    throw new Error(`Semantic relationship store would exceed ${MAX_RELATION_BYTES} bytes; remove or shorten relationships before saving`);
  }
  if (document.relations.length === 0) {
    // No await between the final metadata check and the single-file unlink.
    assertRealMetaPath(locationRoot, target);
    try {
      rmSync(target, { force: true });
    } catch (error) {
      console.warn('[semantic-relations] could not remove the empty store; writing an empty document:', error);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      assertRealMetaPath(locationRoot, target);
      await atomicWriteJson(target, emptyDocument(), { beforePublish });
    }
    return;
  }
  await fsp.mkdir(path.dirname(target), { recursive: true });
  assertRealMetaPath(locationRoot, target);
  await atomicWriteJson(target, document, { beforePublish });
}

/** Creates or edits one statement without replacing unrelated records. */
export async function upsertSemanticRelation(
  locationRoot: string,
  draft: SemanticRelationDraft
): Promise<SemanticRelation> {
  return withLock(locationRoot, async () => {
    // A corrupt store is never an empty merge base: saving must fail without
    // quarantining or replacing the user's only readable recovery copy.
    assertRealMetaPath(locationRoot, relationsPath(locationRoot));
    const current = { relations: await readSemanticRelations(locationRoot) };
    const index = draft.id ? current.relations.findIndex((relation) => relation.id === draft.id) : -1;
    if (draft.id && index < 0) throw new Error(`Semantic relationship not found: ${draft.id}`);
    const previous = index >= 0 ? current.relations[index] : undefined;
    const normalized = await canonicalizeSemanticRelationDraft(locationRoot, draft, previous);
    if (current.relations.some((relation, candidateIndex) => candidateIndex !== index && sameSemanticRelation(relation, normalized, CASE_INSENSITIVE_FS))) {
      throw new Error('This semantic relationship already exists');
    }
    if (index < 0 && current.relations.length >= MAX_RELATIONS) {
      throw new Error(`A location can contain at most ${MAX_RELATIONS} semantic relationships`);
    }
    const now = new Date().toISOString();
    const saved: SemanticRelation = {
      id: previous?.id ?? `rel_${randomUUID()}`,
      source: normalized.source,
      target: normalized.target,
      type: normalized.type,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    };
    const relations = [...current.relations];
    if (index >= 0) relations[index] = saved;
    else relations.push(saved);
    await writeDocument(locationRoot, { version: RELATIONS_VERSION, relations });
    return { ...saved };
  });
}

/** One locked read/merge/write for an explicit selection; unknown ids are reported, never errors. */
export async function deleteSemanticRelations(
  locationRoot: string,
  ids: string[]
): Promise<SemanticRelationBatchDeleteResult> {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_SEMANTIC_RELATION_BATCH_DELETE || ids.some((id) => typeof id !== 'string' || !id || id.length > 128)) {
    throw new Error(`Select between 1 and ${MAX_SEMANTIC_RELATION_BATCH_DELETE} valid relationship ids`);
  }
  const uniqueIds = [...new Set(ids)];
  return withLock(locationRoot, async () => {
    // A delete must not quarantine/rewrite an unreadable or corrupt document.
    // It either removes a known record from valid data or reports the error.
    assertRealMetaPath(locationRoot, relationsPath(locationRoot));
    const relations = await readSemanticRelations(locationRoot);
    const existing = new Set(relations.map((relation) => relation.id));
    const deletedIds = uniqueIds.filter((id) => existing.has(id));
    const missingIds = uniqueIds.filter((id) => !existing.has(id));
    if (deletedIds.length > 0) {
      const deleted = new Set(deletedIds);
      await writeDocument(locationRoot, {
        version: RELATIONS_VERSION,
        relations: relations.filter((relation) => !deleted.has(relation.id)),
      });
    }
    return { deletedIds, missingIds };
  });
}

/** Idempotent single delete kept for the existing bridge and row action. */
export async function deleteSemanticRelation(locationRoot: string, id: string): Promise<void> {
  if (typeof id !== 'string' || !id) throw new Error('Relationship id is required');
  await deleteSemanticRelations(locationRoot, [id]);
}
