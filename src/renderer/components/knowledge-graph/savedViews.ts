import type { SemanticPathDirection } from '-/domain/semantic-exploration';
import type { KnowledgeNetwork, KnowledgeNetworkNode, KnowledgeNetworkOptions } from '-/domain/knowledge-network';
import { isSameOrDescendant } from '-/services/path-util';
import { FILTERABLE_CATEGORIES } from '-/domain/perspective-prefs';
import { normalizeSemanticEndpoint, sameSemanticEndpoint, type SemanticRelationEndpoint } from '-/../shared/semantic-relations';
import { normalizeNetworkPrefs, type NetworkPrefs } from './networkViewState';

export const MAX_SAVED_KNOWLEDGE_GRAPH_VIEWS = 20;
export const MAX_SAVED_VIEW_NAME_LENGTH = 80;
export const MAX_SAVED_VIEWS_BYTES = 256 * 1024;
export type KnowledgeGraphNodeRef = SemanticRelationEndpoint;

export interface SavedKnowledgeGraphPath {
  source: KnowledgeGraphNodeRef;
  target: KnowledgeGraphNodeRef;
  direction: SemanticPathDirection;
}

export interface KnowledgeGraphViewSnapshot {
  prefs: NetworkPrefs;
  focusNode: KnowledgeGraphNodeRef | null;
  path: SavedKnowledgeGraphPath | null;
  expandedTag: string | null;
}

export interface SavedKnowledgeGraphView extends KnowledgeGraphViewSnapshot {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}

export function savedKnowledgeGraphViewNameKey(name: string): string {
  return name.trim().normalize('NFKC').toLocaleLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validId(value: unknown, maxLength = 128): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;
}

function validTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function normalizePath(value: unknown): SavedKnowledgeGraphPath | null {
  if (!isRecord(value)) return null;
  if (value.direction !== 'directed' && value.direction !== 'undirected') return null;
  try {
    return {
      source: normalizeSemanticEndpoint(value.source as SemanticRelationEndpoint),
      target: normalizeSemanticEndpoint(value.target as SemanticRelationEndpoint),
      direction: value.direction,
    };
  } catch { return null; }
}

function normalizeTag(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const endpoint = normalizeSemanticEndpoint({ kind: 'tag', tag: value });
    return endpoint.kind === 'tag' ? endpoint.tag : null;
  } catch { return null; }
}

/** Local preferences are untrusted input: discard malformed entries and cap storage. */
export function normalizeSavedKnowledgeGraphViews(value: unknown): SavedKnowledgeGraphView[] {
  const entries = Array.isArray(value) ? value : isRecord(value) && value.version === 1 && Array.isArray(value.views) ? value.views : null;
  if (!entries) return [];
  const result: SavedKnowledgeGraphView[] = [];
  const ids = new Set<string>();
  for (const candidate of entries) {
    if (!isRecord(candidate) || !validId(candidate.id) || ids.has(candidate.id)) continue;
    const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
    if (!name || name.length > MAX_SAVED_VIEW_NAME_LENGTH || !validTime(candidate.createdAt) || !validTime(candidate.updatedAt)) continue;
    if (!isRecord(candidate.prefs)) continue;
    let focusNode: KnowledgeGraphNodeRef | null = null;
    try { focusNode = candidate.focusNode ? normalizeSemanticEndpoint(candidate.focusNode as SemanticRelationEndpoint) : null; } catch { /* invalid focus is not persisted */ }
    const expandedTag = normalizeTag(candidate.expandedTag);
    result.push({
      id: candidate.id,
      name,
      createdAt: candidate.createdAt,
      updatedAt: candidate.updatedAt,
      prefs: normalizeNetworkPrefs(candidate.prefs),
      focusNode,
      path: normalizePath(candidate.path),
      expandedTag,
    });
    ids.add(candidate.id);
    if (result.length >= MAX_SAVED_KNOWLEDGE_GRAPH_VIEWS) break;
  }
  return result;
}

export function serializeSavedKnowledgeGraphViews(views: SavedKnowledgeGraphView[]): string {
  const text = JSON.stringify({ version: 1, views });
  if (savedKnowledgeGraphViewsSize(views) > MAX_SAVED_VIEWS_BYTES) throw new Error('Saved views exceed 256 KiB');
  return text;
}

function savedKnowledgeGraphViewsSize(views: SavedKnowledgeGraphView[]): number {
  return new TextEncoder().encode(JSON.stringify({ version: 1, views })).byteLength;
}

export function parseSavedKnowledgeGraphViewsImport(text: string): { views: SavedKnowledgeGraphView[]; skipped: number } {
  if (new TextEncoder().encode(text).byteLength > MAX_SAVED_VIEWS_BYTES) throw new Error('Saved views import exceeds 256 KiB');
  let document: unknown;
  try { document = JSON.parse(text); } catch { throw new Error('Invalid saved views JSON'); }
  if (!isRecord(document) || document.version !== 1 || !Array.isArray(document.views)) {
    throw new Error('Unsupported saved views document');
  }
  const views = normalizeSavedKnowledgeGraphViews(document.views);
  const skipped = document.views.length - views.length;
  return { views, skipped };
}

export function savedKnowledgeGraphViewsKey(locationId: string | undefined): string {
  return `whale.kg.network.views.${locationId ?? 'default'}`;
}

export function knowledgeGraphNodeRef(node: KnowledgeNetworkNode, locationRoot?: string): KnowledgeGraphNodeRef | null {
  try {
    if (node.kind === 'tag') return normalizeSemanticEndpoint({ kind: 'tag', tag: node.tag ?? node.label });
    let relativePath = node.relativePath;
    if (!relativePath && node.path && locationRoot && isSameOrDescendant(locationRoot, node.path)) {
      relativePath = node.path.slice(locationRoot.length).replace(/^[\\/]+/, '');
    }
    return relativePath ? normalizeSemanticEndpoint({ kind: node.kind, path: relativePath }) : null;
  } catch { return null; }
}

export function resolveKnowledgeGraphNodeRef(ref: KnowledgeGraphNodeRef, network: KnowledgeNetwork, locationRoot?: string): string | null {
  for (const node of network.nodes) {
    const candidate = knowledgeGraphNodeRef(node, locationRoot);
    if (candidate && sameSemanticEndpoint(candidate, ref)) return node.id;
  }
  return null;
}

export function knowledgeGraphCooccurrenceOptions(prefs: Pick<NetworkPrefs, 'shown' | 'minWeight' | 'maxTags'>, expandedTag: string | null): KnowledgeNetworkOptions {
  return {
    exclude: FILTERABLE_CATEGORIES.filter((category) => !prefs.shown.includes(category)),
    minWeight: prefs.minWeight,
    maxTags: prefs.maxTags,
    maxEdgesPerTag: prefs.maxTags === 0 || prefs.maxTags >= 80 ? 8 : 0,
    expandedTag,
  };
}

export function createSavedKnowledgeGraphView(
  name: string,
  snapshot: KnowledgeGraphViewSnapshot,
  id: string,
  now: number
): SavedKnowledgeGraphView {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Saved view name is empty');
  if (trimmed.length > MAX_SAVED_VIEW_NAME_LENGTH) throw new Error('Saved view name is too long');
  if (!validId(id) || !validTime(now)) throw new Error('Invalid saved view identity');
  return { id, name: trimmed, createdAt: now, updatedAt: now, ...snapshot };
}

export function updateSavedKnowledgeGraphView(
  view: SavedKnowledgeGraphView,
  snapshot: KnowledgeGraphViewSnapshot,
  now: number
): SavedKnowledgeGraphView {
  if (!validTime(now)) throw new Error('Invalid saved view timestamp');
  return { ...view, ...snapshot, updatedAt: now };
}

export function uniqueSavedKnowledgeGraphViewName(base: string, existingNames: Set<string>): string {
  const normalizedBase = base.trim() || 'Imported view';
  if (!existingNames.has(savedKnowledgeGraphViewNameKey(normalizedBase))) return normalizedBase;
  for (let index = 2; index < 1000; index += 1) {
    const suffix = ` (${index})`;
    let prefix = '';
    let units = 0;
    for (const character of normalizedBase) {
      if (units + character.length > MAX_SAVED_VIEW_NAME_LENGTH - suffix.length) break;
      prefix += character;
      units += character.length;
    }
    const candidate = `${prefix}${suffix}`;
    if (!existingNames.has(savedKnowledgeGraphViewNameKey(candidate))) return candidate;
  }
  throw new Error('No unique saved view name is available');
}

export function mergeImportedKnowledgeGraphViews(
  existing: SavedKnowledgeGraphView[],
  imported: SavedKnowledgeGraphView[],
  ids: string[]
): { views: SavedKnowledgeGraphView[]; imported: number; renamed: number; skipped: number } {
  if (ids.length < imported.length || ids.some((id) => !validId(id))) throw new Error('Not enough import identities');
  const views = [...existing];
  const names = new Set(existing.map((view) => savedKnowledgeGraphViewNameKey(view.name)));
  const usedIds = new Set(existing.map((view) => view.id));
  let importedCount = 0;
  let renamed = 0;
  for (let index = 0; index < imported.length && views.length < MAX_SAVED_KNOWLEDGE_GRAPH_VIEWS; index += 1) {
    const id = ids[index]!;
    if (usedIds.has(id)) throw new Error('Duplicate import identity');
    const name = uniqueSavedKnowledgeGraphViewName(imported[index]!.name, names);
    views.push({ ...imported[index]!, id, name });
    if (savedKnowledgeGraphViewsSize(views) > MAX_SAVED_VIEWS_BYTES) {
      views.pop();
      continue;
    }
    if (name !== imported[index]!.name) renamed += 1;
    names.add(savedKnowledgeGraphViewNameKey(name));
    usedIds.add(id);
    importedCount += 1;
  }
  return { views, imported: importedCount, renamed, skipped: imported.length - importedCount };
}
