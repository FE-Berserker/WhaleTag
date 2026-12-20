import { IconButton, Tooltip } from '@mui/material';
import RemoveIcon from '@mui/icons-material/Remove';
import AddIcon from '@mui/icons-material/Add';
import { useTranslation } from 'react-i18next';

/**
 * Cell-size zoom of the grid and gallery views: one step out / one step in,
 * each disabled once its bound is reached. `FileListHeader` mounts it only for
 * those two views.
 */
export function ZoomControls({
  entrySize,
  setEntrySize,
  minEntrySize,
  maxEntrySize,
  entrySizeStep,
}: {
  entrySize: number;
  setEntrySize: (n: number) => void;
  minEntrySize: number;
  maxEntrySize: number;
  entrySizeStep: number;
}) {
  const { t } = useTranslation();
  return (
    <>
      <Tooltip title={t('zoomOut')}>
        <span>
          <IconButton
            size="small"
            disabled={entrySize <= minEntrySize}
            onClick={() =>
              setEntrySize(
                Math.max(minEntrySize, entrySize - entrySizeStep)
              )
            }
            aria-label={t('zoomOut')}
          >
            <RemoveIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Tooltip title={t('zoomIn')}>
        <span>
          <IconButton
            size="small"
            disabled={entrySize >= maxEntrySize}
            onClick={() =>
              setEntrySize(
                Math.min(maxEntrySize, entrySize + entrySizeStep)
              )
            }
            aria-label={t('zoomIn')}
          >
            <AddIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
    </>
  );
}
