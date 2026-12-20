import {
  CircularProgress,
  IconButton,
  InputAdornment,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import RefreshIcon from '@mui/icons-material/Refresh';
import AccountTreeIcon from '@mui/icons-material/AccountTree';
import SaveIcon from '@mui/icons-material/Save';
import DriveFileMoveIcon from '@mui/icons-material/DriveFileMove';
import SearchIcon from '@mui/icons-material/Search';
import CloseIcon from '@mui/icons-material/Close';
import UnfoldMoreIcon from '@mui/icons-material/UnfoldMore';
import UnfoldLessIcon from '@mui/icons-material/UnfoldLess';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import type { TFunction } from 'i18next';
import type { FilterMode, FolderVizType } from '../../domain/folderviz';

export interface FolderVizToolbarProps {
  t: TFunction;
  vizType: FolderVizType;
  onVizTypeChange: (next: FolderVizType) => void;
  filterMode: FilterMode;
  onFilterModeChange: (next: FilterMode) => void;
  /** Raw search input; the owner defers it before it reaches the chart. */
  query: string;
  onQueryChange: (next: string) => void;
  /** A recursive scan is in flight (disables every action, dims the chart). */
  loading: boolean;
  /** A tree was projected, i.e. the chart has something to draw or capture. */
  hasTree: boolean;
  /** Size of the per-folder "hidden files" set; 0 disables 全部展开. */
  hiddenCount: number;
  saving: boolean;
  readOnly: boolean;
  onExpandAllFiles: () => void;
  onCollapseAllFiles: () => void;
  onRefresh: () => void;
  onCopyToClipboard: () => void | Promise<void>;
  onSave: () => void | Promise<void>;
  onSaveAs: () => void | Promise<void>;
}

/**
 * FolderViz toolbar: chart type, mode filter, in-tree search, the global
 * expand / collapse-file toggles, refresh and the three export buttons.
 * Stateless — every value and action comes in through props.
 */
export default function FolderVizToolbar({
  t,
  vizType,
  onVizTypeChange,
  filterMode,
  onFilterModeChange,
  query,
  onQueryChange,
  loading,
  hasTree,
  hiddenCount,
  saving,
  readOnly,
  onExpandAllFiles,
  onCollapseAllFiles,
  onRefresh,
  onCopyToClipboard,
  onSave,
  onSaveAs,
}: FolderVizToolbarProps) {
  return (
    <Stack
      direction="row"
      sx={{
        alignItems: 'center',
        gap: 2,
        flexShrink: 0,
        flexWrap: 'wrap',
      }}
    >
      <AccountTreeIcon color="action" />
      <Typography variant="subtitle1" sx={{ fontWeight: 500 }}>
        {t('folderViz')}
      </Typography>

      <ToggleButtonGroup
        size="small"
        exclusive
        value={vizType}
        onChange={(_e, value: FolderVizType | null) => {
          if (value) onVizTypeChange(value);
        }}
      >
        <ToggleButton value="tree">{t('folderVizTree')}</ToggleButton>
        <ToggleButton value="radial">{t('folderVizRadial')}</ToggleButton>
        <ToggleButton value="treemap">{t('folderVizTreemap')}</ToggleButton>
        <ToggleButton value="sunburst">{t('folderVizSunburst')}</ToggleButton>
      </ToggleButtonGroup>

      <ToggleButtonGroup
        size="small"
        exclusive
        value={filterMode}
        onChange={(_e, value: FilterMode | null) => {
          if (value) onFilterModeChange(value);
        }}
        aria-label={t('folderVizFilterAll')}
      >
        <ToggleButton value="all">{t('folderVizFilterAll')}</ToggleButton>
        <ToggleButton value="dir">{t('folderVizFilterDir')}</ToggleButton>
        <ToggleButton value="file">{t('folderVizFilterFile')}</ToggleButton>
      </ToggleButtonGroup>

      <TextField
        size="small"
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        placeholder={t('folderVizSearch')}
        sx={{ width: 180, flexShrink: 0 }}
        slotProps={{
          htmlInput: { 'aria-label': t('folderVizSearch') },
          input: {
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon fontSize="small" />
              </InputAdornment>
            ),
            endAdornment: query ? (
              <InputAdornment position="end">
                <Tooltip title={t('folderVizSearchClear')}>
                  <IconButton
                    size="small"
                    edge="end"
                    onClick={() => onQueryChange('')}
                    aria-label={t('folderVizSearchClear')}
                  >
                    <CloseIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </InputAdornment>
            ) : null,
          },
        }}
      />

      <Tooltip title={t('folderVizExpandAll')}>
        <span>
          <IconButton
            size="small"
            // "Show all files everywhere" — clears the per-folder hidden
            // set. Mirrors the right-click "展开此文件夹的文件" but at
            // global scope.
            onClick={onExpandAllFiles}
            disabled={loading || !hasTree || hiddenCount === 0}
            aria-label={t('folderVizExpandAll')}
          >
            <UnfoldMoreIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>

      <Tooltip title={t('folderVizCollapseAll')}>
        <span>
          <IconButton
            size="small"
            // "Hide all files in the entire tree" — walks the tree and
            // adds every directory to the hidden set. Mirrors the
            // right-click "折叠此文件夹的文件" but at global scope.
            onClick={onCollapseAllFiles}
            disabled={loading || !hasTree}
            aria-label={t('folderVizCollapseAll')}
          >
            <UnfoldLessIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>

      <Tooltip title={t('folderVizRefresh')}>
        <span>
          <IconButton
            size="small"
            onClick={onRefresh}
            disabled={loading}
            aria-label={t('folderVizRefresh')}
          >
            {loading ? (
              <CircularProgress size={18} />
            ) : (
              <RefreshIcon fontSize="small" />
            )}
          </IconButton>
        </span>
      </Tooltip>

      <Tooltip title={t('folderVizCopy')}>
        <span>
          <IconButton
            size="small"
            onClick={() => void onCopyToClipboard()}
            disabled={saving || loading || !hasTree || readOnly}
            aria-label={t('folderVizCopy')}
          >
            <ContentCopyIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>

      <Tooltip title={t('save')}>
        <span>
          <IconButton
            size="small"
            onClick={() => void onSave()}
            disabled={saving || loading || !hasTree || readOnly}
          >
            <SaveIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>

      <Tooltip title={t('saveTo')}>
        <span>
          <IconButton
            size="small"
            onClick={() => void onSaveAs()}
            disabled={saving || loading || !hasTree || readOnly}
          >
            <DriveFileMoveIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
    </Stack>
  );
}
