import {
  IconButton,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
} from '@mui/material';
import LabelIcon from '@mui/icons-material/Label';
import LabelOffIcon from '@mui/icons-material/LabelOff';
import DensitySmall from '@mui/icons-material/DensitySmall';
import DensityMedium from '@mui/icons-material/DensityMedium';
import DensityLarge from '@mui/icons-material/DensityLarge';
import BorderHorizontalIcon from '@mui/icons-material/BorderHorizontal';
import ScheduleIcon from '@mui/icons-material/Schedule';
import { useTranslation } from 'react-i18next';

import type { ViewMode } from '../../../shared/whale-meta';
import type { ListRowDensity } from '-/reducers/settings';

/**
 * The view-dependent display toggles of the toolbar, in DOM order: gallery
 * tag overlay (gallery only), list-row density, zebra striping and the
 * date-format flip (list only). Each piece renders nothing outside its view,
 * which is the same gating the inline JSX applied before the split.
 */
export function DisplayToggles({
  viewMode,
  galleryShowTags,
  onToggleGalleryShowTags,
  listRowDensity,
  onChangeListRowDensity,
  listZebra,
  onToggleListZebra,
  listDateFormat,
  onToggleListDateFormat,
}: {
  viewMode: ViewMode;
  galleryShowTags: boolean;
  onToggleGalleryShowTags: () => void;
  listRowDensity: ListRowDensity;
  onChangeListRowDensity: (d: ListRowDensity) => void;
  listZebra: boolean;
  onToggleListZebra: () => void;
  listDateFormat: 'absolute' | 'relative';
  onToggleListDateFormat: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {/* Gallery tag overlay toggle. */}
      {viewMode === 'gallery' ? (
        <Tooltip title={t(galleryShowTags ? 'hideGalleryTags' : 'showGalleryTags')}>
          <IconButton
            size="small"
            color={galleryShowTags ? 'primary' : 'default'}
            onClick={onToggleGalleryShowTags}
            aria-label={t(galleryShowTags ? 'hideGalleryTags' : 'showGalleryTags')}
            aria-pressed={galleryShowTags}
          >
            {galleryShowTags ? (
              <LabelIcon fontSize="small" />
            ) : (
              <LabelOffIcon fontSize="small" />
            )}
          </IconButton>
        </Tooltip>
      ) : null}

      {/* H.23 P1-3: list-row density (compact / normal / comfortable).
          Renders only for the list view — grid / gallery have their own
          cell sizing via `entrySize`. A 3-state ToggleButtonGroup lets the
          user pick row height 32 / 56 / 72 px; the actual height comes from
          `rowHeightFromDensity` in FileList. */}
      {viewMode === 'list' ? (
        <Tooltip title={t('listRowDensity')}>
          <ToggleButtonGroup
            size="small"
            exclusive
            value={listRowDensity}
            onChange={(_e, d: 'compact' | 'normal' | 'comfortable' | null) => {
              // MUI passes `null` when the active toggle is clicked again;
              // we keep the current selection in that case (no clear).
              if (d) onChangeListRowDensity(d);
            }}
            sx={{ '& .MuiToggleButton-root': { px: 0.75, py: 0.125 } }}
          >
            <ToggleButton value="compact" aria-label={t('densityCompact')}>
              <DensitySmall fontSize="small" />
            </ToggleButton>
            <ToggleButton value="normal" aria-label={t('densityNormal')}>
              <DensityMedium fontSize="small" />
            </ToggleButton>
            <ToggleButton
              value="comfortable"
              aria-label={t('densityComfortable')}
            >
              <DensityLarge fontSize="small" />
            </ToggleButton>
          </ToggleButtonGroup>
        </Tooltip>
      ) : null}

      {/* H.23 P2-1: zebra-stripe toggle. List-only (grid has its own card
          rendering, not a per-row tint). Single IconButton that flips a
          boolean; visual style lives in Row.sx. */}
      {viewMode === 'list' ? (
        <Tooltip title={t('listZebra')}>
          <IconButton
            size="small"
            color={listZebra ? 'primary' : 'default'}
            onClick={onToggleListZebra}
            aria-label={t('listZebra')}
            aria-pressed={listZebra}
          >
            <BorderHorizontalIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      ) : null}

      {/* H.23 P2-3: relative-time toggle. List-only (grid / map etc.
          don't show a modified column). One IconButton; visual = primary
          color when 'relative' is active. */}
      {viewMode === 'list' ? (
        <Tooltip title={t('listDateFormat')}>
          <IconButton
            size="small"
            color={listDateFormat === 'relative' ? 'primary' : 'default'}
            onClick={onToggleListDateFormat}
            aria-label={t('listDateFormat')}
            aria-pressed={listDateFormat === 'relative'}
          >
            <ScheduleIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      ) : null}
    </>
  );
}
