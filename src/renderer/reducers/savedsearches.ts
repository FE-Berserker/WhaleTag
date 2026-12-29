import type { AnyAction } from 'redux';
import type { AdvancedSearchSort } from '../../shared/ipc-types';
import {
  pendingCount, validRecovery, type CollectionBatch, type CollectionRecovery,
} from '../domain/collection-recovery';
import { REMOVE_LOCATION, UPDATE_LOCATION } from './locations';
import { isQueryEmpty, type SearchQuery } from '-/services/search-filter';

/**
 * A named, persisted advanced-search query the user can re-run later. The query
 * is location-independent (it filters whatever index is loaded), so saved
 * searches apply across all locations.
 */
export interface SavedSearch {
  id: string;
  name: string;
  query: SearchQuery;
}

/** A pinned query has one explicit source. Neither a new location with the
 *  same path nor a new path on an existing location is an implicit relink. */
export interface SmartCollection extends SavedSearch {
  locationId: string;
  rootPath: string;
  viewMode: 'list' | 'gallery';
  sort: AdvancedSearchSort;
}

export interface SavedSearchesState {
  items: SavedSearch[];
  /** Absent on profiles created before collections. */
  collections?: SmartCollection[];
  /** Only unresolved operations, separate from reusable query definitions. */
  collectionRecovery?: CollectionRecovery[];
}

const initialState: SavedSearchesState = { items: [] };

export const ADD_SAVED_SEARCH = 'savedsearches/ADD';
export const REMOVE_SAVED_SEARCH = 'savedsearches/REMOVE';
export const ADD_SMART_COLLECTION = 'savedsearches/ADD_COLLECTION';
export const REMOVE_SMART_COLLECTION = 'savedsearches/REMOVE_COLLECTION';
export const RELINK_SMART_COLLECTION = 'savedsearches/RELINK_COLLECTION';
const SET_COLLECTION_DISPLAY = 'savedsearches/SET_COLLECTION_DISPLAY';
const SET_COLLECTION_RECOVERY = 'savedsearches/SET_COLLECTION_RECOVERY';

interface AddSavedSearchAction extends AnyAction {
  type: typeof ADD_SAVED_SEARCH;
  payload: SavedSearch;
}
interface RemoveSavedSearchAction extends AnyAction {
  type: typeof REMOVE_SAVED_SEARCH;
  payload: string; // id
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `ss_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

export function addSavedSearch(
  name: string,
  query: SearchQuery
): AddSavedSearchAction {
  return {
    type: ADD_SAVED_SEARCH,
    payload: { id: newId(), name: name.trim(), query },
  };
}
export function removeSavedSearch(id: string): RemoveSavedSearchAction {
  return { type: REMOVE_SAVED_SEARCH, payload: id };
}

export function addSmartCollection(input: Omit<SmartCollection, 'id'>) {
  return { type: ADD_SMART_COLLECTION, payload: { ...input, id: newId() } } as const;
}

export function removeSmartCollection(id: string) {
  return { type: REMOVE_SMART_COLLECTION, payload: id } as const;
}

export function relinkSmartCollection(id: string, locationId: string, rootPath: string) {
  return { type: RELINK_SMART_COLLECTION, payload: { id, locationId, rootPath } } as const;
}

export function setCollectionDisplay(
  id: string, preference: { viewMode: SmartCollection['viewMode'] } | { sort: AdvancedSearchSort }
) {
  return { type: SET_COLLECTION_DISPLAY, payload: { id, preference } } as const;
}

export function setCollectionRecovery(collection: SmartCollection, batch: CollectionBatch | null) {
  const { id, locationId, rootPath } = collection;
  const record: CollectionRecovery | null = batch && pendingCount(batch) ? {
    version: 1, collectionId: id, locationId, rootPath, saved: batch.saved,
    ...(batch.operationId && { operationId: batch.operationId }),
    ...(batch.proofs?.length && {
      proofs: batch.proofs.map(({ filePath, identity, operationId }) => ({ filePath, identity, operationId })),
    }),
    add: batch.failures.length ? [...batch.add] : [],
    remove: batch.failures.length ? [...batch.remove] : [],
    failures: batch.failures.map(({ filePath, identity, size, mtime, isDir, tags, error }) =>
      ({ filePath, identity, size, mtime, isDir, tags: [...tags], error })),
    indexErrors: batch.indexErrors.map(({ filePath, error }) => ({ filePath, error })),
    uncertain: [...batch.uncertain],
  } : null;
  return { type: SET_COLLECTION_RECOVERY, payload: { id, locationId, rootPath, record } } as const;
}

export function isCollectionBound(
  collection: SmartCollection,
  location: { id: string; path: string } | null | undefined
): boolean {
  return !!location && collection.locationId === location.id && collection.rootPath === location.path;
}

function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim();
}

export function isPinnableQuery(q: SearchQuery): boolean {
  return !!q && typeof q.text === 'string' &&
    (q.tagMatch === 'all' || q.tagMatch === 'any') &&
    ['any', 'files', 'folders'].includes(q.type) &&
    [q.tags, q.excludeTags, q.extensions].every((a) => Array.isArray(a) && a.every(nonBlank)) &&
    [q.sizeMinBytes, q.sizeMaxBytes, q.modifiedAfter, q.modifiedBefore]
      .every((n) => n === null || Number.isSafeInteger(n)) &&
    !isQueryEmpty(q);
}

function validCollection(value: SmartCollection): boolean {
  if (!value || !nonBlank(value.id) || !nonBlank(value.name) ||
      !nonBlank(value.locationId) || !nonBlank(value.rootPath)) return false;
  const { viewMode, sort, query } = value;
  return (viewMode === 'list' || viewMode === 'gallery') &&
    !!sort && ['name', 'size', 'modified', 'extension'].includes(sort.key) &&
    (sort.dir === 'asc' || sort.dir === 'desc') && isPinnableQuery(query);
}

// Validate each persisted array once. Never repair a broken query by
// replacing its filters with defaults, which could broaden its scope.
const emptyCollections: SmartCollection[] = [];
const checked = new WeakMap<SmartCollection[], SmartCollection[]>();
function collectionsOf(state?: SavedSearchesState): SmartCollection[] {
  const raw = state?.collections;
  if (!Array.isArray(raw)) return emptyCollections;
  const cached = checked.get(raw);
  if (cached) return cached;
  const ids = new Set<string>();
  const valid = raw.filter((collection) => {
    if (!validCollection(collection) || ids.has(collection.id)) return false;
    ids.add(collection.id);
    return true;
  });
  const result = valid.length === raw.length ? raw : valid;
  checked.set(raw, result);
  return result;
}

export function selectSmartCollections(
  state: { savedsearches?: SavedSearchesState }
): readonly SmartCollection[] {
  return collectionsOf(state.savedsearches);
}

const noRecovery: CollectionRecovery[] = [];
const validated = new WeakMap<CollectionRecovery[], CollectionRecovery[]>();
function recordsOf(state?: SavedSearchesState): CollectionRecovery[] {
  const raw = state?.collectionRecovery;
  if (!Array.isArray(raw)) return noRecovery;
  const cached = validated.get(raw);
  if (cached) return cached;
  const ids = new Set<string>();
  const duplicates = new Set<string>();
  const valid = raw.filter((item) => {
    if (!validRecovery(item)) return false;
    if (ids.has(item.collectionId)) duplicates.add(item.collectionId);
    ids.add(item.collectionId);
    return true;
  }).filter((item) => !duplicates.has(item.collectionId));
  validated.set(raw, valid);
  return valid;
}

export function selectCollectionRecovery(
  state: { savedsearches?: SavedSearchesState }, collection: SmartCollection
): CollectionRecovery | undefined {
  return recordsOf(state.savedsearches).find((item) => item.collectionId === collection.id &&
    item.locationId === collection.locationId && item.rootPath === collection.rootPath);
}

function forgetRecovery(state: SavedSearchesState, remove: (item: CollectionRecovery) => boolean) {
  const existing = recordsOf(state);
  const remaining = existing.filter((item) => !remove(item));
  if (remaining.length === existing.length) return state;
  return { ...state, collectionRecovery: remaining };
}

/** Keep only the definition. A UI object may also carry hits, a page cursor
 *  or a live location, none of which belongs in the persisted collection. */
function snapshot({ id, name, locationId, rootPath, viewMode, sort, query }: SmartCollection): SmartCollection {
  return {
    id, name: name.trim(), locationId, rootPath, viewMode,
    sort: { key: sort.key, dir: sort.dir },
    query: {
      text: query.text, type: query.type, tagMatch: query.tagMatch,
      tags: [...query.tags], excludeTags: [...query.excludeTags], extensions: [...query.extensions],
      sizeMinBytes: query.sizeMinBytes, sizeMaxBytes: query.sizeMaxBytes,
      modifiedAfter: query.modifiedAfter, modifiedBefore: query.modifiedBefore,
    },
  };
}

export default function savedSearchesReducer(
  state = initialState,
  action: AddSavedSearchAction | RemoveSavedSearchAction | AnyAction
): SavedSearchesState {
  // Migrate persisted state from before this slice existed.
  const base: SavedSearchesState =
    state && Array.isArray(state.items) ? state : { items: [], collections: collectionsOf(state) };

  switch (action.type) {
    case REMOVE_LOCATION:
      return forgetRecovery(base, (item) => item.locationId === action.payload);
    case UPDATE_LOCATION:
      return forgetRecovery(base, (item) => item.locationId === action.payload.id &&
        action.payload.patch.path !== undefined && action.payload.patch.path !== item.rootPath);
    case SET_COLLECTION_RECOVERY: {
      const { id, locationId, rootPath, record } = (action as ReturnType<typeof setCollectionRecovery>).payload;
      const current = collectionsOf(base).find((item) => item.id === id);
      if (!current || current.locationId !== locationId || current.rootPath !== rootPath) return base;
      if (!record) return forgetRecovery(base, (item) => item.collectionId === id);
      if (!validRecovery(record)) return base;
      return { ...base, collectionRecovery: [
        ...recordsOf(base).filter((item) => item.collectionId !== id), record,
      ] };
    }
    case ADD_SAVED_SEARCH:
      return {
        ...base,
        items: [...base.items, (action as AddSavedSearchAction).payload],
      };
    case REMOVE_SAVED_SEARCH: {
      const id = (action as RemoveSavedSearchAction).payload;
      return { ...base, items: base.items.filter((s) => s.id !== id) };
    }
    case ADD_SMART_COLLECTION: {
      const collection = action.payload as SmartCollection;
      const collections = collectionsOf(base);
      if (!validCollection(collection) || collections.some((c) => c.id === collection.id)) return base;
      return { ...base, collections: [...collections, snapshot(collection)] };
    }
    case REMOVE_SMART_COLLECTION: {
      const collections = collectionsOf(base);
      const remaining = collections.filter((c) => c.id !== action.payload);
      return remaining.length === collections.length ? base : {
        ...forgetRecovery(base, (item) => item.collectionId === action.payload), collections: remaining,
      };
    }
    case SET_COLLECTION_DISPLAY: {
      const { id, preference } = (action as ReturnType<typeof setCollectionDisplay>).payload;
      const collections = collectionsOf(base);
      const current = collections.find((c) => c.id === id);
      if (!current) return base;
      const next = 'viewMode' in preference
        ? { ...current, viewMode: preference.viewMode }
        : { ...current, sort: { key: preference.sort.key, dir: preference.sort.dir } };
      if (!validCollection(next) || (next.viewMode === current.viewMode &&
          next.sort.key === current.sort.key && next.sort.dir === current.sort.dir)) return base;
      return {
        ...base, collections: collections.map((c) => c === current ? next : c),
      };
    }
    case RELINK_SMART_COLLECTION: {
      const { id, locationId, rootPath } = (action as ReturnType<typeof relinkSmartCollection>).payload;
      if (!nonBlank(locationId) || !nonBlank(rootPath)) return base;
      const collections = collectionsOf(base);
      const target = collections.find((c) => c.id === id);
      if (!target || isCollectionBound(target, { id: locationId, path: rootPath })) return base;
      return {
        ...forgetRecovery(base, (item) => item.collectionId === id),
        collections: collections.map((c) => c === target ? { ...c, locationId, rootPath } : c),
      };
    }
    default:
      return base;
  }
}
