import type { FolderVizType } from '../../domain/folderviz';
import { readPrefs, writePrefs } from '../../domain/perspective-prefs';

// localStorage key shape: `whale.folderViz.${locationId}` → { vizType }.
// maxDepth used to live here too; H.24 R4 moved depth to the global
// `viewDepth` setting, so only vizType is persisted per-location now.
const PREFS_KEY_PREFIX = 'whale.folderViz.';

export interface FolderVizPrefs {
  vizType: FolderVizType;
}

/** Read prefs from localStorage. Returns null on miss / parse error / bounds violation. */
export function loadFolderVizPrefs(locationId: string): FolderVizPrefs | null {
  const parsed = readPrefs<FolderVizPrefs>(PREFS_KEY_PREFIX + locationId);
  if (
    parsed &&
    typeof parsed.vizType === 'string' &&
    (parsed.vizType === 'tree' ||
      parsed.vizType === 'radial' ||
      parsed.vizType === 'treemap' ||
      parsed.vizType === 'sunburst')
  ) {
    return { vizType: parsed.vizType };
  }
  return null;
}

/** Best-effort write. Swallows quota / disabled-storage errors — prefs are
 *  convenience, not core data, and we never want a save failure to break the
 *  view. */
export function saveFolderVizPrefs(locationId: string, prefs: FolderVizPrefs): void {
  writePrefs(PREFS_KEY_PREFIX + locationId, prefs);
}
