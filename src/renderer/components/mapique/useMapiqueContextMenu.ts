import { useCallback, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import type { GeoEntry } from '../../domain/mapique';
import type { MapiqueContext } from '../MapiqueContextMenu';

export interface MapiqueContextMenuParams {
  geoByName: Map<string, { lat: number; lng: number } | null>;
  tagsByName: Map<string, string[]>;
}

export interface MapiqueContextMenuHandlers {
  ctxMenu: MapiqueContext | null;
  setCtxMenu: Dispatch<SetStateAction<MapiqueContext | null>>;
  handleMapContextMenu: (lat: number, lng: number, x: number, y: number) => void;
  handleTrayContextMenu: (entry: DirEntry, x: number, y: number) => void;
  handleMarkerContextMenu: (geo: GeoEntry, x: number, y: number) => void;
  handleContextMenu: (e: React.MouseEvent) => void;
}

/**
 * H.26 P0-1: the single `MapiqueContextMenu` state plus the handlers that
 * open it from a blank map right-click, a tray row, a marker or the view
 * root. Extracted from `MapiqueView.tsx` (docs/19 P3-30); the body is
 * unchanged.
 */
export function useMapiqueContextMenu({
  geoByName,
  tagsByName,
}: MapiqueContextMenuParams): MapiqueContextMenuHandlers {
  const [ctxMenu, setCtxMenu] = useState<MapiqueContext | null>(null);

  // H.26 P0-1: map-level blank right-click. Leaflet's `contextmenu` event
  // supplies the clicked lat/lng; we convert to WGS-84 before storing.
  const handleMapContextMenu = useCallback(
    (lat: number, lng: number, x: number, y: number) => {
      setCtxMenu({ x, y, type: 'blank', lat, lng });
    },
    []
  );

  // H.26 P0-1: tray-row right-click surfaces the same entry menu as a marker.
  // Coordinates come from the parent-supplied geoByName map, falling back to
  // a `geo:` tag so the menu works even when the parent hasn't pre-resolved
  // coordinates (e.g. in tests that only supply tagsByName).
  const handleTrayContextMenu = useCallback(
    (entry: DirEntry, x: number, y: number) => {
      let point = geoByName.get(entry.path);
      if (!point) {
        const tags = tagsByName.get(entry.path);
        const geoTag = tags?.find((t) => t.startsWith('geo:'));
        if (geoTag) {
          const [lat, lng] = geoTag.slice(4).split(',').map(Number);
          if (Number.isFinite(lat) && Number.isFinite(lng)) {
            point = { lat, lng };
          }
        }
      }
      setCtxMenu({
        x,
        y,
        type: 'tray',
        entry,
        lat: point?.lat,
        lng: point?.lng,
      });
    },
    [geoByName, tagsByName]
  );

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({ x: e.clientX, y: e.clientY, type: 'blank' });
  }, []);

  const handleMarkerContextMenu = useCallback(
    (geo: GeoEntry, x: number, y: number) => {
      setCtxMenu({
        x,
        y,
        type: 'marker',
        entry: geo.entry,
        lat: geo.lat,
        lng: geo.lng,
      });
    },
    []
  );

  return {
    ctxMenu,
    setCtxMenu,
    handleMapContextMenu,
    handleTrayContextMenu,
    handleMarkerContextMenu,
    handleContextMenu,
  };
}
