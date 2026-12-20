/**
 * Gantt toolbar — zoom picker (Day / Week / Month), quick-range presets
 * (1w / 2w / 1m / 1q), the workflow / quadrant filter Selects, the PNG
 * export cluster and the Today jump — plus the "all rows filtered" banner
 * that renders right below it (`GanttFilteredEmpty`).
 *
 * Moved verbatim out of `GanttView.tsx` (docs/19 P3-28). Purely
 * presentational: every control calls back through props, and the two
 * filter dimensions arrive as the `useGanttTagFilter` bags so the
 * "toggle is the only mutation API" invariant stays at the call site.
 *
 * The two filter Selects are multi-select with a checkmark + count chip
 * rendering, mirroring the size + look of the zoom Select. "Reset"
 * appears only when at least one dimension is partial (i.e. the user has
 * actively un-selected something) — pure default state hides it so the
 * toolbar stays compact for the common case. The "all rows filtered"
 * banner below the toolbar tells the user *why* the chart is empty when
 * they overshoot.
 *
 * `data-testid`s preserved (the view tests rely on them):
 *   - `gantt-zoom` / `gantt-zoom-day|week|month`
 *   - `gantt-range` / `gantt-range-1w|2w|1m|1q`
 *   - `gantt-filter-workflow` / `gantt-filter-workflow-<value>`
 *   - `gantt-filter-quadrant` / `gantt-filter-quadrant-<value>`
 *   - `gantt-filter-reset`
 *   - `gantt-export-save` / `gantt-export-save-as` / `gantt-export-copy`
 *   - `gantt-today` — Today button
 *   - `gantt-filtered-empty` / `gantt-filtered-empty-reset` (banner)
 */

import {
  Box,
  Button,
  FormControl,
  IconButton,
  ListItemText,
  MenuItem,
  Select,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import CheckIcon from '@mui/icons-material/Check';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DriveFileMoveIcon from '@mui/icons-material/DriveFileMove';
import FilterAltIcon from '@mui/icons-material/FilterAlt';
import SaveIcon from '@mui/icons-material/Save';
import TodayIcon from '@mui/icons-material/Today';
import type { TFunction } from 'i18next';

import { QUADRANT_COLORS, QUADRANT_VALUES } from '../../../shared/smart-tags';
import { getTagColor } from '../../domain/tag-colors';
import type { GanttZoom } from '../../domain/gantt';
import type { TagGroup } from '../../domain/tag-library';
import { isSelectionNeutral, type GanttTagFilter } from './useGanttTagFilter';
import {
  RANGE_LABEL_KEYS,
  type GanttRangePreset,
} from './useGanttRange';
import { tagDisplayLabel } from '-/services/tag-display';

export interface GanttToolbarProps {
  zoom: GanttZoom;
  setZoom: (next: GanttZoom) => void;
  range: GanttRangePreset | null;
  setRange: (next: GanttRangePreset | null) => void;
  /** Workflow stage values — the item list of the workflow filter. */
  stageValues: string[];
  workflowFilter: GanttTagFilter<string>;
  quadrantFilter: GanttTagFilter<string>;
  tagColors: Record<string, string>;
  groups: TagGroup[];
  t: TFunction;
  /** True while a capture / write is in flight — disables the three
   *  export buttons. */
  exporting: boolean;
  /** Last save / save-as failure — swaps the export tooltips to
   *  `ganttExportFail`. */
  exportError: string | null;
  handleSave: () => Promise<void>;
  handleSaveAs: () => Promise<void>;
  onCopyToClipboard: () => Promise<void>;
  /** Centers today in the scroller — also the target of the timeline's
   *  `T` shortcut. */
  scrollToToday: () => void;
}

export default function GanttToolbar({
  zoom,
  setZoom,
  range,
  setRange,
  stageValues,
  workflowFilter,
  quadrantFilter,
  tagColors,
  groups,
  t,
  exporting,
  exportError,
  handleSave,
  handleSaveAs,
  onCopyToClipboard,
  scrollToToday,
}: GanttToolbarProps) {
  return (
    <Box
      sx={{
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        gap: 1.5,
        px: 1.5,
        py: 0.5,
        borderBottom: 1,
        borderColor: 'divider',
        bgcolor: 'background.paper',
        height: 40,
      }}
    >
      <FormControl size="small" sx={{ minWidth: 96 }}>
        <Select
          data-testid="gantt-zoom"
          value={zoom}
          onChange={(e) => setZoom(e.target.value as GanttZoom)}
          inputProps={{ 'aria-label': t('ganttZoomLabel') }}
        >
          <MenuItem value="day" data-testid="gantt-zoom-day">
            {t('ganttZoomDay')}
          </MenuItem>
          <MenuItem value="week" data-testid="gantt-zoom-week">
            {t('ganttZoomWeek')}
          </MenuItem>
          <MenuItem value="month" data-testid="gantt-zoom-month">
            {t('ganttZoomMonth')}
          </MenuItem>
        </Select>
      </FormControl>

      {/* P1 #8: quick-range presets (1w / 2w / 1m / 1q). When selected,
          the range dictates the visible span; zoom still controls the
          pixel width of a day. Clicking the active preset again clears
          the override and falls back to the natural task range. */}
      <ToggleButtonGroup
        size="small"
        value={range}
        exclusive
        onChange={(_, value) => setRange((value as GanttRangePreset) ?? null)}
        aria-label={t('ganttRangeLabel')}
        data-testid="gantt-range"
      >
        {(['1w', '2w', '1m', '1q'] as GanttRangePreset[]).map((r) => (
          <ToggleButton
            key={r}
            value={r}
            data-testid={`gantt-range-${r}`}
            aria-label={t(RANGE_LABEL_KEYS[r])}
            sx={{ textTransform: 'none', px: 1.5, minWidth: 36 }}
          >
            {t(RANGE_LABEL_KEYS[r])}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>

      {/* Spacer pushes the right-side action group (filters + Today)
          to the far end of the toolbar — matches the standard pattern
          "left = orientation, right = actions". */}
      <Box sx={{ flex: 1 }} />

      {/* ─── Workflow filter (P0 #5) ───
          Multi-select dropdown; empty selection = nothing passes. */}
      <FormControl size="small" sx={{ minWidth: 130 }}>
        <Select
          multiple
          displayEmpty
          data-testid="gantt-filter-workflow"
          value={Array.from(workflowFilter.selected)}
          onChange={(e) => {
            // MUI multi-select gives us the full new value array; we
            // diff against the previous state to derive toggles, so
            // each click only writes one new prefs entry. The hook's
            // `toggle` is the public API for that; here we use
            // `setAll` for simplicity (one prefs write per menu
            // change instead of N), which is fine because the menu
            // only commits on close.
            const next = new Set(e.target.value as string[]);
            const prev = workflowFilter.selected;
            // Compute symmetric diff → call toggle once per flipped
            // value. This keeps the hook's invariant ("toggle is
            // the only mutation API") intact at the call site.
            for (const v of prev) if (!next.has(v)) workflowFilter.toggle(v);
            for (const v of next) if (!prev.has(v)) workflowFilter.toggle(v);
          }}
          inputProps={{ 'aria-label': t('ganttFilterWorkflow') }}
          renderValue={(selected) => {
            const arr = selected as string[];
            if (arr.length === 0) {
              return (
                <Typography variant="body2" color="text.disabled">
                  {t('ganttFilterNone')}
                </Typography>
              );
            }
            if (arr.length === stageValues.length) {
              return (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <FilterAltIcon fontSize="small" color="action" />
                  <Typography variant="body2">
                    {t('ganttFilterAll')}
                  </Typography>
                </Box>
              );
            }
            return (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <FilterAltIcon fontSize="small" color="primary" />
                <Typography variant="body2">{arr.length}</Typography>
              </Box>
            );
          }}
        >
          {stageValues.map((sv) => {
            const checked = workflowFilter.selected.has(sv);
            const color = getTagColor(sv, tagColors, groups);
            return (
              <MenuItem
                key={sv}
                value={sv}
                data-testid={`gantt-filter-workflow-${sv}`}
                dense
              >
                {checked ? (
                  <CheckIcon fontSize="small" sx={{ mr: 1 }} />
                ) : (
                  <Box
                    sx={{
                      width: 18,
                      height: 18,
                      mr: 1,
                      borderRadius: '50%',
                      bgcolor: color ?? 'text.disabled',
                    }}
                  />
                )}
                <ListItemText>{tagDisplayLabel(sv, t)}</ListItemText>
              </MenuItem>
            );
          })}
        </Select>
      </FormControl>

      {/* ─── Quadrant filter (P0 #6) ───
          Same multi-select pattern as workflow; the four values are
          fixed (URGENT×IMPORTANT matrix), so no `knownValues` race. */}
      <FormControl size="small" sx={{ minWidth: 130 }}>
        <Select
          multiple
          displayEmpty
          data-testid="gantt-filter-quadrant"
          value={Array.from(quadrantFilter.selected)}
          onChange={(e) => {
            const next = new Set(e.target.value as string[]);
            const prev = quadrantFilter.selected;
            for (const v of prev) if (!next.has(v)) quadrantFilter.toggle(v);
            for (const v of next) if (!prev.has(v)) quadrantFilter.toggle(v);
          }}
          inputProps={{ 'aria-label': t('ganttFilterQuadrant') }}
          renderValue={(selected) => {
            const arr = selected as string[];
            if (arr.length === 0) {
              return (
                <Typography variant="body2" color="text.disabled">
                  {t('ganttFilterNone')}
                </Typography>
              );
            }
            if (arr.length === QUADRANT_VALUES.length) {
              return (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <FilterAltIcon fontSize="small" color="action" />
                  <Typography variant="body2">
                    {t('ganttFilterAll')}
                  </Typography>
                </Box>
              );
            }
            return (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <FilterAltIcon fontSize="small" color="primary" />
                <Typography variant="body2">{arr.length}</Typography>
              </Box>
            );
          }}
        >
          {QUADRANT_VALUES.map((q) => {
            const checked = quadrantFilter.selected.has(q);
            const color = QUADRANT_COLORS[q] ?? 'text.disabled';
            return (
              <MenuItem
                key={q}
                value={q}
                data-testid={`gantt-filter-quadrant-${q}`}
                dense
              >
                {checked ? (
                  <CheckIcon fontSize="small" sx={{ mr: 1 }} />
                ) : (
                  <Box
                    sx={{
                      width: 18,
                      height: 18,
                      mr: 1,
                      borderRadius: '50%',
                      bgcolor: color,
                    }}
                  />
                )}
                <ListItemText>{tagDisplayLabel(q, t)}</ListItemText>
              </MenuItem>
            );
          })}
        </Select>
      </FormControl>

      {/* "Reset" button — visible only when at least one dimension
          has been narrowed (i.e. NOT the default "all"). Click → both
          dimensions back to "all". Persists via the hook's setAll. */}
      {(() => {
        const workflowNarrowed = !isSelectionNeutral(
          workflowFilter.selected,
          stageValues
        );
        const quadrantNarrowed = !isSelectionNeutral(
          quadrantFilter.selected,
          QUADRANT_VALUES
        );
        if (!workflowNarrowed && !quadrantNarrowed) return null;
        return (
          <Tooltip title={t('ganttFilterReset')}>
            <Button
              size="small"
              variant="text"
              onClick={() => {
                workflowFilter.setAll(stageValues);
                quadrantFilter.setAll(QUADRANT_VALUES);
              }}
              data-testid="gantt-filter-reset"
              sx={{ minWidth: 'auto', textTransform: 'none' }}
            >
              {t('ganttFilterReset')}
            </Button>
          </Tooltip>
        );
      })()}

      {/* P1 #9: PNG export cluster — mirrors Calendar's toolbar pattern.
          Capture target is the inner chart-content Box (no scrollbars). */}
      <Tooltip title={exportError ? t('ganttExportFail') : t('saveImage')}>
        <span>
          <IconButton
            size="small"
            onClick={() => void handleSave()}
            disabled={exporting}
            aria-label={t('saveImage')}
            data-testid="gantt-export-save"
          >
            <SaveIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Tooltip title={exportError ? t('ganttExportFail') : t('saveImageAs')}>
        <span>
          <IconButton
            size="small"
            onClick={() => void handleSaveAs()}
            disabled={exporting}
            aria-label={t('saveImageAs')}
            data-testid="gantt-export-save-as"
          >
            <DriveFileMoveIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Tooltip title={exportError ? t('ganttExportFail') : t('calendarCopyImage')}>
        <span>
          <IconButton
            size="small"
            onClick={() => void onCopyToClipboard()}
            disabled={exporting}
            aria-label={t('calendarCopyImage')}
            data-testid="gantt-export-copy"
          >
            <ContentCopyIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>

      <Tooltip title={t('ganttToday')}>
        <span>
          <IconButton
            size="small"
            onClick={scrollToToday}
            aria-label={t('ganttToday')}
            data-testid="gantt-today"
          >
            <TodayIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
    </Box>
  );
}

export interface GanttFilteredEmptyProps {
  workflowFilter: GanttTagFilter<string>;
  quadrantFilter: GanttTagFilter<string>;
  stageValues: string[];
  t: TFunction;
}

/** The banner under the toolbar when every scheduled row is filtered
 *  out — its Reset puts both dimensions back to "all". */
export function GanttFilteredEmpty({
  workflowFilter,
  quadrantFilter,
  stageValues,
  t,
}: GanttFilteredEmptyProps) {
  return (
    <Box
      data-testid="gantt-filtered-empty"
      sx={{
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 1.5,
        px: 2,
        py: 1,
        bgcolor: 'warning.main',
        color: 'warning.contrastText',
      }}
    >
      <Typography variant="body2">{t('ganttFilteredEmpty')}</Typography>
      <Button
        size="small"
        variant="contained"
        color="inherit"
        onClick={() => {
          workflowFilter.setAll(stageValues);
          quadrantFilter.setAll(QUADRANT_VALUES);
        }}
        data-testid="gantt-filtered-empty-reset"
        sx={{ textTransform: 'none' }}
      >
        {t('ganttFilterReset')}
      </Button>
    </Box>
  );
}
