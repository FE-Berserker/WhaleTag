/**
 * Co-located tests for the tile source + datum slice extracted from
 * `MapiqueView.tsx` into `mapique/useMapDatum.ts` (docs/19 P3-30): the
 * provider picks the tile URL / subdomains / attribution, a custom tile URL
 * overrides only the URL, and the two conversions shift coordinates only for
 * the GCJ-02 provider.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { gcj02ToWgs84, wgs84ToGcj02 } from '../../domain/gcj02';
import {
  GAODE_TILE_ATTRIBUTION,
  GAODE_TILE_SUBDOMAINS,
  GAODE_TILE_URL,
  OSM_TILE_ATTRIBUTION,
  OSM_TILE_SUBDOMAINS,
  OSM_TILE_URL,
} from './constants';
import { useMapDatum } from './useMapDatum';

type TestingLibrary = typeof import('@testing-library/react');

let cleanup: TestingLibrary['cleanup'];
let renderHook: TestingLibrary['renderHook'];
let cleanupDom: (() => void) | undefined;

const BEIJING = { lat: 39.9042, lng: 121.4737 };
/** A GCJ-02 shift is a few 1e-3 degrees; the round trip is approximate. */
const SHIFT = 1e-3;
const ROUND_TRIP = 1e-4;

function datum(provider: 'gaode' | 'osm', tileUrl?: string) {
  return renderHook(() => useMapDatum(provider, tileUrl)).result.current;
}

describe('useMapDatum', () => {
  before(async () => {
    cleanupDom = globalJsdom();
    ({ cleanup, renderHook } = await import('@testing-library/react'));
  });
  afterEach(() => cleanup());
  after(() => cleanupDom?.());

  it('uses the OpenStreetMap tiles for the osm provider', () => {
    const current = datum('osm');
    assert.equal(current.resolvedTileUrl, OSM_TILE_URL);
    assert.deepEqual(current.tileSubdomains, OSM_TILE_SUBDOMAINS);
    assert.equal(current.tileAttribution, OSM_TILE_ATTRIBUTION);
  });

  it('uses the Gaode tiles for the gaode provider', () => {
    const current = datum('gaode');
    assert.equal(current.resolvedTileUrl, GAODE_TILE_URL);
    assert.deepEqual(current.tileSubdomains, GAODE_TILE_SUBDOMAINS);
    assert.equal(current.tileAttribution, GAODE_TILE_ATTRIBUTION);
  });

  it('a custom tile URL replaces the URL and nothing else', () => {
    const current = datum('gaode', 'https://tiles.example/{z}/{x}/{y}.png');
    assert.equal(current.resolvedTileUrl, 'https://tiles.example/{z}/{x}/{y}.png');
    assert.deepEqual(current.tileSubdomains, GAODE_TILE_SUBDOMAINS);
    assert.equal(current.tileAttribution, GAODE_TILE_ATTRIBUTION);
  });

  it('leaves the coordinates alone for the osm provider', () => {
    const current = datum('osm');
    assert.deepEqual(current.toDisplay(BEIJING.lat, BEIJING.lng), [BEIJING.lat, BEIJING.lng]);
    assert.deepEqual(current.fromDisplay(BEIJING.lat, BEIJING.lng), BEIJING);
  });

  it('shifts the coordinates for the Gaode provider and shifts them back', () => {
    const current = datum('gaode');
    const [displayLat, displayLng] = current.toDisplay(BEIJING.lat, BEIJING.lng);
    assert.ok(Math.abs(displayLat - BEIJING.lat) > SHIFT, 'latitude is shifted');
    assert.ok(Math.abs(displayLng - BEIJING.lng) > SHIFT, 'longitude is shifted');
    assert.deepEqual([displayLat, displayLng], [wgs84ToGcj02(BEIJING.lat, BEIJING.lng).lat, wgs84ToGcj02(BEIJING.lat, BEIJING.lng).lng]);
    const back = current.fromDisplay(displayLat, displayLng);
    assert.ok(Math.abs(back.lat - BEIJING.lat) < ROUND_TRIP, 'latitude round-trips');
    assert.ok(Math.abs(back.lng - BEIJING.lng) < ROUND_TRIP, 'longitude round-trips');
    assert.deepEqual(back, gcj02ToWgs84(displayLat, displayLng));
  });
});
