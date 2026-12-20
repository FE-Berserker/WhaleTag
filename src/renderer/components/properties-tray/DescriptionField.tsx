import type { Dispatch, SetStateAction } from 'react';
import { Box, TextField, Typography } from '@mui/material';
import type { TFunction } from 'i18next';

import { isImeComposing } from '../ime-guard';

/** The multi-line description; saved on blur and on Ctrl+Enter. */
export function DescriptionField({
  desc,
  setDesc,
  handleDescFocus,
  handleDescBlur,
  handleSaveDescription,
  readOnly,
  t,
}: {
  desc: string;
  setDesc: Dispatch<SetStateAction<string>>;
  handleDescFocus: () => void;
  handleDescBlur: () => void;
  handleSaveDescription: () => Promise<void>;
  readOnly: boolean;
  t: TFunction;
}) {
  return (
    <Box>
      <Typography variant="caption" color="text.secondary">
        {t('description')}
      </Typography>
      <TextField
        multiline
        fullWidth
        minRows={3}
        maxRows={8}
        value={desc}
        onChange={(e) => setDesc(e.target.value)}
        onFocus={handleDescFocus}
        onBlur={handleDescBlur}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return;
          if (e.key === 'Enter' && e.ctrlKey) {
            void handleSaveDescription();
          }
        }}
        placeholder={t('noDescription')}
        disabled={readOnly}
        sx={{ mt: 0.5 }}
      />
    </Box>
  );
}
