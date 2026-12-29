import type { DirEntry } from '../../shared/ipc-types';
import { isListedEntryName, type SidecarMeta } from '../../shared/whale-meta';
import { isSameOrDescendant, pathSegments } from '-/services/path-util';
import { extractTags } from '-/services/tags';
import { geoPointFromTags } from './geo-tag';

/**
 * Shared types and constants for the recursive-entries pipeline (plan §H.24).
 *
 * `aggregateRecursiveEntries` used to be bundled with a React hook in
 * `src/renderer/hooks/useRecursiveEntries.ts`. H.24 R4 removed that hook and
 * moved the recursion into `DirectoryContentContextProvider` (single source
 * of truth — no more two data flows), leaving this pure function here so it
 * can be unit-tested without IPC / DOM mocking and reused by the context
 * provider.
 */

/**
 * Re-exported for the renderer call sites that already import it from here
 * (`DirectoryContentContextProvider`, `FileList`, this module's own test).
 * The definition lives in `src/shared/recursive-limits.ts` because the main
 * process enforces the same cap and must not import renderer code.
 */
export {
  MAX_DIRECTORY_ENTRIES,
  MAX_RECURSIVE_ENTRIES,
} from '../../shared/recursive-limits';

/** Apply hidden-file semantics to the complete relative path, not just the
 * basename. Otherwise a hidden directory is removed while its descendants
 * survive as orphan rows / synthetic chart nodes. `.whale` is dropped under
 * either setting (`isListedEntryName`); the main-process scan skips it too,
 * this keeps the invariant true for whatever the scan returns. */
export function filterRecursiveEntries(
  entries: readonly DirEntry[],
  rootPath: string,
  showHiddenFiles: boolean
): DirEntry[] {
  const rootSegmentCount = pathSegments(rootPath).length;
  return entries.filter((entry) => {
    if (!isSameOrDescendant(rootPath, entry.path)) return false;
    return pathSegments(entry.path)
      .slice(rootSegmentCount)
      .every((segment) => isListedEntryName(segment, showHiddenFiles));
  });
}

export interface AggregatedRecursiveEntries {
  /** Files AND directories from the recursive scan, in scan order. */
  entries: DirEntry[];
  /** Per-entry merged (filename → sidecar) tags, keyed by full path (R1). */
  tagsByName: Map<string, string[]>;
  /** Per-entry GPS coordinates, keyed by full path (R1); `null` = known to have none. */
  geoByName: Map<string, { lat: number; lng: number } | null>;
}

/**
 * Pure aggregation: given the flat entry list from `listDirectoryRecursive`
 * and a path → sidecar map, build the `tagsByName` / `geoByName` projections
 * and return them alongside the entries. Files AND directories are kept — a
 * previous version of this hook dropped directories here, which made the
 * MapiqueView's right-side tray show only files at depth > 1 and prevented
 * users from navigating into a subdirectory from within the map view.
 *
 * Keys are FULL file paths, not basenames (R1). Two same-named files in
 * different subdirs (e.g. `a/notes.md` and `b/notes.md`) therefore get
 * independent tag / geo projections, instead of clobbering each other the
 * way the legacy name-keyed aggregation did.
 *
 * Safe to import from non-React code (the directory provider + the unit
 * tests both rely on this).
 */
export function aggregateRecursiveEntries(
  visible: readonly DirEntry[],
  sidecarsByEntry: ReadonlyMap<string, SidecarMeta | undefined>
): AggregatedRecursiveEntries {
  const { tagsByName, geoByName } = projectDirectory(visible, sidecarsByEntry);
  return { entries: visible.slice(), tagsByName, geoByName };
}

/** Projections depend on the ordered names and sidecars only. File
 * attributes (including pending rows) never enter this cacheable result. */
export function projectDirectory(
  entries: readonly DirEntry[],
  sidecars: ReadonlyMap<string, SidecarMeta | undefined>
) {
  const tagsByName = new Map<string, string[]>();
  const descByName = new Map<string, string>();
  const geoByName = new Map<string, { lat: number; lng: number } | null>();
  for (const e of entries) {
    const sc = sidecars.get(e.path);
    const sideTags = sc?.tags;
    const fromName = e.name.includes('[') ? extractTags(e.name) : [];
    if (sideTags?.length) {
      tagsByName.set(e.path, [...new Set(fromName.length ? fromName.concat(sideTags) : sideTags)]);
    } else if (fromName.length) tagsByName.set(e.path, fromName);
    if (sc?.description) descByName.set(e.path, sc.description);
    geoByName.set(e.path, sideTags ? geoPointFromTags(sideTags) : null);
  }
  return { tagsByName, descByName, geoByName };
}
