import { Box, CircularProgress, IconButton, Stack, Tooltip, Typography } from '@mui/material';
import { MapContainer, TileLayer } from 'react-leaflet';
import MarkerClusterGroup from 'react-leaflet-cluster';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import type { TFunction } from 'i18next';

import type { DirEntry } from '../../../shared/ipc-types';
import type { TagGroup } from '../../domain/tag-library';
import { getGeoColor } from '../../domain/tag-colors';
import type { GeoEntry } from '../../domain/mapique';
import type { MapProvider } from '-/reducers/settings';
import EmptyHint from '../perspective/EmptyHint';
import GeoMarker from './GeoMarker';
import {
  AutoResize,
  FitBounds,
  InvalidateOnChange,
  MapClickHandler,
  MapContextMenuHandler,
  MapMoveTracker,
} from './MapInterop';

export interface MapiqueMapProps {
  mapWrapperRef: React.RefObject<HTMLDivElement>;
  center: [number, number];
  zoom: number;
  canEdit: boolean;
  activeEntry: DirEntry | null;
  placeLocked: boolean;
  tileAttribution: string;
  resolvedTileUrl: string;
  tileSubdomains: string[];
  knownGeo: GeoEntry[];
  toDisplay: (lat: number, lng: number) => [number, number];
  panelOpen: boolean;
  setMapCenter: (center: { lat: number; lng: number }) => void;
  handleMapClick: (lat: number, lng: number) => void;
  lastDragEndAtRef: React.MutableRefObject<number>;
  handleMapContextMenu: (lat: number, lng: number, x: number, y: number) => void;
  selected: Set<string>;
  geoColorMap: Map<string, string>;
  handleMarkerClick: (path: string, mods: { shift: boolean; ctrl: boolean }) => void;
  handleMarkerContextMenu: (geo: GeoEntry, x: number, y: number) => void;
  handleMarkerDragEnd: (geo: GeoEntry, lat: number, lng: number) => void;
  thumbCache: Map<string, string>;
  tagsByName: Map<string, string[]>;
  tagColors: Record<string, string>;
  groups: TagGroup[];
  t: TFunction;
  provider: MapProvider;
  handleOpen: (entry: DirEntry) => void;
  loadingRecursive: boolean;
  extractingActive: boolean;
  candidates: DirEntry[];
  setPanelOpen: (open: boolean) => void;
  emptyHint: string | null;
}

/**
 * The map half of the Mapique perspective: Leaflet container, clustered
 * markers, progress chips, the re-open-panel button and the empty hint.
 * Extracted from `MapiqueView.tsx` (docs/19 P3-30); the JSX is unchanged.
 */
export default function MapiqueMap({
  mapWrapperRef,
  center,
  zoom,
  canEdit,
  activeEntry,
  placeLocked,
  tileAttribution,
  resolvedTileUrl,
  tileSubdomains,
  knownGeo,
  toDisplay,
  panelOpen,
  setMapCenter,
  handleMapClick,
  lastDragEndAtRef,
  handleMapContextMenu,
  selected,
  geoColorMap,
  handleMarkerClick,
  handleMarkerContextMenu,
  handleMarkerDragEnd,
  thumbCache,
  tagsByName,
  tagColors,
  groups,
  t,
  provider,
  handleOpen,
  loadingRecursive,
  extractingActive,
  candidates,
  setPanelOpen,
  emptyHint,
}: MapiqueMapProps) {
  return (
  <Box ref={mapWrapperRef} sx={{ flex: 1, minWidth: 0, position: 'relative', bgcolor: 'background.paper' }}>
    <MapContainer
      center={center}
      zoom={zoom}
    style={{
      height: '100%',
      width: '100%',
      cursor: canEdit && activeEntry && !placeLocked ? 'crosshair' : 'grab',
    }}
  >
    <TileLayer
      attribution={tileAttribution}
      url={resolvedTileUrl}
      subdomains={tileSubdomains}
    />
    <FitBounds geo={knownGeo} toDisplay={toDisplay} />
    <AutoResize />
    <InvalidateOnChange trigger={panelOpen} />
    {/* P3-5: push the live viewport center back to the parent so the
        `distance` sort reorders as the user pans / zooms. */}
    <MapMoveTracker onMoveEnd={setMapCenter} />
    <MapClickHandler onClick={handleMapClick} lastDragEndAtRef={lastDragEndAtRef} />
    <MapContextMenuHandler onContextMenu={handleMapContextMenu} />
    <MarkerClusterGroup
      chunkedLoading
      showCoverageOnHover={false}
      spiderfyOnMaxZoom
    >
      {knownGeo.map((geo) => {
        const isActive = activeEntry?.path === geo.entry.path;
        const isSel = selected.has(geo.entry.path);
        const color =
          geoColorMap.get(geo.entry.path) ?? getGeoColor(geo.lat, geo.lng);
        const [dLat, dLng] = toDisplay(geo.lat, geo.lng);
        return (
          <GeoMarker
            key={geo.entry.path}
            geo={geo}
            color={color}
            state={isActive ? 'active' : isSel ? 'selected' : 'normal'}
            draggable={canEdit && isActive}
            displayLat={dLat}
            displayLng={dLng}
            onSelect={handleMarkerClick}
            onContextMenu={handleMarkerContextMenu}
            onDragEnd={handleMarkerDragEnd}
            thumbCache={thumbCache}
            tagsByName={tagsByName}
            tagColors={tagColors}
            groups={groups}
            t={t}
            provider={provider}
            onOpen={handleOpen}
          />
        );
      })}
    </MarkerClusterGroup>
  </MapContainer>

  {/* Recursive scan progress. `pointer-events: none` so the chip doesn't
        swallow map clicks — same rationale as the EXIF progress
        overlay below. */}
  {loadingRecursive && (
    <Stack
      direction="row"
      spacing={1}
      sx={{
        position: 'absolute',
        top: 12,
        left: 12,
        zIndex: 1000,
        bgcolor: 'background.paper',
        borderRadius: 1,
        px: 1.5,
        py: 0.75,
        boxShadow: 1,
        alignItems: 'center',
        pointerEvents: 'none',
      }}
    >
      <CircularProgress size={18} thickness={5} />
      <Typography variant="caption" color="text.secondary">{t('loading')}</Typography>
    </Stack>
  )}

  {/* Extraction progress (top-right) */}
  {extractingActive && (
    <Stack
      direction="row"
      spacing={1}
      sx={{
        position: 'absolute',
        top: 12,
        right: 12,
        zIndex: 1000,
        bgcolor: 'background.paper',
        borderRadius: 1,
        px: 1.5,
        py: 0.75,
        boxShadow: 1,
        alignItems: 'center',
      }}
    >
      <CircularProgress size={18} thickness={5} />
      <Typography variant="caption" color="text.secondary">
        {t('extractingGps')} ({knownGeo.length}/{candidates.length})
      </Typography>
    </Stack>
  )}

  {/* Re-open panel button when collapsed */}
  {!panelOpen && (
    <Tooltip title={t('panelOpen')}>
      <IconButton
        size="small"
        onClick={() => setPanelOpen(true)}
        sx={{
          position: 'absolute',
          top: 12,
          right: 12,
          zIndex: 1000,
          bgcolor: 'background.paper',
          boxShadow: 1,
          '&:hover': { bgcolor: 'background.paper' },
        }}
      >
        <ChevronLeftIcon />
      </IconButton>
    </Tooltip>
  )}

  {emptyHint && (
    <Box
      sx={{
        position: 'absolute',
        inset: 0,
        zIndex: 1000,
        pointerEvents: 'none',
      }}
    >
      <EmptyHint message={emptyHint} />
    </Box>
  )}
</Box>
  );
}
