import { useCallback, useEffect, useRef, useState } from 'react';
import type { SemanticRelation, SemanticRelationBatchDeleteResult, SemanticRelationDraft } from '-/../shared/semantic-relations';
import { ipcApi } from '-/services/ipc-api';

export type SemanticRelationsStatus = 'loading' | 'ready' | 'error';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Location-scoped CRUD with stale-response protection across navigation. */
export function useSemanticRelations(locationRoot: string | null, readOnly: boolean) {
  const [relations, setRelations] = useState<SemanticRelation[]>([]);
  const [status, setStatus] = useState<SemanticRelationsStatus>('loading');
  const [error, setError] = useState<string | null>(null);
  const [mutationCount, setMutationCount] = useState(0);
  const generation = useRef(0);
  const rootRef = useRef(locationRoot);
  rootRef.current = locationRoot;

  const reload = useCallback(async () => {
    const request = ++generation.current;
    if (!locationRoot) {
      setRelations([]);
      setStatus('ready');
      setError(null);
      return;
    }
    setStatus('loading');
    setError(null);
    try {
      const loaded = await ipcApi.readSemanticRelations(locationRoot);
      if (request !== generation.current || rootRef.current !== locationRoot) return;
      setRelations(loaded);
      setStatus('ready');
    } catch (loadError) {
      if (request !== generation.current || rootRef.current !== locationRoot) return;
      setError(errorMessage(loadError));
      setStatus('error');
    }
  }, [locationRoot]);

  useEffect(() => {
    void reload();
    return () => {
      generation.current += 1;
    };
  }, [reload]);

  useEffect(() => () => {
    rootRef.current = null;
  }, []);

  const upsert = useCallback(async (draft: SemanticRelationDraft): Promise<SemanticRelation> => {
    if (!locationRoot) throw new Error('No active location');
    if (readOnly) throw new Error('This location is read-only');
    setMutationCount((count) => count + 1);
    setError(null);
    try {
      const saved = await ipcApi.upsertSemanticRelation(locationRoot, draft);
      if (rootRef.current === locationRoot) {
        setRelations((current) => {
          const index = current.findIndex((relation) => relation.id === saved.id);
          return index < 0 ? [...current, saved] : current.map((relation, candidate) => candidate === index ? saved : relation);
        });
        setStatus('ready');
      }
      return saved;
    } catch (mutationError) {
      if (rootRef.current === locationRoot) setError(errorMessage(mutationError));
      throw mutationError;
    } finally {
      if (rootRef.current === locationRoot) setMutationCount((count) => Math.max(0, count - 1));
    }
  }, [locationRoot, readOnly]);

  const remove = useCallback(async (id: string): Promise<void> => {
    if (!locationRoot) throw new Error('No active location');
    if (readOnly) throw new Error('This location is read-only');
    setMutationCount((count) => count + 1);
    setError(null);
    try {
      await ipcApi.deleteSemanticRelation(locationRoot, id);
      if (rootRef.current === locationRoot) {
        setRelations((current) => current.filter((relation) => relation.id !== id));
        setStatus('ready');
      }
    } catch (mutationError) {
      if (rootRef.current === locationRoot) setError(errorMessage(mutationError));
      throw mutationError;
    } finally {
      if (rootRef.current === locationRoot) setMutationCount((count) => Math.max(0, count - 1));
    }
  }, [locationRoot, readOnly]);

  const removeMany = useCallback(async (ids: string[]): Promise<SemanticRelationBatchDeleteResult> => {
    if (!locationRoot) throw new Error('No active location');
    if (readOnly) throw new Error('This location is read-only');
    setMutationCount((count) => count + 1);
    setError(null);
    try {
      const result = await ipcApi.deleteSemanticRelations(locationRoot, ids);
      if (rootRef.current === locationRoot) {
        const settled = new Set([...result.deletedIds, ...result.missingIds]);
        setRelations((current) => current.filter((relation) => !settled.has(relation.id)));
        setStatus('ready');
      }
      return result;
    } catch (mutationError) {
      if (rootRef.current === locationRoot) setError(errorMessage(mutationError));
      throw mutationError;
    } finally {
      if (rootRef.current === locationRoot) setMutationCount((count) => Math.max(0, count - 1));
    }
  }, [locationRoot, readOnly]);

  return {
    relations,
    status,
    error,
    mutating: mutationCount > 0,
    reload,
    upsert,
    remove,
    removeMany,
  };
}
