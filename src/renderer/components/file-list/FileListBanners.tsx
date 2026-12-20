import { Alert, Box, Typography } from '@mui/material';
import type { TFunction } from 'i18next';

import {
  MAX_DIRECTORY_ENTRIES,
  MAX_RECURSIVE_ENTRIES,
} from '../../../shared/recursive-limits';
import { SidecarIssuesAlert } from './SidecarIssuesAlert';
import type { HandleRecoverSidecar } from './useSidecarRecovery';
import type { SidecarIssue } from '../../../shared/ipc-types';

export interface FileListBannersProps {
  /** An OS-file drag is over the list area. */
  isFileOver: boolean;
  sidecarIssues: SidecarIssue[];
  readOnly: boolean;
  onNavigate: (dirPath: string) => void;
  onRecover: HandleRecoverSidecar;
  recursiveTruncated: boolean;
  flatTruncated: boolean;
  t: TFunction;
  /** `i18n.language` — picks the number format of the truncation limits. */
  language: string;
}

/**
 * The strip between the folder background and the list header (P2 FileList
 * split — moved verbatim out of `FileList.tsx`): the external-drop overlay,
 * the corrupt-sidecar alert, and the two "listing truncated" warnings.
 */
export default function FileListBanners({
  isFileOver,
  sidecarIssues,
  readOnly,
  onNavigate,
  onRecover,
  recursiveTruncated,
  flatTruncated,
  t,
  language,
}: FileListBannersProps) {
  return (
    <>
      {/* Overlay shown while dragging external files over the area. */}
      {isFileOver ? (
        <Box
          sx={{
            position: 'absolute',
            inset: 0,
            zIndex: 5,
            pointerEvents: 'none',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            bgcolor: 'action.hover',
            border: 2,
            borderStyle: 'dashed',
            borderColor: 'primary.main',
            borderRadius: 1,
          }}
        >
          <Typography variant="h6" color="primary">
            {t('dropToImport')}
          </Typography>
        </Box>
      ) : null}
      <SidecarIssuesAlert
        issues={sidecarIssues}
        readOnly={readOnly}
        onNavigate={onNavigate}
        onRecover={onRecover}
      />
      {recursiveTruncated ? (
        <Alert severity="warning" sx={{ borderRadius: 0 }}>
          {t('recursiveEntriesTruncated', {
            limit: new Intl.NumberFormat(language).format(MAX_RECURSIVE_ENTRIES),
          })}
        </Alert>
      ) : null}
      {flatTruncated ? (
        <Alert severity="warning" sx={{ borderRadius: 0 }}>
          {t('flatEntriesTruncated', {
            limit: new Intl.NumberFormat(language).format(MAX_DIRECTORY_ENTRIES),
          })}
        </Alert>
      ) : null}
    </>
  );
}
