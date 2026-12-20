import { useCallback } from 'react';
import { useDrop } from 'react-dnd';
import { NativeTypes } from 'react-dnd-html5-backend';

import type { DirEntry } from '../../../shared/ipc-types';
import { periodTagFromRange, todayKey } from '../../domain/gantt';
import { DND_TYPE_FILE, type FileDragItem } from '-/services/dnd';
import { useIOActionsContext } from '-/hooks/IOActionsContextProvider';

interface TimelineDropTargetOptions {
  /** The forwarded scroller ref; the owner keeps reading it, so the drop
   *  target's connector and this ref are pointed at the same DOM node. */
  scrollerRef: { current: HTMLDivElement | null };
  readOnly: boolean;
  entries: DirEntry[];
  resolveEntry?: (path: string) => DirEntry | undefined;
  onDropEntry: (entry: DirEntry, dayKey: string | null) => void;
}

/** Turns the timeline's scroller into a drop target for unscheduled files
 *  (internal cards and native OS files alike). Returns the react-dnd
 *  connector for the node and a callback ref that feeds both the connector
 *  and the forwarded scroller ref. */
export function useTimelineDropTarget({
  scrollerRef,
  readOnly,
  entries: allEntries,
  resolveEntry,
  onDropEntry,
}: TimelineDropTargetOptions) {
  // ── Drop target for unscheduled files (DND_TYPE_FILE) ─────────────
  // react-dnd's useDrop wires its own DOM listeners on the ref'd node
  // and captures pointer events from the drag — it doesn't interfere
  // with the bar's pointerdown drag handler or the row's right-click
  // menu. The drop callback resolves the entry paths from the drag
  // item and bubbles each (entry, dayKey) up to the view, which
  // does the actual `onSetEntryDateTag` write — keeping this hook
  // file free of FileCellData plumbing.
  //
  // Default start date = today. We deliberately ignore the cursor X
  // here because the dominant UX intent for dragging out of Triage
  // is "I want to schedule this unscheduled file NOW, not on a
  // specific past/future date" — picking the day under the cursor
  // would force the user to aim precisely, which adds friction to
  // the common case. Cursor position is still the drop-target
  // identity (useDrop fires only when the cursor is over the
  // scroller — thumb column or beyond), it just doesn't determine
  // the day. `dayKeyFromClientX` below is kept exported as a pure
  // helper for future use (e.g., drag-to-reschedule an existing bar)
  // but isn't consulted on this path.
  // GanttTimeline scroller also accepts native OS files: import them into
  // the current directory and stamp today's period tag, matching the
  // internal-card behavior (`dayKey = todayKey()`). Without this, native
  // drops on the timeline bubble up to FileList's outer `nativeDropRef`
  // which falls back to a today-period tag too — same outcome, but the
  // timeline visually claims the drop and we keep the column-context
  // architecture consistent across Kanban / Matrix / Gantt.
  const { importExternalFiles } = useIOActionsContext();
  const [, dropRef] = useDrop<
    FileDragItem | { files: File[] },
    unknown,
    { isOver: boolean; canDrop: boolean }
  >(() => ({
    accept: [DND_TYPE_FILE, NativeTypes.FILE],
    canDrop: () => !readOnly,
    drop: (item) => {
      if ('files' in item) {
        const today = todayKey();
        const todayTag = periodTagFromRange({
          startKey: today,
          endKey: today,
        });
        // A failed or skipped file is never silent: importExternalFiles
        // reports it on the app notice host before rejecting, so this
        // fire-and-forget call only keeps that rejection from going unhandled.
        importExternalFiles(item.files, { tagToApply: todayTag }).catch(
          () => undefined
        );
        return;
      }
      const dayKey = todayKey();
      // Resolve each dragged path to an entry. When `resolveEntry` (O(1)
      // visibleByPath) fails, fall back to a linear scan of the full
      // entries list — mirrors KanbanColumn's two-tier drop pattern.
      const entries = item.paths
        .map(
          (p) =>
            (resolveEntry ? resolveEntry(p) : undefined) ??
            allEntries.find((e) => e.path === p)
        )
        .filter((e): e is DirEntry => Boolean(e));
      for (const e of entries) onDropEntry(e, dayKey);
    },
    collect: (monitor) => ({
      isOver: monitor.isOver(),
      canDrop: monitor.canDrop(),
    }),
  }));
  // Combine the forwarded scroller ref with the drop target ref via
  // a stable callback so both consumers see the same DOM node.
  //
  // react-dnd v16's `dropRef` is a CONNECT FUNCTION — `dropTarget(node)`
  // from `TargetConnector` — that accepts a DOM node (or ref) and
  // registers it with the dnd backend. It's a regular callback, not
  // a ref object, so we just call it directly.
  const setScrollerNode = useCallback(
    (node: HTMLDivElement | null) => {
      scrollerRef.current = node;
      dropRef(node);
    },
    [scrollerRef, dropRef]
  );

  return { dropRef, setScrollerNode };
}
