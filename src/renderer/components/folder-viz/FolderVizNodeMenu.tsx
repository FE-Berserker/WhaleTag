import { Divider, ListItemIcon, ListItemText, Menu, MenuItem } from '@mui/material';
import LoginIcon from '@mui/icons-material/Login';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import LaunchIcon from '@mui/icons-material/Launch';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import ImageIcon from '@mui/icons-material/Image';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import VisibilityIcon from '@mui/icons-material/Visibility';
import type { TFunction } from 'i18next';
import type { FolderVizNodeContext } from './useFolderVizNodeActions';

export interface FolderVizNodeMenuProps {
  t: TFunction;
  /** Right-clicked node; null keeps the Menu closed. */
  nodeCtx: FolderVizNodeContext | null;
  onClose: () => void;
  hiddenFilesInFolders: Set<string>;
  readOnly: boolean;
  onEnterDir: () => void;
  onToggleFolderFiles: () => void;
  onOpenFile: () => void;
  onOpenWithDefaultApp: () => void;
  onReveal: () => void;
  onSetThumb: () => void;
}

/**
 * Per-node right-click menu (plan §H.20 A). Directory nodes get 进入 / 折叠
 * (or 展开) files / 在资源管理器中显示 / 设置文件夹缩略图; file nodes get
 * 打开 / 用默认应用打开 / 在资源管理器中显示. Stateless — the owner holds
 * the anchor and the actions.
 */
export default function FolderVizNodeMenu({
  t,
  nodeCtx,
  onClose,
  hiddenFilesInFolders,
  readOnly,
  onEnterDir,
  onToggleFolderFiles,
  onOpenFile,
  onOpenWithDefaultApp,
  onReveal,
  onSetThumb,
}: FolderVizNodeMenuProps) {
  return (
    <Menu
      open={nodeCtx !== null}
      onClose={onClose}
      anchorReference="anchorPosition"
      anchorPosition={
        nodeCtx
          ? { top: nodeCtx.y, left: nodeCtx.x }
          : undefined
      }
    >
      {nodeCtx?.isDirectory ? (
        <>
          <MenuItem onClick={onEnterDir} disabled={readOnly}>
            <ListItemIcon>
              <LoginIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t('folderVizEnterDir')}</ListItemText>
          </MenuItem>
          {/* Per-folder "hide files" toggle (plan §H.20 E re-scoped).
              Single menu item that flips based on the folder's current
              state — no need to show both at once. */}
          <MenuItem onClick={onToggleFolderFiles}>
            <ListItemIcon>
              {hiddenFilesInFolders.has(nodeCtx.path) ? (
                <VisibilityIcon fontSize="small" />
              ) : (
                <VisibilityOffIcon fontSize="small" />
              )}
            </ListItemIcon>
            <ListItemText>
              {hiddenFilesInFolders.has(nodeCtx.path)
                ? t('folderVizExpandFolder')
                : t('folderVizCollapseFolder')}
            </ListItemText>
          </MenuItem>
        </>
      ) : (
        <MenuItem onClick={onOpenFile}>
          <ListItemIcon>
            <OpenInNewIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t('open')}</ListItemText>
        </MenuItem>
      )}
      {!nodeCtx?.isDirectory && (
        <MenuItem onClick={onOpenWithDefaultApp}>
          <ListItemIcon>
            <LaunchIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t('openWithDefaultApp')}</ListItemText>
        </MenuItem>
      )}
      <MenuItem onClick={onReveal}>
        <ListItemIcon>
          <FolderOpenIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText>{t('revealInExplorer')}</ListItemText>
      </MenuItem>
      {nodeCtx?.isDirectory && (
        <>
          <Divider />
          <MenuItem onClick={onSetThumb} disabled={readOnly}>
            <ListItemIcon>
              <ImageIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t('setFolderThumbnail')}</ListItemText>
          </MenuItem>
        </>
      )}
    </Menu>
  );
}
