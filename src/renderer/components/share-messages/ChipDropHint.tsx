import { useTranslation } from 'react-i18next';
import { Box, Paper, Typography } from '@mui/material';

/** The sheet over the panel while a share user's chip is held over it: whose turn it is to be written to. */
export function ChipDropHint({ chipName }: { chipName: string }) {
  const { t } = useTranslation();
  return (
    <Box
      data-testid="share-message-drop-hint"
      aria-hidden
      sx={{
        position: 'absolute',
        inset: 0,
        zIndex: 2,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        bgcolor: 'rgba(25, 118, 210, 0.12)',
        border: '2px dashed',
        borderColor: 'primary.main',
        borderRadius: 1,
        pointerEvents: 'none',
      }}
    >
      <Paper sx={{ px: 2, py: 1 }}>
        <Typography color="primary" variant="subtitle2">
          {t('dropToMessage', { name: chipName })}
        </Typography>
      </Paper>
    </Box>
  );
}
