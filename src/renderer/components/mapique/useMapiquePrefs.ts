import { useEffect } from 'react';

import type { WhaleLocation } from '../../../shared/ipc-types';
import { readPrefs, writePrefs } from '../../domain/perspective-prefs';
import type { MapiquePrefs, TrayFilter, TraySort } from './constants';

export interface MapiquePrefsParams {
  /** The active location; `null` outside any location. */
  currentLocation: Pick<WhaleLocation, 'id'> | null;
  panelOpen: boolean;
  trayFilter: TrayFilter;
  traySort: TraySort;
  setPanelOpen: (open: boolean) => void;
  setTrayFilter: (filter: TrayFilter) => void;
  setTraySort: (sort: TraySort) => void;
}

/**
 * H.26 P1-1: loads the per-location Mapique prefs (panel open state + tray
 * filter + sort) and persists them with a small debounce. Extracted from
 * `MapiqueView.tsx` (docs/19 P3-30); the body is unchanged.
 */
export function useMapiquePrefs({
  currentLocation,
  panelOpen,
  trayFilter,
  traySort,
  setPanelOpen,
  setTrayFilter,
  setTraySort,
}: MapiquePrefsParams) {
  const PREFS_KEY_PREFIX = 'whale.mapique.';

  // H.26 P1-1: load per-location prefs (panel open state + tray filter + sort).
  useEffect(() => {
    const id = currentLocation?.id;
    if (!id) return;
    const prefs = readPrefs<MapiquePrefs>(PREFS_KEY_PREFIX + id);
    if (prefs?.panelOpen !== undefined) setPanelOpen(prefs.panelOpen);
    if (
      prefs?.trayFilter &&
      ['all', 'located', 'unlocated'].includes(prefs.trayFilter)
    ) {
      setTrayFilter(prefs.trayFilter);
    }
    if (
      prefs?.traySort &&
      ['name', 'modified', 'distance'].includes(prefs.traySort)
    ) {
      setTraySort(prefs.traySort);
    }
  }, [currentLocation?.id, setPanelOpen, setTrayFilter, setTraySort]);

  // H.26 P1-1: persist per-location prefs with a small debounce.
  useEffect(() => {
    const id = currentLocation?.id;
    if (!id) return;
    const timer = setTimeout(() => {
      writePrefs<MapiquePrefs>(PREFS_KEY_PREFIX + id, {
        panelOpen,
        trayFilter,
        traySort,
      });
    }, 200);
    return () => clearTimeout(timer);
  }, [currentLocation?.id, panelOpen, trayFilter, traySort]);
}
