import path from 'node:path';
import type { AdvancedSearchPage } from '../shared/ipc-types';
import { collectionBackfillPaths } from './collection-tags';
import { request } from './index-worker-host';
import { isSafeSidecarName } from './sidecar-identity';

/** Only a page of existing hits can request repair. Never take a list of
 * paths from renderer code or attach a fresh ID to stale query metadata. */
export async function collectionPage(
  rootPath: string, continuation: boolean, query: () => Promise<AdvancedSearchPage>
): Promise<AdvancedSearchPage> {
  const page = await query();
  if (page.indexChanged) return page;
  const missing = new Map<string, string>();
  for (const entry of page.entries) {
    if (entry.identity || typeof entry.path !== 'string') continue;
    const parts = entry.path.split('/');
    if (parts.at(-1) !== entry.name || !parts.every(isSafeSidecarName)) continue;
    missing.set(path.join(rootPath, ...parts), entry.path);
  }
  if (!missing.size) return page;
  const eligible = await collectionBackfillPaths(rootPath, [...missing.keys()]);
  if (!eligible.length) return page;

  let report;
  try {
    report = await request('index:refreshPaths', {
      rootPath, paths: eligible.map((file) => missing.get(file)!), collectionOnly: true,
    });
  } catch (error) {
    // The old page is still readable. Its unverified rows remain uneditable.
    console.warn('[collection] identity backfill failed', error);
    return page;
  }
  if (report.changed && continuation) {
    return {
      entries: [], nextCursor: null, indexChanged: true, hasMore: false, repairedPageSize: page.entries.length,
    };
  }
  // Names, tags, ordering or even membership can have changed. Do not mix
  // the refreshed IDs with any values from the original page.
  const current = report.changed ? await query() : page;
  if (report.conflicts?.length) {
    const conflicts = new Set(report.conflicts);
    for (const entry of current.entries) {
      if (!entry.identity && conflicts.has(entry.path)) entry.ownershipConflict = true;
    }
  }
  return current;
}
