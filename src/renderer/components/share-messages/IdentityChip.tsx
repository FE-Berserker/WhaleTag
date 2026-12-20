import { useTranslation } from 'react-i18next';
import { Chip, Tooltip } from '@mui/material';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';

interface IdentityChipProps {
  identity: string;
  /** Whether the account is fixed here: this computer shares the folder. */
  identityLocked: boolean | undefined;
  /** Reopens the chooser. */
  openChooser: () => void;
}

/** The account this WhaleTag posts as, as a chip: one to click where it may be changed. */
export function IdentityChip({ identity, identityLocked, openChooser }: IdentityChipProps) {
  const { t } = useTranslation();
  return (
    identityLocked ? (
    <Chip
      size="small"
      variant="outlined"
      label={t('msgPostingAs', { name: identity })}
      data-testid="share-message-identity-chip"
    />
  ) : (
    <Tooltip title={t('msgChangeIdentity')}>
      <Chip
        size="small"
        variant="outlined"
        label={t('msgPostingAs', { name: identity })}
        onClick={openChooser}
        onDelete={openChooser}
        deleteIcon={<EditOutlinedIcon style={{ fontSize: 16 }} />}
        data-testid="share-message-identity-chip"
      />
    </Tooltip>
  )
  );
}
