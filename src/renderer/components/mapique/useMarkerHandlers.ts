import { useCallback, useRef } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';

import type { DirEntry } from '../../../shared/ipc-types';
import type { GeoEntry } from '../../domain/mapique';
import type { MapiqueNotice } from './constants';

export interface MarkerHandlersParams {
  applySetGeo: (entry: DirEntry, lat: number, lng: number) => void;
  selectRow: (index: number, mods: { shift: boolean; ctrl: boolean }) => void;
  trayIndexByPathRef: MutableRefObject<Map<string, number>>;
  allTrayEntriesRef: MutableRefObject<DirEntry[]>;
  selectAnchorRef: MutableRefObject<string | null>;
  setSelected: Dispatch<SetStateAction<Set<string>>>;
  setActiveEntry: Dispatch<SetStateAction<DirEntry | null>>;
  fromDisplay: (lat: number, lng: number) => { lat: number; lng: number };
  canEdit: boolean;
  placeLocked: boolean;
  activeEntry: DirEntry | null;
  selectedCount: number;
  selectedEntries: DirEntry[];
  setNotice: (notice: MapiqueNotice | null) => void;
}

export interface MarkerHandlers {
  lastDragEndAtRef: MutableRefObject<number>;
  handleMapClick: (lat: number, lng: number) => void;
  handleMarkerClick: (path: string, mods: { shift: boolean; ctrl: boolean }) => void;
  handleMarkerDragEnd: (geo: GeoEntry, lat: number, lng: number) => void;
}

/**
 * Map-plane interactions: blank click → set the location of the selection (or
 * the active entry), marker click → tray selection, marker dragend → new
 * coordinates. Extracted from `MapiqueView.tsx` (docs/19 P3-30); the body is
 * unchanged.
 */
export function useMarkerHandlers({
  applySetGeo,
  selectRow,
  trayIndexByPathRef,
  allTrayEntriesRef,
  selectAnchorRef,
  setSelected,
  setActiveEntry,
  fromDisplay,
  canEdit,
  placeLocked,
  activeEntry,
  selectedCount,
  selectedEntries,
  setNotice,
}: MarkerHandlersParams): MarkerHandlers {
  const { t } = useTranslation();

  // Timestamp (ms) of the most recent marker dragend. Used to suppress the
  // map's own `click` event that Leaflet fires immediately after — without
  // this guard, dragging a marker to a new spot would write the new
  // coordinates via `dragend`, then *also* write the (possibly different)
  // map-plane click coordinate from the same mouseup via `MapClickHandler`,
  // leaving the marker at the wrong spot (plan §H.21 P2 / Bug #2).
  const lastDragEndAtRef = useRef(0);

  // Click the map → set the location of all selected files, or the active file
  // when nothing is selected (WGS-84).
  const handleMapClick = useCallback(
    (lat: number, lng: number) => {
      if (!canEdit || placeLocked) return;
      const wgs = fromDisplay(lat, lng);
      let changed = 0;
      if (selectedCount > 0) {
        selectedEntries.forEach((entry) => {
          applySetGeo(entry, wgs.lat, wgs.lng);
          changed += 1;
        });
      } else if (activeEntry) {
        applySetGeo(activeEntry, wgs.lat, wgs.lng);
        changed = 1;
      }
      if (changed > 0) {
        setNotice({
          message:
            changed === 1
              ? t('mapiqueGeoUpdated')
              : t('mapiqueGeoUpdatedMulti', { count: changed }),
          undoable: true,
        });
      }
    },
    [
      canEdit,
      placeLocked,
      activeEntry,
      selectedCount,
      selectedEntries,
      fromDisplay,
      applySetGeo,
      t,
      setNotice,
    ]
  );

  // P0-3 (perf audit): map-marker interaction handlers, kept referentially
  // stable so the React.memo'd <GeoMarker> children bail out on panning /
  // sorting / unrelated state instead of rebuilding every Leaflet marker
  // (fresh DivIcon + react-leaflet event rebind) each render. Volatile data
  // (tray index, applySetGeo) is read through refs so the handler identities
  // never change.
  const applySetGeoRef = useRef(applySetGeo);
  applySetGeoRef.current = applySetGeo;

  const handleMarkerClick = useCallback(
    (path: string, mods: { shift: boolean; ctrl: boolean }) => {
      const idx = trayIndexByPathRef.current.get(path);
      if (idx !== undefined) {
        selectRow(idx, mods);
        return;
      }
      // The tray filter / name query hid this row, but the marker is still on
      // the map. Activate it by path instead of dropping the click: the marker
      // highlights and the selection counts as out-of-tray (the tri-state
      // "select all" already accounts for those).
      const entry = allTrayEntriesRef.current.find((e) => e.path === path);
      if (!entry) return;
      setSelected((prev) => {
        const next = mods.ctrl ? new Set(prev) : new Set<string>();
        if (mods.ctrl && prev.has(path)) next.delete(path);
        else next.add(path);
        selectAnchorRef.current = path;
        return next;
      });
      setActiveEntry(entry);
    },
    // P0-3: both refs are read live so this handler stays stable for the
    // memo'd <GeoMarker>s.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectRow]
  );

  const handleMarkerDragEnd = useCallback(
    (geo: GeoEntry, lat: number, lng: number) => {
      const wgs = fromDisplay(lat, lng);
      lastDragEndAtRef.current = Date.now();
      applySetGeoRef.current(geo.entry, wgs.lat, wgs.lng);
      setNotice({ message: t('mapiqueGeoUpdated'), undoable: true });
    },
    [fromDisplay, t, setNotice]
  );

  return { lastDragEndAtRef, handleMapClick, handleMarkerClick, handleMarkerDragEnd };
}
