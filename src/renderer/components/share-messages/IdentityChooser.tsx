import { useTranslation } from 'react-i18next';
import { Button, MenuItem, Stack, TextField, Typography } from '@mui/material';

import type { ShareMessagesView } from '../../../shared/share-messages';

interface IdentityChooserProps {
  participants: ShareMessagesView['participants'];
  /** The account picked in the chooser; '' until one is. */
  choice: string;
  setChoice: (choice: string) => void;
  busy: boolean;
  identity: string | null;
  /** Sets the account picked as the one this WhaleTag posts as. */
  choose: () => Promise<void>;
  setRechoose: (rechoose: boolean) => void;
}

/**
 * Asks which account this WhaleTag posts as, on somebody else's share — or
 * lets the account be changed there.
 */
export function IdentityChooser({
  participants,
  choice,
  setChoice,
  busy,
  choose,
  identity,
  setRechoose,
}: IdentityChooserProps) {
  const { t } = useTranslation();
  return (
    <Stack spacing={1}>
      <Typography variant="body2" color="text.secondary">
        {t('msgChooseHint')}
      </Typography>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <TextField
          select
          size="small"
          label={t('msgChooseLabel')}
          value={choice}
          onChange={(e) => setChoice(e.target.value)}
          sx={{ minWidth: 160 }}
          data-testid="share-message-identity"
        >
          {participants
            .filter((p) => p.role !== 'owner')
            .map((p) => (
              <MenuItem key={p.name} value={p.name}>
                {p.name}
              </MenuItem>
            ))}
        </TextField>
        <Button
          variant="contained"
          size="small"
          disabled={choice === '' || busy}
          onClick={() => void choose()}
        >
          {t('msgChooseConfirm')}
        </Button>
        {identity !== null ? (
          <Button size="small" onClick={() => setRechoose(false)}>
            {t('cancel')}
          </Button>
        ) : null}
      </Stack>
    </Stack>
  );
}
