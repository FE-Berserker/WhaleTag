import { useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import type { DirEntry } from '../../../shared/ipc-types';
import { useUndoStack } from '-/hooks/useUndoStack';
import type { MapiqueNotice } from './constants';

// P3-3: undo stack for geo mutations. Each entry records the previous
// coordinates (or null = none) so a single `undo()` re-applies them.
export type GeoOp = {
  entry: DirEntry;
  prevLat: number | null;
  prevLng: number | null;
};

export interface GeoUndoParams {
  geoByName: Map<string, { lat: number; lng: number } | null>;
  onSetGeo?: (entry: DirEntry, lat: number, lng: number) => void;
  onClearGeo?: (entry: DirEntry) => void;
  currentDirectoryPath: string;
  setNotice: (notice: MapiqueNotice | null) => void;
  canEdit: boolean;
  selectedCount: number;
  selectedEntries: DirEntry[];
  fromDisplay: (lat: number, lng: number) => { lat: number; lng: number };
}

export interface GeoUndo {
  undoStack: ReturnType<typeof useUndoStack<GeoOp>>;
  applySetGeo: (entry: DirEntry, lat: number, lng: number) => void;
  applyClearGeo: (entry: DirEntry) => void;
  handleUndo: () => void;
  handleSetLocationForSelection: (lat: number, lng: number) => void;
  handleClearLocationForSelection: () => void;
}

/**
 * P3-3 / H.26 P0-1: every geo mutation goes through `applySetGeo` /
 * `applyClearGeo`, which record the previous coordinates on the undo stack
 * before calling the parent's callback; plus the bulk set / clear for the
 * current selection. Extracted from `MapiqueView.tsx` (docs/19 P3-30); the
 * body is unchanged except for the directory-change effect, which now keys on the
 * stable `clear` instead of the stack object (docs/09 §42).
 */
export function useGeoUndo({
  geoByName,
  onSetGeo,
  onClearGeo,
  currentDirectoryPath,
  setNotice,
  canEdit,
  selectedCount,
  selectedEntries,
  fromDisplay,
}: GeoUndoParams): GeoUndo {
  const { t } = useTranslation();

  const undoStack = useUndoStack<GeoOp>();
  const { clear: clearUndo } = undoStack;

  // P3-3: clear the undo stack on directory change. Mutations from the
  // previous directory reference entry paths that no longer apply. The
  // effect must key on the stable `clear`, never on `undoStack`: that object
  // is re-memoised whenever the stack length changes, so an effect depending
  // on it re-ran after every push and wiped the history — the Snackbar's
  // Undo button stayed disabled for good.
  useEffect(() => {
    clearUndo();
  }, [currentDirectoryPath, clearUndo]);

  // P3-3: wrap onSetGeo / onClearGeo so every mutation is recorded on the
  // undo stack. The actual `onSetGeo` / `onClearGeo` callbacks are still
  // called unchanged — the undo stack is purely additive metadata.
  const recordPrev = useCallback(
    (entry: DirEntry): { prevLat: number | null; prevLng: number | null } => {
      const prev = geoByName.get(entry.path);
      return {
        prevLat: prev ? prev.lat : null,
        prevLng: prev ? prev.lng : null,
      };
    },
    [geoByName]
  );
  const applySetGeo = useCallback(
    (entry: DirEntry, lat: number, lng: number) => {
      undoStack.push({ entry, ...recordPrev(entry) });
      onSetGeo?.(entry, lat, lng);
    },
    [recordPrev, onSetGeo, undoStack]
  );
  const applyClearGeo = useCallback(
    (entry: DirEntry) => {
      undoStack.push({ entry, ...recordPrev(entry) });
      onClearGeo?.(entry);
    },
    [recordPrev, onClearGeo, undoStack]
  );

  // P3-3: handle the Snackbar's Undo button — pop the most recent geo op
  // and re-apply the previous coordinates (or clear, if it had none).
  const handleUndo = useCallback(() => {
    const op = undoStack.undo();
    if (!op) return;
    if (op.prevLat !== null && op.prevLng !== null) {
      onSetGeo?.(op.entry, op.prevLat, op.prevLng);
    } else {
      onClearGeo?.(op.entry);
    }
    setNotice(null);
  }, [onSetGeo, onClearGeo, undoStack, setNotice]);

  // H.26 P0-1: set the location of all selected files from a blank-map click.
  const handleSetLocationForSelection = useCallback(
    (lat: number, lng: number) => {
      if (!canEdit || selectedCount === 0) return;
      const wgs = fromDisplay(lat, lng);
      selectedEntries.forEach((entry) => applySetGeo(entry, wgs.lat, wgs.lng));
      setNotice({
        message:
          selectedCount === 1
            ? t('mapiqueGeoUpdated')
            : t('mapiqueGeoUpdatedMulti', { count: selectedCount }),
        undoable: true,
      });
    },
    [canEdit, selectedCount, selectedEntries, fromDisplay, applySetGeo, t, setNotice]
  );

  // H.26 P0-1: clear the location of all selected files.
  const handleClearLocationForSelection = useCallback(() => {
    if (!canEdit || selectedCount === 0) return;
    selectedEntries.forEach((entry) => applyClearGeo(entry));
    setNotice({
      message:
        selectedCount === 1
          ? t('mapiqueGeoUpdated')
          : t('mapiqueGeoUpdatedMulti', { count: selectedCount }),
      undoable: true,
    });
  }, [canEdit, selectedCount, selectedEntries, applyClearGeo, t, setNotice]);

  return {
    undoStack,
    applySetGeo,
    applyClearGeo,
    handleUndo,
    handleSetLocationForSelection,
    handleClearLocationForSelection,
  };
}
