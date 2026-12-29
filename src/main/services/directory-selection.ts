import { constants, promises as fs, type Dirent } from 'fs';
import path from 'path';
import { compareNames } from '../../shared/name-collator';
import type { TreeNames } from '../../shared/directory-stream';
import { MAX_DIRECTORY_ENTRIES } from '../../shared/recursive-limits';
import { isListedEntryName } from '../../shared/whale-meta';
import { isSameOrDescendantPath } from '../path-fold';

export function visibleChild(name: string, showHiddenFiles?: boolean): boolean {
  return name !== '.DS_Store' && name !== 'Thumbs.db' && name !== 'ehthumbs.db' &&
    (showHiddenFiles === undefined || isListedEntryName(name, showHiddenFiles));
}

function compare(a: Dirent, b: Dirent): number {
  if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
  return compareNames(a.name, b.name);
}

interface Selection {
  selected: Dirent[];
  total: number;
}

/** Stable prefix of the same order as a full sort, including collator ties.
 * Keep the best k and at most k new contenders. An equal or later child
 * cannot displace the previous kth item, even before the next merge. */
export function selectChildren(children: Dirent[], limit: number, hidden?: boolean): Selection {
  const selected: Dirent[] = [];
  let total = 0;
  let cutoff: Dirent | undefined;
  for (const child of children) {
    if (!visibleChild(child.name, hidden)) continue;
    total++;
    if (cutoff && compare(child, cutoff) >= 0) continue;
    selected.push(child);
    if (selected.length === limit || selected.length === 2 * limit) {
      selected.sort(compare);
      selected.length = limit;
      cutoff = selected[limit - 1];
    }
  }
  if (selected.length !== limit) {
    selected.sort(compare);
    if (selected.length > limit) selected.length = limit;
  }
  return { selected, total };
}

interface CachedSelection {
  stamp: string;
  hidden: boolean;
  expires: number;
  value: Selection;
}

// Only the desktop preview's bounded prefix. Never cache file attributes,
// link targets, sidecars, or whole unbounded parent listings.
const recent = new Map<string, CachedSelection>();
const MAX_RECENT = 3;
const LIFETIME_MS = 10000;
let generation = 0;
let notifyInvalidation: ((parent: string) => void) | undefined;

// The tree deliberately waits for the main listing to finish. Hand off
// just one bounded, single-use set of ordinary names (including hidden
// ones) to avoid a second enumeration at that point. Never retain Dirents.
interface TreeHandoff {
  dir: string;
  stamp: string;
  tree: TreeNames;
  expires: number;
}
let handoff: TreeHandoff | undefined;
let release: NodeJS.Timeout | undefined;

export function compactTree(
  prefix: string, children: Dirent[], maxChars = Infinity
): TreeNames | undefined {
  const tree: TreeNames = { prefix, names: [], directories: [] };
  let chars = 0;
  for (const child of children) {
    if (!child.isFile() && !child.isDirectory()) return undefined;
    if (!visibleChild(child.name, true)) continue;
    chars += child.name.length;
    if (chars > maxChars) return undefined;
    if (child.isDirectory()) tree.directories.push(tree.names.length);
    tree.names.push(child.name);
  }
  return tree;
}

export async function takeTree(dir: string): Promise<TreeNames | undefined> {
  const item = handoff;
  if (!item || item.dir !== dir) return undefined;
  handoff = undefined;
  clearTimeout(release);
  const start = generation;
  if (item.expires <= performance.now() || item.stamp !== await directoryStamp(dir)) return undefined;
  await fs.access(dir, constants.R_OK);
  return start === generation ? item.tree : undefined;
}

/** Mirror watcher invalidations into the desktop worker, when running. */
export function onSelectionInvalidated(notify?: (parent: string) => void): void {
  notifyInvalidation = notify;
}

export function invalidateSelection(parent: string): void {
  generation++;
  notifyInvalidation?.(parent);
  if (handoff && isSameOrDescendantPath(parent, handoff.dir)) handoff = undefined;
  for (const dir of recent.keys()) {
    if (isSameOrDescendantPath(parent, dir)) recent.delete(dir);
  }
}

async function directoryStamp(dir: string): Promise<string | undefined> {
  const s = await fs.stat(dir, { bigint: true });
  if (!s.isDirectory() || !s.ino || !s.mtimeNs || !s.ctimeNs) return undefined;
  return [s.dev, s.ino, s.mtimeNs, s.ctimeNs].join('/');
}

/** A desktop refresh always enumerates but can warm the next preview.
 * Other reads (including recursive scans with the same limit) bypass both. */
export async function directorySelection(
  dir: string, limit: number, hidden: boolean | undefined, preview: boolean | 'refresh'
): Promise<Selection> {
  const scan = async () => selectChildren(
    await fs.readdir(dir, { withFileTypes: true }), limit, hidden
  );
  if (preview === false || hidden === undefined || limit !== MAX_DIRECTORY_ENTRIES + 1 ||
      !path.isAbsolute(dir) || /^[\\/]{2}/.test(dir)) return scan();

  const start = generation;
  const stamp = await directoryStamp(dir);
  const hit = preview === true ? recent.get(dir) : undefined;
  recent.delete(dir);
  if (stamp && hit?.stamp === stamp && hit.hidden === hidden && hit.expires > performance.now()) {
    await fs.access(dir, constants.R_OK);
    if (start === generation) {
      recent.set(dir, hit);
      return hit.value;
    }
  }
  if (handoff?.dir === dir) handoff = undefined;
  const children = await fs.readdir(dir, { withFileTypes: true });
  const value = selectChildren(children, limit, hidden);
  if (stamp && value.selected.length >= 512 &&
      value.selected.every((d) => d.isFile() || d.isDirectory()) &&
      stamp === await directoryStamp(dir) && start === generation) {
    recent.set(dir, { stamp, hidden, expires: performance.now() + LIFETIME_MS, value });
    if (recent.size > MAX_RECENT) recent.delete(recent.keys().next().value!);
    if (preview === true && children.length <= 120000) {
      const tree = compactTree(path.join(dir, '_').slice(0, -1), children, 2 * 1024 * 1024);
      if (tree) {
        clearTimeout(release);
        handoff = { dir, stamp, tree, expires: performance.now() + 3000 };
        release = setTimeout(() => { handoff = undefined; }, 3000);
        release.unref();
      }
    }
  }
  return value;
}
