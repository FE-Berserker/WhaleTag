import { useTranslation } from 'react-i18next';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Typography,
} from '@mui/material';

import type { RemovingUser } from './draft';

export interface RemoveUserDialogProps {
  /** The user whose removal waits to be confirmed; null closes the dialog. */
  removing: RemovingUser | null;
  onClose: () => void;
  /** Removes the user for good. */
  onConfirm: () => void;
}

/** Asks before a share user is removed: removing one deletes their Windows account. */
export default function RemoveUserDialog({ removing, onClose, onConfirm }: RemoveUserDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={removing !== null}
      onClose={onClose}
      aria-labelledby="win-share-remove-user-title"
    >
      <DialogTitle id="win-share-remove-user-title">
        {t('shareRemoveUserTitle', { name: removing?.name ?? '' })}
      </DialogTitle>
      <DialogContent>
        <DialogContentText>{t('shareRemoveUserBody')}</DialogContentText>
        <Box component="ul" sx={{ my: 1, pl: 3 }}>
          {(removing?.shares ?? []).map((name) => (
            <Typography component="li" key={name}>
              {name}
            </Typography>
          ))}
        </Box>
        <DialogContentText>{t('shareRemoveUserKeep')}</DialogContentText>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('cancel')}</Button>
        <Button onClick={onConfirm} color="error" variant="contained">
          {t('remove')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
