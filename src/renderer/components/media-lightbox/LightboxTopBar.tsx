import { Box, IconButton, Tooltip, Typography, Stack, useTheme } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import ZoomInIcon from '@mui/icons-material/ZoomIn';
import ZoomOutIcon from '@mui/icons-material/ZoomOut';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import { useTranslation } from 'react-i18next';

export interface LightboxTopBarProps {
  /** File name of the item on show. */
  name: string;
  /** 1-based position of the item in the playlist. */
  position: number;
  /** Playlist length. */
  total: number;
  /** Videos hide the zoom controls (see `isVideo` in the markup). */
  isVideo: boolean;
  zoom: number;
  /** Whether the view is at fit — enables/disables the reset button. */
  atFit: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onClose: () => void;
}

/**
 * The lightbox's top bar: filename + counter + zoom controls + close. It is
 * lifted out of [MediaLightbox](../MediaLightbox.tsx) so the viewer's own
 * file reads as "state, loading, keyboard, markup" without the chrome.
 */
export default function LightboxTopBar({
  name,
  position,
  total,
  isVideo,
  zoom,
  atFit,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  onClose,
}: LightboxTopBarProps) {
  const theme = useTheme();
  const { t } = useTranslation();

  return (
    <Stack
      sx={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        px: 2,
        py: 1,
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        zIndex: 1,
        background:
          theme.palette.mode === 'dark'
            ? 'linear-gradient(to bottom, rgba(0,0,0,0.7), transparent)'
            : 'linear-gradient(to bottom, rgba(0,0,0,0.4), transparent)',
      }}
    >
      <Typography variant="body2" sx={{ color: 'common.white' }} noWrap>
        {name} ({position} / {total})
      </Typography>
      {/* P2-1: image-only zoom controls. Hidden for video because
          <video controls> already provides browser-native zoom/scrub and
          we don't want to compete with that UI. The percentage readout
          doubles as a reset hint — click resets via the icon button. */}
      {!isVideo && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <Tooltip title={t('zoomOut')}>
            <span>
              <IconButton
                size="small"
                onClick={onZoomOut}
                disabled={zoom <= 0.5}
                sx={{ color: 'common.white' }}
              >
                <ZoomOutIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
          <Typography
            variant="caption"
            sx={{
              color: 'common.white',
              minWidth: 44,
              textAlign: 'center',
              fontVariantNumeric: 'tabular-nums',
              opacity: 0.9,
            }}
          >
            {Math.round(zoom * 100)}%
          </Typography>
          <Tooltip title={t('zoomIn')}>
            <span>
              <IconButton
                size="small"
                onClick={onZoomIn}
                disabled={zoom >= 8}
                sx={{ color: 'common.white' }}
              >
                <ZoomInIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title={t('resetZoom')}>
            <span>
              <IconButton
                size="small"
                onClick={onResetZoom}
                disabled={atFit}
                sx={{ color: 'common.white' }}
              >
                <RestartAltIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        </Box>
      )}
      <Tooltip title={t('close')}>
        <IconButton onClick={onClose} sx={{ color: 'common.white' }}>
          <CloseIcon />
        </IconButton>
      </Tooltip>
    </Stack>
  );
}
