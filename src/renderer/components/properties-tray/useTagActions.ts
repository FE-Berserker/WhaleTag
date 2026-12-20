import { useCallback } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import type { DirEntry } from '../../../shared/ipc-types';
import type { SidecarMeta } from '../../../shared/whale-meta';
import { RootState } from '-/reducers';
import { setTagColor } from '-/reducers/settings';
import { pickTagColor } from '-/domain/tag-colors';
import {
  withSingleRating,
  withSingleQuadrant,
  withSingleFromValues,
  normalizeSmartTags,
  isAnyDateShapeTag,
  resolveInputTag,
} from '../../../shared/smart-tags';

/** Apply the per-file save guards (readOnly, dup detection) once, share between
 *  the per-tag add/remove and the smart-tag / rating / workflow / quadrant
 *  quick-add rows so they all stay consistent. Also auto-assigns a color to
 *  freshly added tags (round-robin via pickTagColor) so the chip renders with
 *  its color on the same render instead of flashing the default outlined
 *  look until the TagMetaContextProvider's useEffect catches up. */
export function useTagActions({
  entries,
  readOnly,
  tagsByName,
  descByName,
  save,
  saveMany,
  onError,
}: {
  entries: DirEntry[];
  readOnly: boolean;
  tagsByName: Map<string, string[]>;
  descByName: Map<string, string>;
  save: (entry: DirEntry, meta: SidecarMeta) => Promise<void>;
  saveMany: (updates: { entry: DirEntry; meta: SidecarMeta }[]) => Promise<void>;
  /** Failure sink — the quick-add rows call these actions fire-and-forget. */
  onError?: (msg: string) => void;
}) {
  const dispatch = useDispatch();
  const tagColors = useSelector(
    (s: RootState) => s.settings?.tagColors ?? {}
  );
  const ensureColored = useCallback(
    (tag: string) => {
      if (!tagColors[tag]) {
        dispatch(setTagColor(tag, pickTagColor(tag, tagColors)));
      }
    },
    [dispatch, tagColors]
  );

  /** Replace the tags of every targeted entry with `nextTags(current)`. */
  const applyToTargets = useCallback(
    async (nextTags: (current: string[]) => string[]) => {
      if (entries.length === 0 || readOnly) return;
      const updates = entries
        .map((entry) => {
          const current = tagsByName.get(entry.path) ?? [];
          const next = nextTags(current);
          if (next === current) return null;
          const description = descByName.get(entry.path);
          return {
            entry,
            meta: {
              tags: next,
              ...(description ? { description } : {}),
            },
          };
        })
        .filter(Boolean) as { entry: DirEntry; meta: SidecarMeta }[];
      if (updates.length === 0) return;
      try {
        if (entries.length === 1) {
          // Single: avoid the merge path — saveMany exists but is one IPC round
          // trip less if we go straight to `save` for the common single-file case.
          await save(updates[0].entry, updates[0].meta);
        } else {
          await saveMany(updates);
        }
      } catch (e) {
        // Every quick-add row calls these actions as `void tagActions.x(...)`,
        // so an unhandled rejection here used to be completely invisible: the
        // chip simply did not change. Report through the tray's notice sink.
        onError?.(e instanceof Error ? e.message : String(e));
      }
    },
    [entries, readOnly, tagsByName, descByName, save, saveMany, onError]
  );

  return {
    addTag: (tag: string) => {
      // Resolve relative date input at action time; no minute subscription is
      // needed while the tray is idle.
      const now = new Date();
      ensureColored(tag);
      return applyToTargets((current) => {
        // Resolve user input through `resolveInputTag`:
        //   - `today` / `tomorrow` / `nextWeek` / etc. → compact `20260704` / ...
        //   - `month-202606` / `today-20260704` → compact `202606` / `20260704`
        //   - `in-progress` / `urgent-important` → unchanged (resolved tokens)
        //   - `vacation` / `idea` → unchanged (plain tags)
        // Then apply exclusion if the resolved tag is in the date family — the
        // date family is exclusive (last-wins) so two date tags in the same file
        // would always collapse to one. The period family excludes separately.
        const resolved = resolveInputTag(tag, now);
        if (current.includes(resolved)) return current;
        if (isAnyDateShapeTag(resolved)) {
          return normalizeSmartTags([...current, resolved]);
        }
        return [...current, resolved];
      });
    },
    addSmartTag: (tag: string) => {
      ensureColored(tag);
      return applyToTargets((current) =>
        current.includes(tag)
          ? current
          : normalizeSmartTags([...current, tag])
      );
    },
    setRating: (tag: string) => {
      ensureColored(tag);
      return applyToTargets((current) => withSingleRating([...current, tag]));
    },
    setWorkflow: (tag: string, stageValues: string[]) => {
      ensureColored(tag);
      return applyToTargets((current) =>
        withSingleFromValues([...current, tag], stageValues)
      );
    },
    setQuadrant: (tag: string) => {
      ensureColored(tag);
      return applyToTargets((current) => withSingleQuadrant([...current, tag]));
    },
    setPeriod: (period: string) => {
      // Period tag is its own exclusive family — `normalizeSmartTags` collapses
      // any prior period tag on the file to the newly-confirmed one. The
      // dialog (PeriodTagDialog) is opened by the caller; this action only
      // owns the write side, mirroring how `addSmartTag` / `setRating` etc.
      // skip any picker UI.
      ensureColored(period);
      return applyToTargets((current) => {
        if (current.includes(period)) return current;
        return normalizeSmartTags([...current, period]);
      });
    },
    removeTag: (tag: string) =>
      applyToTargets((current) => current.filter((t) => t !== tag)),
  };
}
