import { useEffect, useState } from 'react';
import type { FolderVizType } from '../../domain/folderviz';
import { loadFolderVizPrefs, saveFolderVizPrefs } from './prefs';

/**
 * Per-location `vizType` persistence (plan §H.20 D): debounced save on every
 * change, hydrate when the active location changes. Returns the chart type
 * and its setter; reads are validated by `loadFolderVizPrefs`.
 *
 * `locationId` undefined (no active location) disables both persistence
 * directions and leaves the default `tree`.
 */
export function useFolderVizPrefs(
  locationId: string | undefined
): [FolderVizType, (next: FolderVizType) => void] {
  const [vizType, setVizType] = useState<FolderVizType>('tree');

  // Persist vizType + maxDepth to localStorage, keyed by locationId. The save
  // is debounced (same 200ms as the slider commit) so dragging the depth
  // slider doesn't hammer localStorage. (plan §H.20 D)
  useEffect(() => {
    if (!locationId) return;
    const t = setTimeout(() => {
      saveFolderVizPrefs(locationId, { vizType });
    }, 200);
    return () => clearTimeout(t);
  }, [locationId, vizType]);

  // Hydrate vizType + maxDepth from localStorage when the active location
  // changes. (plan §H.20 D: "切回 FolderViz 视角时,记住上次的 vizType 和
  // maxDepth"). Runs on initial mount AND on locationId change; navigating
  // within the same location (sub-directory) keeps the current values
  // because `currentLocation.id` is unchanged.
  useEffect(() => {
    if (!locationId) return;
    const prefs = loadFolderVizPrefs(locationId);
    if (prefs) {
      setVizType(prefs.vizType);
    }
    // If no saved prefs, leave the default vizType (tree). Depth now follows
    // the global `viewDepth` setting (H.24 R4).
  }, [locationId]);

  return [vizType, setVizType];
}
