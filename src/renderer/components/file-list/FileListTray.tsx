import { useDispatch } from 'react-redux';
import type { TFunction } from 'i18next';
import { IconButton, Tooltip } from '@mui/material';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';

import { setTrayVisible, setTrayWidth } from '-/reducers/settings';
import type { DirEntry } from '../../../shared/ipc-types';
import type { ViewMode } from '../../../shared/whale-meta';
import type { ListCommands } from '-/hooks/useListCommands';
import PropertiesTray from '-/components/PropertiesTray';
import type { ShowNotice } from './useFileListNotice';

/** The perspectives that have file rows for the properties tray to describe. */
export const trayAppliesToView = (mode: ViewMode) =>
  mode === 'list' || mode === 'grid' || mode === 'gallery';

export interface FileListTrayRevealButtonProps {
  t: TFunction;
}

/**
 * The floating button that re-opens a closed properties tray while entries
 * are selected (P2 FileList split — moved verbatim out of `FileList.tsx`).
 * Rendered inside the grid container so it floats over the rows.
 */
export function FileListTrayRevealButton({ t }: FileListTrayRevealButtonProps) {
  const dispatch = useDispatch();
  return (
    <Tooltip title={t('showProperties')}>
      <IconButton
        size="small"
        onClick={() => dispatch(setTrayVisible(true))}
        sx={{
          position: 'absolute',
          top: 12,
          right: 12,
          zIndex: 10,
          bgcolor: 'background.paper',
          boxShadow: 1,
          '&:hover': { bgcolor: 'background.paper' },
        }}
      >
        <ChevronLeftIcon fontSize="small" />
      </IconButton>
    </Tooltip>
  );
}

export interface FileListTrayProps {
  selectedEntries: DirEntry[];
  thumbCache: Map<string, string>;
  readOnly: boolean;
  /** Persisted tray width (`settings.trayWidth`). */
  width: number;
  handleOpen: (entry: DirEntry) => void;
  onDelete: ListCommands['handleDelete'];
  showNotice: ShowNotice;
}

/**
 * The properties tray beside the list (P2 FileList split — moved verbatim
 * out of `FileList.tsx`). Visibility is decided by the caller; the tray only
 * dispatches its own close / resize.
 */
export default function FileListTray({
  selectedEntries,
  thumbCache,
  readOnly,
  width,
  handleOpen,
  onDelete,
  showNotice,
}: FileListTrayProps) {
  const dispatch = useDispatch();
  return (
    <PropertiesTray
      entries={selectedEntries}
      thumbCache={thumbCache}
      readOnly={readOnly}
      width={width}
      onClose={() => dispatch(setTrayVisible(false))}
      onWidthChange={(w) => dispatch(setTrayWidth(w))}
      onOpen={handleOpen}
      onDelete={onDelete}
      onError={(msg) => showNotice(msg)}
    />
  );
}
