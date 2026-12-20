import { useState, type ElementType } from 'react';
import {
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
} from '@mui/material';
import ViewListIcon from '@mui/icons-material/ViewList';
import GridViewIcon from '@mui/icons-material/GridView';
import PhotoLibraryIcon from '@mui/icons-material/PhotoLibrary';
import AssignmentIcon from '@mui/icons-material/Assignment';
import CalendarMonthIcon from '@mui/icons-material/CalendarMonth';
import AccountTreeIcon from '@mui/icons-material/AccountTree';
import MapIcon from '@mui/icons-material/Map';
import CloudIcon from '@mui/icons-material/Cloud';
import HubIcon from '@mui/icons-material/Hub';
import DashboardIcon from '@mui/icons-material/Dashboard';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import { useTranslation } from 'react-i18next';

import type { ViewMode } from '../../../shared/whale-meta';

/**
 * The perspective switcher: list / grid / gallery always inline, the
 * specialized perspectives inline while there is room (`foldViews === false`)
 * and in an overflow menu otherwise. `FileListHeader` owns the width
 * measurement that decides `foldViews`.
 */
export function ViewSwitcher({
  viewMode,
  setViewMode,
  workbench,
  foldViews,
}: {
  viewMode: ViewMode;
  setViewMode: (m: ViewMode) => void;
  workbench: boolean;
  /** True once the header is narrower than the fold threshold; the
   *  specialized perspectives then move into the overflow menu. */
  foldViews: boolean;
}) {
  const { t } = useTranslation();

  // The specialized perspectives fold into an overflow menu so the view
  // switcher never overflows the header at narrow window widths — list / grid
  // / gallery stay inline (the common file-browsing views). When a specialized
  // view is active, its icon shows on the overflow trigger (highlighted) so the
  // active perspective is always visible instead of buried in the menu. The
  // workbench is a perspective like the others; it only exists for a location
  // that takes part in folder sharing.
  const specializedViews: { value: ViewMode; Icon: ElementType; label: string }[] = [
    { value: 'task', Icon: AssignmentIcon, label: t('viewTask') },
    { value: 'calendar', Icon: CalendarMonthIcon, label: t('viewCalendar') },
    { value: 'folderviz', Icon: AccountTreeIcon, label: t('viewFolderViz') },
    { value: 'mapique', Icon: MapIcon, label: t('viewMapique') },
    { value: 'tagcloud', Icon: CloudIcon, label: t('viewTagCloud') },
    { value: 'knowledge-graph', Icon: HubIcon, label: t('viewKnowledgeGraph') },
  ];
  if (workbench) {
    specializedViews.push({ value: 'workbench', Icon: DashboardIcon, label: t('viewWorkbench') });
  }
  const activeSpecialized = specializedViews.find((v) => v.value === viewMode);
  const ActiveSpecializedIcon = activeSpecialized?.Icon;
  const [viewMenuAnchor, setViewMenuAnchor] = useState<HTMLElement | null>(null);

  return (
    <>
      {/* View toggle. Wide (workspace ≥720): every perspective inline.
          Narrow: list / grid / gallery inline + the specialized ones in the
          overflow menu so the switcher never overflows the header. */}
      <ToggleButtonGroup
        size="small"
        exclusive
        value={viewMode}
        onChange={(_e, mode: ViewMode | null) => {
          if (mode) setViewMode(mode);
        }}
      >
        <ToggleButton value="list" aria-label={t('viewList')} sx={{ px: 1, py: 0.25 }}>
          <Tooltip title={t('viewList')}>
            <ViewListIcon fontSize="small" />
          </Tooltip>
        </ToggleButton>
        <ToggleButton value="grid" aria-label={t('viewGrid')} sx={{ px: 1, py: 0.25 }}>
          <Tooltip title={t('viewGrid')}>
            <GridViewIcon fontSize="small" />
          </Tooltip>
        </ToggleButton>
        <ToggleButton value="gallery" aria-label={t('viewGallery')} sx={{ px: 1, py: 0.25 }}>
          <Tooltip title={t('viewGallery')}>
            <PhotoLibraryIcon fontSize="small" />
          </Tooltip>
        </ToggleButton>
        {!foldViews
          ? specializedViews.map((v) => {
              const Icon = v.Icon;
              return (
                <ToggleButton key={v.value} value={v.value} aria-label={v.label} sx={{ px: 1, py: 0.25 }}>
                  <Tooltip title={v.label}>
                    <Icon fontSize="small" />
                  </Tooltip>
                </ToggleButton>
              );
            })
          : null}
      </ToggleButtonGroup>
      {foldViews ? (
        <>
          {/* Overflow for the specialized perspectives. Shows the active one's
              icon (highlighted) so it's never hidden, else a "more" glyph. */}
          <Tooltip title={activeSpecialized ? activeSpecialized.label : t('more')}>
            <IconButton
              size="small"
              data-testid="view-overflow"
              color={activeSpecialized ? 'primary' : 'default'}
              aria-label={activeSpecialized ? activeSpecialized.label : t('more')}
              aria-haspopup="menu"
              onClick={(e) => setViewMenuAnchor(e.currentTarget)}
            >
              {ActiveSpecializedIcon ? (
                <ActiveSpecializedIcon fontSize="small" />
              ) : (
                <MoreHorizIcon fontSize="small" />
              )}
            </IconButton>
          </Tooltip>
          <Menu
            open={Boolean(viewMenuAnchor)}
            anchorEl={viewMenuAnchor}
            onClose={() => setViewMenuAnchor(null)}
            slotProps={{ list: { dense: true } }}
          >
            {specializedViews.map((v) => {
              const Icon = v.Icon;
              return (
                <MenuItem
                  key={v.value}
                  selected={viewMode === v.value}
                  onClick={() => {
                    setViewMode(v.value);
                    setViewMenuAnchor(null);
                  }}
                >
                  <ListItemIcon>
                    <Icon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText>{v.label}</ListItemText>
                </MenuItem>
              );
            })}
          </Menu>
        </>
      ) : null}
    </>
  );
}
