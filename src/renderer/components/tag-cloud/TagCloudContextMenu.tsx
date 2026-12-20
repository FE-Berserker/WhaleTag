/**
 * The context menu of the tag-cloud perspective (docs/19 P3-32): opened by a
 * right-click anywhere on the view, at the pointer. With a word under the
 * pointer it first offers to copy that tag and to filter by it; then come
 * the three image actions, disabled while there is nothing to export.
 */
import type { TFunction } from 'i18next';
import { Menu, MenuItem, ListItemIcon, ListItemText } from '@mui/material';
import SaveIcon from '@mui/icons-material/Save';
import DriveFileMoveIcon from '@mui/icons-material/DriveFileMove';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import FilterAltIcon from '@mui/icons-material/FilterAlt';

import type { ContextMenuState } from './useTagCloudChartEvents';

export interface TagCloudContextMenuProps {
  /** Where the menu is open and the word it was opened on; null while it is closed. */
  menu: ContextMenuState | null;
  onClose: () => void;
  /** "Filter by tag" filters by the word's tag. */
  onClickTag: (tag: string) => void;
  /** Whether the image actions have nothing to export. */
  isChartEmpty: boolean;
  saving: boolean;
  loading: boolean;
  onSave: () => void;
  onSaveAs: () => void;
  onCopyToClipboard: () => void;
  t: TFunction;
}

function TagCloudContextMenu({
  menu: ctxMenu,
  onClose,
  onClickTag,
  isChartEmpty,
  saving,
  loading,
  onSave: handleSave,
  onSaveAs: handleSaveAs,
  onCopyToClipboard,
  t,
}: TagCloudContextMenuProps) {
  return (
      <Menu
        open={ctxMenu !== null}
        onClose={onClose}
        anchorReference="anchorPosition"
        anchorPosition={
          ctxMenu ? { top: ctxMenu.y, left: ctxMenu.x } : undefined
        }
      >
        {ctxMenu?.tag ? (
          // P1-6: tag-specific actions. Only shown when the right-click landed
          // on a word (echarts contextmenu handler attached the tag). Empty-
          // chart right-clicks skip these and go straight to save / copy.
          <>
            <MenuItem
              onClick={() => {
                void navigator.clipboard?.writeText(ctxMenu.tag ?? '');
                onClose();
              }}
            >
              <ListItemIcon>
                <ContentCopyIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>{t('tagCloudCopyTag')}</ListItemText>
            </MenuItem>
            <MenuItem
              onClick={() => {
                if (ctxMenu.tag) onClickTag(ctxMenu.tag);
                onClose();
              }}
            >
              <ListItemIcon>
                <FilterAltIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>{t('tagCloudFilterByTag')}</ListItemText>
            </MenuItem>
          </>
        ) : null}
        <MenuItem
          onClick={() => {
            void handleSave();
            onClose();
          }}
          disabled={saving || loading || isChartEmpty}
        >
          <ListItemIcon>
            <SaveIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t('saveImage')}</ListItemText>
        </MenuItem>
        <MenuItem
          onClick={() => {
            void handleSaveAs();
            onClose();
          }}
          disabled={saving || loading || isChartEmpty}
        >
          <ListItemIcon>
            <DriveFileMoveIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t('saveImageAs')}</ListItemText>
        </MenuItem>
        <MenuItem
          onClick={() => {
            void onCopyToClipboard();
            onClose();
          }}
          disabled={isChartEmpty}
        >
          <ListItemIcon>
            <ContentCopyIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t('tagCloudCopy')}</ListItemText>
        </MenuItem>
      </Menu>
  );
}

export default TagCloudContextMenu;
