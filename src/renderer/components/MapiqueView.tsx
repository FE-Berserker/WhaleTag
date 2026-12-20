import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, Button, Snackbar } from '@mui/material';

import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import 'leaflet.markercluster/dist/MarkerCluster.Default.css';

import type { DirEntry } from '../../shared/ipc-types';
import type { TagGroup } from '../domain/tag-library';
import type { MapProvider } from '-/reducers/settings';
import { ipcApi } from '-/services/ipc-api';
import { parentDir } from '-/services/path-util';
import { useCurrentLocationContext } from '-/hooks/CurrentLocationContextProvider';
import ErrorBanner from './perspective/ErrorBanner';
import MapiqueContextMenu from './MapiqueContextMenu';
import { useMapiqueData } from './mapique/useMapiqueData';
import MapiqueToolbar from './mapique/MapiqueToolbar';
import MapiqueMap from './mapique/MapiqueMap';
import MapiqueSidePanel from './mapique/MapiqueSidePanel';
import { useMapDatum } from './mapique/useMapDatum';
import { useMapiquePrefs } from './mapique/useMapiquePrefs';
import { useLazyExif } from './mapique/useLazyExif';
import { useTraySelection } from './mapique/useTraySelection';
import { useGeoUndo } from './mapique/useGeoUndo';
import { useHoveredPinBounce } from './mapique/useHoveredPinBounce';
import { useMapiqueContextMenu } from './mapique/useMapiqueContextMenu';
import { useMarkerHandlers } from './mapique/useMarkerHandlers';
import { useMapExport } from './mapique/useMapExport';
import {
  EMPTY_GROUPS,
  EMPTY_TAG_COLORS,
  type MapiqueNotice,
  type TrayFilter,
  type TraySort,
} from './mapique/constants';

export interface MapiqueViewProps {
  entries: DirEntry[];
  geoByName: Map<string, { lat: number; lng: number } | null>;
  tagsByName: Map<string, string[]>;
  thumbCache: Map<string, string>;
  onGpsFound: (entry: DirEntry, lat: number, lng: number) => void;
  onOpen?: (entry: DirEntry) => void;
  /**
   * Delete handler for the current tray selection (or active entry). Wired
   * up by FileList to the shared `handleDeleteSelected` (H.16) so the
   * Delete-key behavior in the tray matches list / grid / kanban.
   * Plan §H.21 P1-1.
   */
  onDelete?: (entries: DirEntry[]) => void;
  /** Map source; decides default tiles and whether GCJ-02 transform applies. */
  provider?: MapProvider;
  /** Optional custom tile URL that overrides the provider's default tiles. */
  tileUrl?: string;
  readOnly?: boolean;
  /** True while the directory content (incl. the recursive scan) is loading. */
  loading?: boolean;
  // Tag/coordinate editing for the active file (single-entry operations).
  onSetGeo?: (entry: DirEntry, lat: number, lng: number) => void;
  onClearGeo?: (entry: DirEntry) => void;
  onAddTag?: (entry: DirEntry, tag: string) => void;
  onRemoveTag?: (entry: DirEntry, tag: string) => void;
  tagColors?: Record<string, string>;
  groups?: TagGroup[];
}

/**
 * Mapique perspective: a single-view workspace combining an interactive map
 * with a right-hand detail panel. Coordinates come from sidecar / geo tags /
 * EXIF; missing EXIF GPS is extracted lazily and persisted.
 *
 * All operations happen here without leaving the view: pick a file from the
 * tray (or click a marker) to make it active, click the map to set its
 * location (drag the marker to fine-tune), and add/remove tags inline.
 */
export default function MapiqueView({
  entries,
  geoByName,
  tagsByName,
  thumbCache,
  onGpsFound,
  onOpen,
  onDelete,
  provider = 'gaode',
  tileUrl,
  readOnly = false,
  loading = false,
  onSetGeo,
  onClearGeo,
  onAddTag,
  onRemoveTag,
  tagColors = EMPTY_TAG_COLORS,
  groups = EMPTY_GROUPS,
}: MapiqueViewProps) {
  // P2-5: this view does NOT keep a local render bump for `geoByName` /
  // `tagsByName`. React already re-renders on a prop-identity change, and
  // `TagMetaContextProvider` re-derives both maps on every `setSidecars`
  // (post-save), so the props are exactly the signal. A `useEffect` that
  // called a reducer with those maps as deps made any tag/geo edit render
  // twice (once for the prop change, once for the bump), and the comment used
  // to claim a matching `key` prop existed on the FileList render site — it
  // never did. Keep the single mechanism: props in, render out.
  const { t } = useTranslation();
  const {
    currentLocation,
    currentDirectoryPath,
    navigateTo,
  } = useCurrentLocationContext();
  const mapWrapperRef = useRef<HTMLDivElement>(null);

  const [trayFilter, setTrayFilter] = useState<TrayFilter>('all');
  // P3-5: tray row sort key. Persisted per-location (P1-1) so a returning
  // user keeps their preferred order across sessions.
  const [traySort, setTraySort] = useState<TraySort>('name');
  // P3-1: tray name search (local state, not persisted across sessions).
  const [nameQuery, setNameQuery] = useState('');
  const [panelOpen, setPanelOpen] = useState(true);
  const [notice, setNotice] = useState<MapiqueNotice | null>(null);

  // H.24 R4: depth now comes from the global `viewDepth` setting; entries /
  // tagsByName / geoByName props already reflect that scan, and `loading`
  // covers the in-flight state. No more local slider / per-view recursion.
  const loadingRecursive = loading;


  const { resolvedTileUrl, tileSubdomains, tileAttribution, toDisplay, fromDisplay } =
    useMapDatum(provider, tileUrl);

  // When opening a file from a subdirectory, navigate the file list to that
  // directory first so the selection is visible.
  const handleOpen = useCallback(
    (entry: DirEntry) => {
      if (currentDirectoryPath && parentDir(entry.path) !== currentDirectoryPath) {
        navigateTo(parentDir(entry.path));
      } else {
        onOpen?.(entry);
      }
    },
    [currentDirectoryPath, navigateTo, onOpen]
  );

  const [activeEntry, setActiveEntry] = useState<DirEntry | null>(null);
  // Place-lock (default ON): clicking the map does NOT place/move markers,
  // preventing accidental geo edits while panning/zooming/browsing. Toggle off
  // to place the selected/active entry.
  const [placeLocked, setPlaceLocked] = useState(true);
  // P3-2: tray row hover → bouncing marker. Transient UI state, not persisted.
  const [hoveredPath, setHoveredPath] = useState<string | null>(null);

  // P3-5: live viewport center for the `distance` sort. Pushed from the
  // Leaflet `moveend` event so panning/zooming immediately reorders the
  // tray (closest-to-center rows surface first). Starts null; falls back
  // to the initial fitBounds centroid until the user actually pans.
  const [mapCenter, setMapCenter] = useState<{ lat: number; lng: number } | null>(null);

  useMapiquePrefs({
    currentLocation,
    panelOpen,
    trayFilter,
    traySort,
    setPanelOpen,
    setTrayFilter,
    setTraySort,
  });

  const {
    allTrayEntriesRef,
    candidates,
    center,
    geoColorMap,
    knownGeo,
    locatedPaths,
    sidecars,
    trayIndexByPathRef,
    visibleTrayEntries,
    visibleTrayEntriesRef,
    zoom,
  } = useMapiqueData({
    entries,
    tagsByName,
    geoByName,
    traySort,
    trayFilter,
    nameQuery,
    mapCenter,
    toDisplay,
  });

  useHoveredPinBounce(hoveredPath, knownGeo);

  const {
    selected,
    setSelected,
    selectAnchorRef,
    selectRow,
    selectAllState,
    toggleSelectAll,
  } = useTraySelection({
    visibleTrayEntries,
    visibleTrayEntriesRef,
    trayFilter,
    nameQuery,
    entries,
    activeEntry,
    setActiveEntry,
  });

  const canEdit = !readOnly;

  const { extractingActive, handleRefreshExifCache } = useLazyExif({
    candidates,
    sidecars,
    readOnly,
    onGpsFound,
    setNotice,
    currentLocation,
    currentDirectoryPath,
  });

  const { saving, error, handleSave, handleSaveAs, onCopyToClipboard, onCopyCoordinates } =
    useMapExport({ mapWrapperRef, currentLocation, setNotice });

  const {
    ctxMenu,
    setCtxMenu,
    handleMapContextMenu,
    handleTrayContextMenu,
    handleMarkerContextMenu,
    handleContextMenu,
  } = useMapiqueContextMenu({ geoByName, tagsByName });

  // H.26 P0-1: make the tray entry active and open the detail panel so the user
  // can edit tags inline.
  const handleEditTags = useCallback((entry: DirEntry) => {
    setActiveEntry(entry);
    setPanelOpen(true);
  }, []);

  // H.26 P0-1: reveal the entry in the OS file manager.
  const handleReveal = useCallback((entry: DirEntry) => {
    void ipcApi.revealAndSelect(entry.path).catch((e) => {
      // Nothing happened visually when the native reveal failed (path gone,
      // permission) — say so instead of leaving a dead click.
      setNotice({ message: e instanceof Error ? e.message : String(e) });
    });
  }, []);

  const selectedEntries = useMemo(
    () => visibleTrayEntries.filter((e) => selected.has(e.path)),
    [visibleTrayEntries, selected]
  );
  const selectedCount = selected.size;

  const {
    undoStack,
    applySetGeo,
    applyClearGeo,
    handleUndo,
    handleSetLocationForSelection,
    handleClearLocationForSelection,
  } = useGeoUndo({
    geoByName,
    onSetGeo,
    onClearGeo,
    currentDirectoryPath,
    setNotice,
    canEdit,
    selectedCount,
    selectedEntries,
    fromDisplay,
  });

  const { lastDragEndAtRef, handleMapClick, handleMarkerClick, handleMarkerDragEnd } =
    useMarkerHandlers({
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
    });

  const activeGeo = activeEntry ? geoByName.get(activeEntry.path) ?? null : null;
  const activeTags = activeEntry ? tagsByName.get(activeEntry.path) ?? [] : [];

  const emptyHint =
    !extractingActive && knownGeo.length === 0
      ? candidates.length === 0
        ? t('noGeoMedia')
        : t('noGpsData')
      : null;

  return (
    <Box
      data-testid="mapique-view"
      onContextMenu={handleContextMenu}
      sx={{ height: '100%', width: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}
    >
      {/* P3-2: tray-row hover → bouncing marker. The class is toggled by an
          effect above on the corresponding Leaflet marker DOM element. */}
      <style>
        {`@keyframes whalePinBounce {
            0%, 100% { transform: translateY(0); }
            50%      { transform: translateY(-6px); }
          }
          .whale-pin-bounce {
            animation: whalePinBounce 200ms ease-out 2;
          }`}
      </style>
      <MapiqueToolbar
        t={t}
        saving={saving}
        loadingRecursive={loadingRecursive}
        readOnly={readOnly}
        extractingActive={extractingActive}
        hasLocation={Boolean(currentLocation?.path)}
        onSave={handleSave}
        onSaveAs={handleSaveAs}
        onCopyMap={onCopyToClipboard}
        onRefreshExif={handleRefreshExifCache}
      />

      {error ? <ErrorBanner message={error} /> : null}

      <Box sx={{ flex: 1, display: 'flex', minHeight: 0 }}>
        {/* Map area */}
      <MapiqueMap
        mapWrapperRef={mapWrapperRef}
        center={center}
        zoom={zoom}
        canEdit={canEdit}
        activeEntry={activeEntry}
        placeLocked={placeLocked}
        tileAttribution={tileAttribution}
        resolvedTileUrl={resolvedTileUrl}
        tileSubdomains={tileSubdomains}
        knownGeo={knownGeo}
        toDisplay={toDisplay}
        panelOpen={panelOpen}
        setMapCenter={setMapCenter}
        handleMapClick={handleMapClick}
        lastDragEndAtRef={lastDragEndAtRef}
        handleMapContextMenu={handleMapContextMenu}
        selected={selected}
        geoColorMap={geoColorMap}
        handleMarkerClick={handleMarkerClick}
        handleMarkerContextMenu={handleMarkerContextMenu}
        handleMarkerDragEnd={handleMarkerDragEnd}
        thumbCache={thumbCache}
        tagsByName={tagsByName}
        tagColors={tagColors}
        groups={groups}
        t={t}
        provider={provider}
        handleOpen={handleOpen}
        loadingRecursive={loadingRecursive}
        extractingActive={extractingActive}
        candidates={candidates}
        setPanelOpen={setPanelOpen}
        emptyHint={emptyHint}
      />

      <MapiqueSidePanel
        t={t}
        nameQuery={nameQuery}
        setNameQuery={setNameQuery}
        selectAllState={selectAllState}
        toggleSelectAll={toggleSelectAll}
        visibleTrayEntries={visibleTrayEntries}
        selected={selected}
        selectedCount={selectedCount}
        selectedEntries={selectedEntries}
        trayFilter={trayFilter}
        setTrayFilter={setTrayFilter}
        traySort={traySort}
        setTraySort={setTraySort}
        placeLocked={placeLocked}
        setPlaceLocked={setPlaceLocked}
        setPanelOpen={setPanelOpen}
        loadingRecursive={loadingRecursive}
        activeEntry={activeEntry}
        locatedPaths={locatedPaths}
        geoColorMap={geoColorMap}
        thumbCache={thumbCache}
        selectRow={selectRow}
        handleOpen={handleOpen}
        onDelete={onDelete}
        setSelected={setSelected}
        handleTrayContextMenu={handleTrayContextMenu}
        setHoveredPath={setHoveredPath}
        activeGeo={activeGeo}
        activeTags={activeTags}
        canEdit={canEdit}
        tagsByName={tagsByName}
        tagColors={tagColors}
        groups={groups}
        onAddTag={onAddTag}
        onRemoveTag={onRemoveTag}
        onClearGeo={onClearGeo}
        applyClearGeo={applyClearGeo}
        setNotice={setNotice}
      />

      <MapiqueContextMenu
        ctx={ctxMenu}
        onClose={() => setCtxMenu(null)}
        t={t}
        onOpen={handleOpen}
        onReveal={handleReveal}
        onEditTags={handleEditTags}
        onClearGeo={onClearGeo}
        onCopyCoordinates={onCopyCoordinates}
        onDelete={onDelete}
        onSave={handleSave}
        onSaveAs={handleSaveAs}
        onCopyMap={onCopyToClipboard}
        onSetLocationForSelection={handleSetLocationForSelection}
        onClearLocationForSelection={handleClearLocationForSelection}
        selectedCount={selectedCount}
        canEdit={canEdit}
      />

      <Snackbar
        open={notice !== null}
        autoHideDuration={2000}
        onClose={(_, reason) => {
          if (reason === 'clickaway') return;
          setNotice(null);
        }}
        message={notice?.message}
        action={
          notice?.undoable ? (
            <Button
              color="primary"
              size="small"
              onClick={handleUndo}
              disabled={!undoStack.canUndo}
            >
              {t('mapiqueUndo')}
            </Button>
          ) : null
        }
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      />
    </Box>
  </Box>
  );
}
