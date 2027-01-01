import {
  isAnyDateShapeTag,
  isPeriodTag,
  isQuadrantTag,
  isRatingTag,
  isWorkflowTag,
  withSingleFrom,
} from '../shared/smart-tags';
import { isGeoTag } from '../shared/tags';
import type { SidecarMeta } from '../shared/whale-meta';
import type { TagEdit } from '../shared/ipc-types';

export function tagFamilies(workflow: ReadonlySet<string>) {
  return [
    isRatingTag,
    (tag: string) => workflow.has(tag),
    isQuadrantTag,
    isAnyDateShapeTag,
    isPeriodTag,
    isGeoTag,
  ];
}

export function mergeOwnership(source: SidecarMeta, target: SidecarMeta, workflow: string[]): SidecarMeta {
  for (const meta of [source, target]) {
    if (meta.tags !== undefined && (!Array.isArray(meta.tags) ||
        meta.tags.some((t) => typeof t !== 'string'))) throw new Error('Invalid stored sidecar tags');
  }
  const merged = { ...source, ...target };
  // Never normalize away a pre-existing value on either side in the absence
  // of a competing value. Older files can, for example, carry multiple pins.
  const families = tagFamilies(new Set(workflow));
  if (!workflow.length) families.push(isWorkflowTag);
  const occupied = families.filter((family) => target.tags?.some(family));
  const incoming = (source.tags ?? []).filter((tag) => !occupied.some((family) => family(tag)));
  const tags = [...new Set([...(target.tags ?? []), ...incoming])];
  if (tags.length) merged.tags = tags;
  return merged;
}

export function applyTagDelta(
  { add, remove }: TagEdit,
  stored: SidecarMeta | undefined,
  families: ReturnType<typeof tagFamilies>
): string[] {
  const current = stored?.tags === undefined ? [] : stored.tags;
  if (!Array.isArray(current) || current.some((tag) => typeof tag !== 'string')) {
    throw new Error('Invalid stored sidecar tags');
  }
  const excluded = new Set([...remove, ...add]);
  let tags = [...new Set([...current.filter((tag) => !excluded.has(tag)), ...add])];
  for (const member of families) {
    if (add.some(member)) tags = withSingleFrom(tags, member);
  }
  return tags;
}
