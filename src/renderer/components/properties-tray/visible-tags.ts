import type { DirEntry } from '../../../shared/ipc-types';

  // Tags shown in the chip row:
  //  - single selection: every tag of that file
  //  - multi-select: only tags shared by every selected file (the bulk edit
  //    surface; per-file-only tags aren't a meaningful common denominator)
export function commonTagsOf(
  entries: DirEntry[],
  tagsByName: Map<string, string[]>
): string[] {
  if (entries.length === 0) return [];
  const tagSets = entries.map((e) => new Set(tagsByName.get(e.path) ?? []));
  return Array.from(tagSets[0]).filter((tag) =>
    tagSets.every((set) => set.has(tag))
  );
}

/** The chips the tray shows: every tag of a single file, else the common ones. */
export function visibleTagsOf(
  single: DirEntry | null,
  entries: DirEntry[],
  tagsByName: Map<string, string[]>
): string[] {
  return single ? tagsByName.get(single.path) ?? [] : commonTagsOf(entries, tagsByName);
}
