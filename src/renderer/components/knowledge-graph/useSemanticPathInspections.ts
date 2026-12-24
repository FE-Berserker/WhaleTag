import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SemanticPathInspection, SemanticRelation } from '-/../shared/semantic-relations';
import { ipcApi } from '-/services/ipc-api';

const EMPTY_INSPECTIONS: SemanticPathInspection[] = [];
const INSPECTION_REQUEST_BATCH = 2000;

interface InspectionResult {
  key: string;
  items: SemanticPathInspection[];
}

/** Inspect every authored path in bounded IPC batches without reusing another location's results. */
export function useSemanticPathInspections(
  locationRoot: string | null,
  relations: readonly SemanticRelation[],
  refreshKey: unknown
) {
  const paths = useMemo(() => {
    const result = new Set<string>();
    for (const relation of relations) {
      for (const endpoint of [relation.source, relation.target]) {
        if (endpoint.kind !== 'tag') result.add(endpoint.path);
      }
    }
    return [...result];
  }, [relations]);
  const requestKey = useMemo(() => `${locationRoot ?? ''}\u0000${paths.join('\u0000')}`, [locationRoot, paths]);
  const [result, setResult] = useState<InspectionResult>({ key: '', items: [] });
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [reloadEpoch, setReloadEpoch] = useState(0);
  const generation = useRef(0);
  const reload = useCallback(() => setReloadEpoch((value) => value + 1), []);
  const inspections = result.key === requestKey ? result.items : EMPTY_INSPECTIONS;
  const error = failure?.key === requestKey ? failure.message : null;

  useEffect(() => {
    const request = ++generation.current;
    setFailure(null);
    if (!locationRoot || paths.length === 0) {
      setResult((current) => current.key === requestKey && current.items.length === 0
        ? current
        : { key: requestKey, items: [] });
      return;
    }
    void (async () => {
      const loaded: SemanticPathInspection[] = [];
      for (let offset = 0; offset < paths.length; offset += INSPECTION_REQUEST_BATCH) {
        const batch = await ipcApi.inspectSemanticRelationPaths(locationRoot, paths.slice(offset, offset + INSPECTION_REQUEST_BATCH));
        if (request !== generation.current) return;
        loaded.push(...batch);
      }
      if (request !== generation.current) return;
      setResult({ key: requestKey, items: loaded });
    })().catch((inspectionError: unknown) => {
      if (request !== generation.current) return;
      setResult({ key: requestKey, items: [] });
      setFailure({
        key: requestKey,
        message: inspectionError instanceof Error ? inspectionError.message : String(inspectionError),
      });
    });
    return () => { generation.current += 1; };
  }, [locationRoot, paths, requestKey, refreshKey, reloadEpoch]);

  return { inspections, error, reload };
}
