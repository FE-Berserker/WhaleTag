import {
  Box,
  CircularProgress,
  IconButton,
  Toolbar,
  Tooltip,
  Typography,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import DriveFileRenameOutlineIcon from '@mui/icons-material/DriveFileRenameOutline';
import HistoryIcon from '@mui/icons-material/History';
import SaveIcon from '@mui/icons-material/Save';
import { useTranslation } from 'react-i18next';
import type { ExtensionManifest, HostMessage } from '../../../shared/extension-types';

export interface ExtensionHostToolbarProps {
  manifest: ExtensionManifest;
  title: string;
  fileName: string;
  filePath: string;
  readOnly: boolean;
  saving: boolean;
  ready: boolean;
  loadFailed: boolean;
  onRequestRevisionHistory: () => void;
  /** Sends a host message into the extension iframe (toolbar Save). */
  postToExtension: (message: HostMessage) => void;
  /** Opens the rename prompt. */
  onRename: () => void;
  /** Closes this tab (prompts to save first when the editor is dirty). */
  onClose: () => Promise<'closed' | 'cancelled'>;
}

/**
 * Dense toolbar above an extension iframe: extension color + name, file name,
 * and - for editors - revision history and save, plus rename and close.
 */
export default function ExtensionHostToolbar({
  manifest,
  title,
  fileName,
  filePath,
  readOnly,
  saving,
  ready,
  loadFailed,
  onRequestRevisionHistory,
  postToExtension,
  onRename,
  onClose,
}: ExtensionHostToolbarProps) {
  const { t } = useTranslation();

  return (
    <Toolbar
      variant="dense"
      sx={{
        minHeight: 40,
        borderBottom: 1,
        borderColor: 'divider',
        gap: 1,
      }}
    >
      <Box
        sx={{
          width: 12,
          height: 12,
          borderRadius: '50%',
          backgroundColor: manifest.color,
          flexShrink: 0,
        }}
      />
      <Typography variant="subtitle2" noWrap sx={{ flexShrink: 0 }}>
        {title}
      </Typography>
      <Typography
        variant="body2"
        color="text.secondary"
        noWrap
        sx={{ flex: 1, minWidth: 0 }}
      >
        {fileName}
      </Typography>
      {manifest.type === 'editor' && (
        <>
          <Tooltip title={t('revisionHistory')}>
            <span>
              <IconButton
                size="small"
                onClick={onRequestRevisionHistory}
                disabled={readOnly}
              >
                <HistoryIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title={t('save')}>
            <span>
              <IconButton
                size="small"
                onClick={() =>
                  postToExtension({ type: 'requestSave', path: filePath })
                }
                // For drawio, drop `!dirty` from the disabled predicate:
                // drawio's `editor.modified` only flips to true after a
                // change AND the 1.5s autosave timer fires, so a freshly
                // opened (unmodified) file is permanently "not dirty" and
                // the button would be unpressable. `getXml` forces drawio
                // to emit XML on demand, so saving an unmodified file is
                // a no-op write, not an error. The local `dirty` indicator
                // (the dot in the close button) still works because the
                // bridge posts `contentChangedInEditor` on autosave.
                disabled={readOnly || saving || !ready || loadFailed}
              >
                {saving ? (
                  <CircularProgress size={18} />
                ) : (
                  <SaveIcon fontSize="small" />
                )}
              </IconButton>
            </span>
          </Tooltip>
        </>
      )}
      <Tooltip title={t('rename')}>
        <span>
          <IconButton
            size="small"
            data-testid="extension-rename"
            onClick={onRename}
            disabled={readOnly}
          >
            <DriveFileRenameOutlineIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Tooltip title={t('close')}>
        <IconButton
          size="small"
          data-testid="extension-close"
          onClick={() => {
            void onClose();
          }}
        >
          <CloseIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    </Toolbar>
  );
}
