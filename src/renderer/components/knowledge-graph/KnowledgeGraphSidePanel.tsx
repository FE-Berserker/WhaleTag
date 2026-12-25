import type { ReactNode } from 'react';
import { Box, Divider, IconButton, Paper, Stack, Typography } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import { useTranslation } from 'react-i18next';

/**
 * Shell of the graph's right-hand column panels: a title row with a close
 * button and a body that scrolls on its own, so the column never outgrows the
 * graph area.
 */
export function KnowledgeGraphSidePanel({
  title,
  onClose,
  testId,
  children,
}: {
  title: string;
  onClose: () => void;
  testId?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Paper
      variant="outlined"
      data-testid={testId}
      sx={{ width: '100%', minWidth: 0, flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
    >
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', px: 2, py: 1.25 }}>
        <Typography variant="subtitle2" sx={{ flex: 1, minWidth: 0 }} noWrap>{title}</Typography>
        <IconButton size="small" aria-label={t('close')} onClick={onClose}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </Stack>
      <Divider />
      <Box sx={{ p: 2, overflow: 'auto', minHeight: 0, flex: '1 1 auto' }}>{children}</Box>
    </Paper>
  );
}
