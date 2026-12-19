import type { WhaleLocation } from '../../shared/ipc-types';

/**
 * Pure helpers for naming the folder a Windows share points at, in terms of
 * the locations the user added (docs/22). Only for display and for opening
 * the folder picker on the right place; the main process decides what may
 * actually be shared.
 */

function normalize(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}

/** Case-folded comparison: Windows shares are a Windows feature, paths are case-insensitive there. */
function sameText(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** True when `path` is the location's folder itself or lies inside it. */
export function isInsideLocation(location: WhaleLocation, path: string): boolean {
  const root = normalize(location.path);
  const target = normalize(path);
  if (!root || !target) return false;
  return sameText(root, target) || target.toLowerCase().startsWith(`${root.toLowerCase()}/`);
}

/**
 * The location that holds `path`, or null when every location is outside it.
 * When locations are nested, the innermost (deepest) one wins.
 */
export function locationContaining(
  locations: WhaleLocation[],
  path: string
): WhaleLocation | null {
  let best: WhaleLocation | null = null;
  let bestDepth = 0;
  for (const location of locations) {
    if (!isInsideLocation(location, path)) continue;
    const depth = normalize(location.path).length;
    if (!best || depth > bestDepth) {
      best = location;
      bestDepth = depth;
    }
  }
  return best;
}

/**
 * `folder` relative to `location` as display segments: the location's name
 * followed by each subfolder, e.g. `['Home', 'Photos', 'My Pics']`. The
 * location itself is just `['Home']`. Null when `folder` is outside it.
 */
export function sharedFolderSegments(
  location: WhaleLocation,
  folder: string
): string[] | null {
  if (!isInsideLocation(location, folder)) return null;
  const root = normalize(location.path);
  const target = normalize(folder);
  const rest = sameText(root, target) ? '' : target.slice(root.length).replace(/^\//, '');
  return [location.name, ...rest.split('/').filter(Boolean)];
}
