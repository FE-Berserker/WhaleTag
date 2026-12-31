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

/** The header measures its own content box and picks how many views fit. */
export function ViewSwitcher({
  viewMode,
  setViewMode,
  workbench,
  layout,
}: {
  viewMode: ViewMode;
  setViewMode: (m: ViewMode) => void;
  workbench: boolean;
  layout: 'all' | 'primary' | 'menu';
}) {
  const { t } = useTranslation();

  const views: { value: ViewMode; Icon: ElementType; label: string }[] = [
    { value: 'list', Icon: ViewListIcon, label: t('viewList') },
    { value: 'grid', Icon: GridViewIcon, label: t('viewGrid') },
    { value: 'gallery', Icon: PhotoLibraryIcon, label: t('viewGallery') },
    { value: 'task', Icon: AssignmentIcon, label: t('viewTask') },
    { value: 'calendar', Icon: CalendarMonthIcon, label: t('viewCalendar') },
    { value: 'folderviz', Icon: AccountTreeIcon, label: t('viewFolderViz') },
    { value: 'mapique', Icon: MapIcon, label: t('viewMapique') },
    { value: 'tagcloud', Icon: CloudIcon, label: t('viewTagCloud') },
    { value: 'knowledge-graph', Icon: HubIcon, label: t('viewKnowledgeGraph') },
  ];
  if (workbench) {
    views.push({ value: 'workbench', Icon: DashboardIcon, label: t('viewWorkbench') });
  }
  const inlineCount = layout === 'all' ? views.length : layout === 'primary' ? 3 : 0;
  const overflow = views.slice(inlineCount);
  const active = overflow.find((v) => v.value === viewMode);
  const OverflowIcon = active?.Icon ?? MoreHorizIcon;
  const triggerLabel = layout === 'menu' ? t('actionSwitchView') : active?.label ?? t('more');
  const [viewMenuAnchor, setViewMenuAnchor] = useState<HTMLElement | null>(null);

  return (
    <>
      {inlineCount > 0 ? (
        <ToggleButtonGroup
          data-coach-target="view-switcher"
          size="small"
          exclusive
          value={viewMode}
          onChange={(_e, mode: ViewMode | null) => {
            if (mode) setViewMode(mode);
          }}
        >
          {views.slice(0, inlineCount).map(({ value, label, Icon }) => (
            <ToggleButton key={value} value={value} aria-label={label} sx={{ px: 1, py: 0.25 }}>
              <Tooltip title={label}>
                <Icon fontSize="small" />
              </Tooltip>
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      ) : null}
      {overflow.length > 0 ? (
        <>
          <Tooltip title={active?.label ?? triggerLabel}>
            <IconButton
              size="small"
              data-testid="view-overflow"
              color={active ? 'primary' : 'default'}
              aria-label={triggerLabel}
              aria-haspopup="menu"
              aria-expanded={Boolean(viewMenuAnchor)}
              onClick={(e) => setViewMenuAnchor(e.currentTarget)}
            >
              <OverflowIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <Menu
            open={Boolean(viewMenuAnchor)}
            anchorEl={viewMenuAnchor}
            onClose={() => setViewMenuAnchor(null)}
            slotProps={{ list: { dense: true } }}
          >
            {overflow.map((v) => {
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
