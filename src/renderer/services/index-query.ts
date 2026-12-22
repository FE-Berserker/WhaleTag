import type { IndexEntry, WhaleApi } from '../../shared/ipc-types';
import type { SearchQuery } from '../../shared/search-query';

export type ExistingIndexQueryApi = Pick<
  WhaleApi,
  'indexStatus' | 'advancedIndex' | 'buildLocationIndex'
>;

/**
 * Query the reminder index without rebuilding it on every startup. Preserve
 * first-use behavior: a missing index is built once so reminders also work in
 * a new location.
 */
export async function queryExistingIndex(
  rootPath: string,
  query: SearchQuery,
  api: ExistingIndexQueryApi
): Promise<IndexEntry[]> {
  const status = await api.indexStatus(rootPath);
  if (!status.exists) await api.buildLocationIndex(rootPath);
  return api.advancedIndex(rootPath, query);
}
