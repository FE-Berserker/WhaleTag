import { Box, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';

/**
 * The toolbar's selection caption: how many selected rows the bulk commands
 * will act on, plus — separately — how many selected rows the active
 * tag/search filter hides (those are never included in a bulk command).
 * Renders nothing when both counts are zero.
 */
export function SelectionSummary({
  selectedCount,
  hiddenSelectedCount,
}: {
  selectedCount: number;
  hiddenSelectedCount: number;
}) {
  const { t } = useTranslation();
  if (selectedCount + hiddenSelectedCount === 0) return null;
  return (
    <Box
      sx={{
        minWidth: 132,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        justifyContent: 'center',
      }}
    >
      <Typography variant="caption" color="text.secondary">
        {t('nSelected', { count: selectedCount })}
      </Typography>
      {hiddenSelectedCount > 0 ? (
        <Typography variant="caption" color="text.secondary">
          {t('nSelectedHidden', { count: hiddenSelectedCount })}
        </Typography>
      ) : null}
    </Box>
  );
}
