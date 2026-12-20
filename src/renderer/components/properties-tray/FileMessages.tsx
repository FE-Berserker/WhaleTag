import { Box, Typography } from '@mui/material';
import type { TFunction } from 'i18next';

import type { WhaleLocation } from '../../../shared/ipc-types';
import ShareMessages from '../ShareMessages';

/** The message panel of a share, for the one selected file inside it (docs/22 §8). */
export function FileMessages({
  location,
  file,
  t,
}: {
  location: WhaleLocation;
  file: string;
  t: TFunction;
}) {
  return (
    <Box>
      <Typography variant="caption" color="text.secondary">
        {t('msgFileTitle')}
      </Typography>
    <Box sx={{ mt: 0.5 }}>
      <ShareMessages
        key={`${location.path}:${file}`}
        location={location}
        file={file}
      />
    </Box>
  </Box>
  );
}
