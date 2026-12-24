/** User-authored statements, independent from inferred tag co-occurrence. */
export const SEMANTIC_RELATION_TYPES = [
  'related',
  'broader',
  'part-of',
  'depends-on',
  'references',
] as const;

export type SemanticRelationType = typeof SEMANTIC_RELATION_TYPES[number];
export type SemanticPathKind = 'file' | 'directory';

export type SemanticRelationEndpoint =
  | { kind: 'tag'; tag: string }
  | { kind: SemanticPathKind; path: string };

export interface SemanticRelation {
  id: string;
  source: SemanticRelationEndpoint;
  target: SemanticRelationEndpoint;
  type: SemanticRelationType;
  createdAt: string;
  updatedAt: string;
}

export interface SemanticRelationDraft {
  /** Present for an edit; omitted when creating a relationship. */
  id?: string;
  source: SemanticRelationEndpoint;
  target: SemanticRelationEndpoint;
  type: SemanticRelationType;
}

export interface SemanticRelationDocument {
  version: 2;
  relations: SemanticRelation[];
}

export const MAX_SEMANTIC_RELATION_BATCH_DELETE = 5000;

export interface SemanticRelationBatchDeleteResult {
  deletedIds: string[];
  missingIds: string[];
}

export type SemanticPathStatus = 'file' | 'directory' | 'missing' | 'outside' | 'unknown';

export interface SemanticPathInspection {
  path: string;
  status: SemanticPathStatus;
}

interface LegacySemanticRelation {
  id: string;
  sourceTag: string;
  targetTag: string;
  type: SemanticRelationType;
  createdAt: string;
  updatedAt: string;
}

export function isSemanticRelationType(value: unknown): value is SemanticRelationType {
  return typeof value === 'string' && (SEMANTIC_RELATION_TYPES as readonly string[]).includes(value);
}

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function normalizeText(value: unknown, maximum: number, label: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > maximum) throw new Error(`${label} must contain 1–${maximum} characters`);
  if (hasControlCharacters(text)) throw new Error(`${label} cannot contain control characters`);
  return text;
}

function normalizeSemanticPath(value: unknown): string {
  const text = normalizeText(value, 4096, 'Relationship paths');
  if (/^[A-Za-z]:/.test(text) || text.startsWith('/') || text.startsWith('\\')) {
    throw new Error('Relationship paths must be relative to the location');
  }
  const normalized = text.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/$/, '');
  const segments = normalized.split('/');
  if (!normalized || segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new Error('Relationship paths cannot contain empty, current, or parent segments');
  }
  if (segments.some((segment) => segment.toLowerCase() === '.whale')) {
    throw new Error('Relationship paths cannot address Whale metadata');
  }
  return normalized;
}

export function normalizeSemanticEndpoint(input: SemanticRelationEndpoint): SemanticRelationEndpoint {
  if (!input || typeof input !== 'object') throw new Error('A relationship endpoint is required');
  if (input.kind === 'tag') return { kind: 'tag', tag: normalizeText(input.tag, 512, 'Relationship tags') };
  if (input.kind === 'file' || input.kind === 'directory') {
    return { kind: input.kind, path: normalizeSemanticPath(input.path) };
  }
  throw new Error('Unknown relationship endpoint kind');
}

export function sameSemanticEndpoint(
  left: SemanticRelationEndpoint,
  right: SemanticRelationEndpoint,
  caseInsensitive = false
): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'tag' && right.kind === 'tag') return left.tag === right.tag;
  if (left.kind !== 'tag' && right.kind !== 'tag') {
    const a = caseInsensitive ? left.path.toLowerCase() : left.path;
    const b = caseInsensitive ? right.path.toLowerCase() : right.path;
    return a === b;
  }
  return false;
}

/** Runtime boundary for IPC and JSON input. Returns trimmed, canonical fields. */
export function normalizeSemanticRelationDraft(
  input: SemanticRelationDraft,
  caseInsensitive = false
): SemanticRelationDraft {
  if (!input || typeof input !== 'object') throw new Error('A semantic relationship is required');
  const source = normalizeSemanticEndpoint(input.source);
  const target = normalizeSemanticEndpoint(input.target);
  if (sameSemanticEndpoint(source, target, caseInsensitive)) throw new Error('An endpoint cannot relate to itself');
  if (!isSemanticRelationType(input.type)) throw new Error('Unknown semantic relationship type');
  if (input.id !== undefined && (typeof input.id !== 'string' || !input.id.trim() || input.id.length > 128)) {
    throw new Error('Relationship id must be a non-empty string');
  }
  return { ...(input.id ? { id: input.id } : {}), source, target, type: input.type };
}

function validRecordIdentity(value: unknown): value is { id: string; createdAt: string; updatedAt: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as { id?: unknown; createdAt?: unknown; updatedAt?: unknown };
  return typeof record.id === 'string' && record.id.length > 0 && record.id.length <= 128 &&
    typeof record.createdAt === 'string' && record.createdAt.length > 0 &&
    typeof record.updatedAt === 'string' && record.updatedAt.length > 0;
}

export function isSemanticRelation(value: unknown): value is SemanticRelation {
  if (!validRecordIdentity(value)) return false;
  try {
    normalizeSemanticRelationDraft(value as unknown as SemanticRelationDraft);
    return true;
  } catch {
    return false;
  }
}

function isLegacySemanticRelation(value: unknown): value is LegacySemanticRelation {
  if (!validRecordIdentity(value)) return false;
  const legacy = value as Partial<LegacySemanticRelation>;
  try {
    normalizeSemanticRelationDraft({
      source: { kind: 'tag', tag: legacy.sourceTag as string },
      target: { kind: 'tag', tag: legacy.targetTag as string },
      type: legacy.type as SemanticRelationType,
    });
    return true;
  } catch {
    return false;
  }
}

/** Accept v1 tag-only documents without writing during read; callers merge as v2. */
export function normalizeSemanticRelationDocument(value: unknown): SemanticRelationDocument | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const document = value as { version?: unknown; relations?: unknown };
  if ((document.version !== 1 && document.version !== 2) || !Array.isArray(document.relations)) return null;
  const relations: SemanticRelation[] = [];
  for (const candidate of document.relations) {
    if (document.version === 2) {
      if (!isSemanticRelation(candidate)) return null;
      relations.push({ ...candidate, source: { ...candidate.source }, target: { ...candidate.target } });
    } else {
      if (!isLegacySemanticRelation(candidate)) return null;
      relations.push({
        id: candidate.id,
        source: { kind: 'tag', tag: candidate.sourceTag.trim() },
        target: { kind: 'tag', tag: candidate.targetTag.trim() },
        type: candidate.type,
        createdAt: candidate.createdAt,
        updatedAt: candidate.updatedAt,
      });
    }
  }
  if (new Set(relations.map((relation) => relation.id)).size !== relations.length) return null;
  return { version: 2, relations };
}

/** Exact duplicates are noise; a symmetric `related` inverse is the same statement. */
export function sameSemanticRelation(
  left: SemanticRelationDraft,
  right: SemanticRelationDraft,
  caseInsensitive = false
): boolean {
  if (left.type !== right.type) return false;
  const sameDirection = sameSemanticEndpoint(left.source, right.source, caseInsensitive) &&
    sameSemanticEndpoint(left.target, right.target, caseInsensitive);
  return sameDirection || (
    left.type === 'related' && sameSemanticEndpoint(left.source, right.target, caseInsensitive) &&
    sameSemanticEndpoint(left.target, right.source, caseInsensitive)
  );
}
