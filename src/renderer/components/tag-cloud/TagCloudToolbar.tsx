/**
 * The toolbar of the tag-cloud perspective (docs/19 P3-32): the title with
 * its summary, the view switch (cloud / matrix), the category filter, — in
 * the cloud view only — the search box, the keyboard jump list, the
 * max-words slider, the shape picker and the layout-animation switch, and
 * the three image actions. Purely presentational: every control calls back
 * through its props.
 */
import type { TFunction } from 'i18next';
import {
  Box,
  FormControl,
  IconButton,
  InputAdornment,
  InputLabel,
  MenuItem,
  Select,
  Slider,
  Stack,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import CloudIcon from '@mui/icons-material/Cloud';
import SaveIcon from '@mui/icons-material/Save';
import DriveFileMoveIcon from '@mui/icons-material/DriveFileMove';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import SearchIcon from '@mui/icons-material/Search';
import CloseIcon from '@mui/icons-material/Close';
import GridViewIcon from '@mui/icons-material/GridView';

import type { TagCategory } from '../../domain/tagcloud';
import { CATEGORY_LABEL_KEY, FILTERABLE_CATEGORIES } from '../../domain/perspective-prefs';
import {
  JUMP_LIST_SIZE,
  MAX_WORDS_OPTIONS,
  SHAPES,
  SHAPE_LABEL,
  type CloudShape,
  type TagCloudViewMode,
} from './model';
import type { CloudWord } from './cloudData';

export interface TagCloudToolbarProps {
  view: TagCloudViewMode;
  onViewChange: (view: TagCloudViewMode) => void;
  /** The categories drawn, and the setter the category filter calls with the next list. */
  shown: TagCategory[];
  onShownChange: (shown: TagCategory[]) => void;
  /** The search box's text; the clear button shows only while it is non-empty. */
  search: string;
  onSearchChange: (search: string) => void;
  /** The words the cloud draws (after the search box): counted in the summary and listed by the jump list. */
  filteredWords: CloudWord[];
  maxWordsIdx: number;
  onMaxWordsIdxChange: (index: number) => void;
  shape: CloudShape;
  onShapeChange: (shape: CloudShape) => void;
  layoutAnimation: boolean;
  onLayoutAnimationChange: (on: boolean) => void;
  /** Picking from the jump list filters by that tag. */
  onClickTag: (tag: string) => void;
  /** How many tags the matrix's axes list (the summary of the matrix view). */
  matrixTagCount: number;
  /** Whether the three image actions have nothing to export. */
  isChartEmpty: boolean;
  saving: boolean;
  loading: boolean;
  readOnly: boolean;
  onCopyToClipboard: () => void;
  onSave: () => void;
  onSaveAs: () => void;
  t: TFunction;
}

function TagCloudToolbar({
  view,
  onViewChange: setView,
  shown,
  onShownChange: setShown,
  search,
  onSearchChange: setSearch,
  filteredWords,
  maxWordsIdx,
  onMaxWordsIdxChange: setMaxWordsIdx,
  shape,
  onShapeChange: setShape,
  layoutAnimation,
  onLayoutAnimationChange: setLayoutAnimation,
  onClickTag,
  matrixTagCount,
  isChartEmpty,
  saving,
  loading,
  readOnly,
  onCopyToClipboard,
  onSave: handleSave,
  onSaveAs: handleSaveAs,
  t,
}: TagCloudToolbarProps) {
  return (
    <Stack
      direction="row"
      sx={{ alignItems: 'center', gap: 1.5, flexShrink: 0, flexWrap: 'wrap' }}
    >
      <CloudIcon color="action" />
      <Typography variant="subtitle1" sx={{ fontWeight: 500 }}>
        {t('tagCloud')}
      </Typography>
      <Typography variant="caption" color="text.secondary">
        {view === 'cloud'
          ? t('tagCloudSummary', { count: filteredWords.length })
          : t('tagCloudMatrixSummary', { count: matrixTagCount })}
      </Typography>

      <Box sx={{ flex: 1 }} />

      <ToggleButtonGroup
        size="small"
        value={view}
        exclusive
        onChange={(_e, next: TagCloudViewMode) => {
          if (next) setView(next);
        }}
        aria-label={t('tagCloudViewMode')}
      >
        <ToggleButton value="cloud" sx={{ px: 1, py: 0.25 }}>
          <CloudIcon fontSize="small" sx={{ mr: 0.5 }} />
          {t('tagCloudViewCloud')}
        </ToggleButton>
        <ToggleButton value="matrix" sx={{ px: 1, py: 0.25 }}>
          <GridViewIcon fontSize="small" sx={{ mr: 0.5 }} />
          {t('tagCloudViewMatrix')}
        </ToggleButton>
      </ToggleButtonGroup>

      <ToggleButtonGroup
        size="small"
        value={shown}
        onChange={(_e, next: TagCategory[]) => setShown(next)}
        aria-label={t('tagCloudFilter')}
      >
        {FILTERABLE_CATEGORIES.map((cat) => (
          <ToggleButton key={cat} value={cat} sx={{ px: 1, py: 0.25 }}>
            {t(CATEGORY_LABEL_KEY[cat])}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>

      {view === 'cloud' && (
        <>
          {/* P1-1: search. The TextField's clear button (×) shows only when
              non-empty; the needle is matched against the rendered label so
              searching "今天" surfaces date smart tags and "📍" surfaces geo.
              MUI v9 wants `slotProps.input.{start,end}Adornment` instead of
              the deprecated `InputProps` prop. */}
          <TextField
            size="small"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('tagCloudSearchPlaceholder')}
            sx={{ width: 180 }}
            slotProps={{
              htmlInput: { 'aria-label': t('tagCloudSearch') },
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon fontSize="small" color="action" />
                  </InputAdornment>
                ),
                endAdornment: search ? (
                  <InputAdornment position="end">
                    <IconButton
                      size="small"
                      aria-label={t('clear')}
                      onClick={() => setSearch('')}
                    >
                      <CloseIcon fontSize="small" />
                    </IconButton>
                  </InputAdornment>
                ) : null,
              },
            }}
          />

          {/* P1-5: keyboard-accessible tag picker. echarts-wordcloud renders to a
              canvas (no DOM nodes to tab to), so this Select is the a11y entry
              point — arrow keys move through the top tags, Enter activates the
              highlighted one (equivalent to clicking the word). Lists the top
              JUMP_LIST_SIZE of the *filtered* words so it tracks the search box. */}
          <FormControl size="small" sx={{ minWidth: 150 }}>
            <InputLabel id="tag-cloud-jump-label" shrink>
              {t('tagCloudJumpToTag')}
            </InputLabel>
            <Select
              labelId="tag-cloud-jump-label"
              label={t('tagCloudJumpToTag')}
              value=""
              displayEmpty
              renderValue={() => '—'}
              disabled={filteredWords.length === 0}
              onChange={(e) => {
                const tag = e.target.value;
                if (tag) onClickTag(tag);
              }}
            >
              <MenuItem value="" disabled>
                —
              </MenuItem>
              {filteredWords.slice(0, JUMP_LIST_SIZE).map((w) => (
                <MenuItem key={w.rawTag} value={w.rawTag}>
                  {`${w.name} (${w.count})`}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          {/* P1-2: max-words slider over a discrete set of options. The slider's
              numeric value is an index into MAX_WORDS_OPTIONS; the label shows
              the actual word count so the user knows what 3 means. */}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexShrink: 0, minWidth: 180 }}>
            <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
              {t('tagCloudMaxWords')}
            </Typography>
            <Slider
              size="small"
              min={0}
              max={MAX_WORDS_OPTIONS.length - 1}
              step={1}
              value={maxWordsIdx}
              onChange={(_e, v) => setMaxWordsIdx(v as number)}
              marks={MAX_WORDS_OPTIONS.map((n, i) => ({ value: i, label: String(n) }))}
              sx={{ width: 120 }}
            />
          </Box>

          {/* P1-3: shape picker. echarts-wordcloud only supports a closed set
              (no "custom path"), so we restrict the Select to that set rather
              than letting the user type a string. */}
          <FormControl size="small" sx={{ minWidth: 110 }}>
            <InputLabel id="tag-cloud-shape-label">{t('tagCloudShape')}</InputLabel>
            <Select
              labelId="tag-cloud-shape-label"
              value={shape}
              label={t('tagCloudShape')}
              onChange={(e) => setShape(e.target.value as CloudShape)}
            >
              {SHAPES.map((s) => (
                <MenuItem key={s} value={s}>{t(SHAPE_LABEL[s])}</MenuItem>
              ))}
            </Select>
          </FormControl>

          {/* P1-8: layout-animation toggle. Default ON for the pleasant reflow
              on filter changes; OFF for users who want a stable layout they can
              click through without words jumping around. */}
          <Tooltip title={t('tagCloudLayoutAnim')}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              <Typography variant="caption" color="text.secondary">
                {t('tagCloudLayoutAnim')}
              </Typography>
              <Switch
                size="small"
                checked={layoutAnimation}
                onChange={(_e, v) => setLayoutAnimation(v)}
              />
            </Box>
          </Tooltip>
        </>
      )}

      <Tooltip title={t('tagCloudCopy')}>
        <span>
          <IconButton
            size="small"
            onClick={() => void onCopyToClipboard()}
            disabled={saving || loading || isChartEmpty || readOnly}
          >
            <ContentCopyIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>

      <Tooltip title={t('saveImage')}>
        <span>
          <IconButton
            size="small"
            onClick={() => void handleSave()}
            disabled={saving || loading || isChartEmpty || readOnly}
          >
            <SaveIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>

      <Tooltip title={t('saveImageAs')}>
        <span>
          <IconButton
            size="small"
            onClick={() => void handleSaveAs()}
            disabled={saving || loading || isChartEmpty || readOnly}
          >
            <DriveFileMoveIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
    </Stack>
  );
}

export default TagCloudToolbar;
