import type { Dispatch, SetStateAction } from 'react';
import { Box, Divider, Typography } from '@mui/material';
import type { TFunction } from 'i18next';

import type { DirEntry } from '../../../shared/ipc-types';
import type { TagGroup } from '../../domain/tag-library';
import LoadingOverlay from '../perspective/LoadingOverlay';
import MapiqueTray from '../MapiqueTray';
import MapiqueFilterBar, { type SelectAllState } from './MapiqueFilterBar';
import MapiqueDetailPanel from './MapiqueDetailPanel';
import {
  PANEL_WIDTH,
  type MapiqueNotice,
  type TrayFilter,
  type TraySort,
} from './constants';

export interface MapiqueSidePanelProps {
  t: TFunction;
  nameQuery: string;
  setNameQuery: (value: string) => void;
  selectAllState: SelectAllState;
  toggleSelectAll: () => void;
  visibleTrayEntries: DirEntry[];
  selected: Set<string>;
  selectedCount: number;
  selectedEntries: DirEntry[];
  trayFilter: TrayFilter;
  setTrayFilter: (filter: TrayFilter) => void;
  traySort: TraySort;
  setTraySort: (sort: TraySort) => void;
  placeLocked: boolean;
  setPlaceLocked: Dispatch<SetStateAction<boolean>>;
  setPanelOpen: (open: boolean) => void;
  loadingRecursive: boolean;
  activeEntry: DirEntry | null;
  locatedPaths: Set<string>;
  geoColorMap: Map<string, string>;
  thumbCache: Map<string, string>;
  selectRow: (index: number, mods: { shift: boolean; ctrl: boolean }) => void;
  handleOpen: (entry: DirEntry) => void;
  onDelete?: (entries: DirEntry[]) => void;
  setSelected: Dispatch<SetStateAction<Set<string>>>;
  handleTrayContextMenu: (entry: DirEntry, x: number, y: number) => void;
  setHoveredPath: (path: string | null) => void;
  activeGeo: { lat: number; lng: number } | null;
  activeTags: string[];
  canEdit: boolean;
  tagsByName: Map<string, string[]>;
  tagColors: Record<string, string>;
  groups: TagGroup[];
  onAddTag?: (entry: DirEntry, tag: string) => void;
  onRemoveTag?: (entry: DirEntry, tag: string) => void;
  onClearGeo?: (entry: DirEntry) => void;
  applyClearGeo: (entry: DirEntry) => void;
  setNotice: (notice: MapiqueNotice | null) => void;
}

/**
 * The right-hand detail panel of the Mapique perspective: filter bar, tray and
 * the detail panel of the active / selected entries. The parent only mounts it
 * while the panel is open. Extracted from `MapiqueView.tsx` (docs/19 P3-30);
 * the JSX is unchanged.
 */
export default function MapiqueSidePanel({
  t,
  nameQuery,
  setNameQuery,
  selectAllState,
  toggleSelectAll,
  visibleTrayEntries,
  selected,
  selectedCount,
  selectedEntries,
  trayFilter,
  setTrayFilter,
  traySort,
  setTraySort,
  placeLocked,
  setPlaceLocked,
  setPanelOpen,
  loadingRecursive,
  activeEntry,
  locatedPaths,
  geoColorMap,
  thumbCache,
  selectRow,
  handleOpen,
  onDelete,
  setSelected,
  handleTrayContextMenu,
  setHoveredPath,
  activeGeo,
  activeTags,
  canEdit,
  tagsByName,
  tagColors,
  groups,
  onAddTag,
  onRemoveTag,
  onClearGeo,
  applyClearGeo,
  setNotice,
}: MapiqueSidePanelProps) {
  // Detail panel
  return (
  <Box
    sx={{
      width: PANEL_WIDTH,
      flexShrink: 0,
      borderLeft: 1,
      borderColor: 'divider',
      bgcolor: 'background.paper',
      display: 'flex',
      flexDirection: 'column',
      minHeight: 0,
    }}
  >
    <MapiqueFilterBar
      t={t}
      nameQuery={nameQuery}
      onNameQueryChange={setNameQuery}
      selectAllState={selectAllState}
      onToggleSelectAll={toggleSelectAll}
      visibleCount={visibleTrayEntries.length}
      selectedCount={selectedCount}
      trayFilter={trayFilter}
      onTrayFilterChange={setTrayFilter}
      traySort={traySort}
      onTraySortChange={setTraySort}
      placeLocked={placeLocked}
      onTogglePlaceLocked={() => setPlaceLocked((v) => !v)}
      onCollapse={() => setPanelOpen(false)}
    />

    {loadingRecursive && visibleTrayEntries.length === 0 ? (
      <LoadingOverlay label={t('loading')} />
    ) : visibleTrayEntries.length === 0 ? (
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ display: 'block', px: 1.5, py: 1 }}
      >
        {nameQuery.trim() ? t('mapiqueSearchEmpty') : t('mapiqueTrayEmptyFilter')}
      </Typography>
    ) : (
      <MapiqueTray
        entries={visibleTrayEntries}
        selected={selected}
        activeEntry={activeEntry}
        locatedPaths={locatedPaths}
        geoColorMap={geoColorMap}
        thumbCache={thumbCache}
        onSelectRow={selectRow}
        onOpen={handleOpen}
        onDelete={onDelete}
        onClearSelection={() => setSelected(new Set())}
        onSelectAll={toggleSelectAll}
        onContextMenu={handleTrayContextMenu}
        onHoverRow={setHoveredPath}
        filter={trayFilter}
        t={t}
      />
    )}

    <Divider />

    {/* Detail content */}
    <MapiqueDetailPanel
      t={t}
      selectedCount={selectedCount}
      selectedEntries={selectedEntries}
      activeEntry={activeEntry}
      activeGeo={activeGeo}
      activeTags={activeTags}
      canEdit={canEdit}
      thumbCache={thumbCache}
      tagsByName={tagsByName}
      tagColors={tagColors}
      groups={groups}
      onOpen={handleOpen}
      onAddTag={onAddTag}
      onRemoveTag={onRemoveTag}
      onClearGeo={onClearGeo}
      applyClearGeo={applyClearGeo}
      setNotice={setNotice}
    />
  </Box>
  );
}
