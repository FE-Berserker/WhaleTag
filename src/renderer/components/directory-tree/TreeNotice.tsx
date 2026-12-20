import { Alert, Snackbar } from '@mui/material';

import type { TreeNoticeState } from './useDirectoryTreeActions';

/** The tree's transient notice (copy path succeeded / failed). */
export interface TreeNoticeProps {
  notice: TreeNoticeState | null;
  onClose: () => void;
}

export function TreeNotice({ notice, onClose }: TreeNoticeProps) {
  // Snackbar: scoped to handleCopyPath's success/failure notice. Anchored
  // bottom-left to sit just under the tree (which is fixed-width 240px on the
  // window's left edge); other components (FileToolbar, FileList, etc.) keep
  // their own anchor origins so multiple snackbars coexist.
  return (
    <Snackbar
      open={notice !== null}
      autoHideDuration={2500}
      onClose={onClose}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
    >
      <Alert
        severity={notice?.kind ?? 'success'}
        variant="filled"
        onClose={onClose}
      >
        {notice?.msg ?? ''}
      </Alert>
    </Snackbar>
  );
}
