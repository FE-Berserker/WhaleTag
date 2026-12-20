/**
 * The Triage tray's two behaviours: the drop target that clears a dropped
 * card's period (or imports native OS files without a date tag), and the
 * one-shot per-session breathing outline that points at the tray when the
 * user first lands on an empty schedule.
 *
 * Moved verbatim out of `GanttView.tsx` (docs/19 P3-28).
 */
import { useEffect, useState } from 'react';
import { useDrop, type ConnectDropTarget } from 'react-dnd';
import { NativeTypes } from 'react-dnd-html5-backend';

import type { DirEntry } from '../../../shared/ipc-types';
import { DND_TYPE_FILE, type FileDragItem } from '-/services/dnd';
import {
  lookupEntry,
  removeDateTagsForDroppedEntries,
  type FileCellData,
} from '-/components/file-cell';
import { useIOActionsContext } from '-/hooks/IOActionsContextProvider';

export interface UseTriageDropResult {
  /** react-dnd connector — attach as the tray root's `ref`. */
  dropRef: ConnectDropTarget;
  /** True while a draggable is over the tray and may be dropped — tints
   *  the tray and draws the primary outline. */
  dropActive: boolean;
}

/**
 * Triage drop — clears period (NOT onMoveToColumn). Invariant #3 in
 * renderer/domain/gantt.ts.
 *
 * Also accepts native OS files: import them into the current directory
 * WITHOUT stamping a date tag (Triage = "no schedule", which matches the
 * internal-card semantics of clearing the period tag).
 */
export function useTriageDrop(
  data: FileCellData,
  readOnly: boolean
): UseTriageDropResult {
  const { importExternalFiles } = useIOActionsContext();
  const [{ isOver, canDrop }, dropRef] = useDrop<
    FileDragItem | { files: File[] },
    unknown,
    { isOver: boolean; canDrop: boolean }
  >(() => ({
    accept: [DND_TYPE_FILE, NativeTypes.FILE],
    canDrop: () => !readOnly,
    drop: (item) => {
      if ('files' in item) {
        // Native: import only, no tag — matches the "Triage = no schedule"
        // mental model and the internal card behavior (which clears any
        // existing period tag without stamping a new one).
        // A failed or skipped file is never silent: importExternalFiles
        // reports it on the app notice host before rejecting, so this
        // fire-and-forget call only keeps that rejection from going unhandled.
        importExternalFiles(item.files, { tagToApply: null }).catch(
          () => undefined
        );
        return;
      }
      const sources = item.paths
        // P2-8: O(1) through the host map; the linear fallback inside
        // `lookupEntry` only runs for hosts that don't provide one.
        .map((p) => lookupEntry(data, p))
        .filter(Boolean) as DirEntry[];
      if (sources.length === 0) return;
      // P1-2 (gui-audit 2026-11): clear the whole batch in one call so the
      // host persists with a single `saveMany` instead of N sidecar saves.
      // Falls back to the per-entry callback for legacy hosts.
      removeDateTagsForDroppedEntries(data, sources);
    },
    collect: (monitor) => ({
      isOver: monitor.isOver(),
      canDrop: monitor.canDrop(),
    }),
  }), [data, readOnly, importExternalFiles]);
  return { dropRef, dropActive: isOver && canDrop };
}

/** `sessionStorage` flag: the breathing hint ran once this session. */
export const TRIAGE_HINT_KEY = 'whale-gantt-triage-hint-shown';

/**
 * P0 #3: empty-state + breathing Triage pulse. When the timeline is empty
 * but Triage still has cards, a one-shot (per-session) breathing outline
 * on the Triage tray tells the user where to drag from. The flag is
 * persisted to `sessionStorage` — survives in-app navigation
 * (Kanban ↔ Gantt ↔ Matrix) but resets on app restart. Once per app
 * run: the condition flipping back and forth within the same session
 * does not re-arm it.
 *
 * Returns true while the outline breathes: 3 s at most, less when the
 * schedule fills or the tray empties in the meantime.
 */
export function useTriageBreathingHint(
  scheduledCount: number,
  triageCount: number
): boolean {
  const [breathing, setBreathing] = useState(false);
  useEffect(() => {
    if (scheduledCount !== 0 || triageCount === 0) {
      // The condition flipped back mid-breath (the user scheduled the last
      // waiting card, or the tray emptied). The previous run's cleanup has
      // already disarmed the timer, which was the only thing that reset
      // the state — without this the animation property would stay on the
      // tray until the Gantt view unmounted.
      setBreathing(false);
      return undefined;
    }
    if (typeof sessionStorage === 'undefined') return undefined;
    if (sessionStorage.getItem(TRIAGE_HINT_KEY) === '1') return undefined;
    sessionStorage.setItem(TRIAGE_HINT_KEY, '1');
    setBreathing(true);
    const timer = window.setTimeout(() => setBreathing(false), 3000);
    return () => window.clearTimeout(timer);
  }, [scheduledCount, triageCount]);
  return breathing;
}
