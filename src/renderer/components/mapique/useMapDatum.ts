import { useCallback } from 'react';
import { wgs84ToGcj02, gcj02ToWgs84 } from '../../domain/gcj02';
import type { MapProvider } from '-/reducers/settings';
import {
  GAODE_TILE_ATTRIBUTION,
  GAODE_TILE_SUBDOMAINS,
  GAODE_TILE_URL,
  OSM_TILE_ATTRIBUTION,
  OSM_TILE_SUBDOMAINS,
  OSM_TILE_URL,
} from './constants';

export interface MapDatum {
  resolvedTileUrl: string;
  tileSubdomains: string[];
  tileAttribution: string;
  /** WGS-84 → tile datum shift for placing markers. */
  toDisplay: (lat: number, lng: number) => [number, number];
  /** Tile datum → WGS-84 shift, applied before a map click is stored. */
  fromDisplay: (lat: number, lng: number) => { lat: number; lng: number };
}

/**
 * Tile source + datum conversion for the chosen map provider. Extracted from
 * `MapiqueView.tsx` (docs/19 P3-30); the body is unchanged.
 */
export function useMapDatum(provider: MapProvider, tileUrl?: string): MapDatum {
  // Resolve tiles + datum from the chosen provider. A custom tileUrl overrides
  // only the URL; the datum still follows the provider (so a custom GCJ-02 tile
  // server can be used under "gaode").
  const isGcj02 = provider === 'gaode';
  const resolvedTileUrl = tileUrl || (isGcj02 ? GAODE_TILE_URL : OSM_TILE_URL);
  const tileSubdomains = isGcj02 ? GAODE_TILE_SUBDOMAINS : OSM_TILE_SUBDOMAINS;
  const tileAttribution = isGcj02 ? GAODE_TILE_ATTRIBUTION : OSM_TILE_ATTRIBUTION;
  // Stored coordinates are WGS-84; Gaode renders in GCJ-02. `toDisplay` shifts
  // WGS-84 → tile datum for placing markers; `fromDisplay` shifts a map click
  // back to WGS-84 before storing.
  const toDisplay = useCallback(
    (lat: number, lng: number): [number, number] => {
      if (!isGcj02) return [lat, lng];
      const g = wgs84ToGcj02(lat, lng);
      return [g.lat, g.lng];
    },
    [isGcj02]
  );
  const fromDisplay = useCallback(
    (lat: number, lng: number): { lat: number; lng: number } =>
      isGcj02 ? gcj02ToWgs84(lat, lng) : { lat, lng },
    [isGcj02]
  );

  return { resolvedTileUrl, tileSubdomains, tileAttribution, toDisplay, fromDisplay };
}
