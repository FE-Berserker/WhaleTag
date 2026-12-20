import type { TFunction } from 'i18next';
import type { EChartsFolderVizNode, FolderVizType } from '../../domain/folderviz';
import { escapeHtml } from '-/services/escape-html';
import { formatSize, truncate } from '-/services/format';

/** Minimal slice of ECharts' callback params used by FolderViz's tooltip /
 *  label formatters and click / context-menu handlers. We type only the
 *  fields actually read here; echarts' full CallbackDataParams lives at an
 *  unstable deep import path and these handlers don't need the rest. */
export interface FolderVizChartParam {
  name?: string;
  value?: number;
  data?: EChartsFolderVizNode;
  event?: {
    event?: {
      clientX?: number;
      clientY?: number;
      preventDefault?: () => void;
      stopPropagation?: () => void;
    };
  };
}

export interface FolderVizChartOptionInput {
  /** Series data from `buildEchartsData`; null yields the empty option. */
  echartsData: EChartsFolderVizNode | null;
  vizType: FolderVizType;
  maxDepth: number;
  t: TFunction;
  /** `theme.palette.text.primary` — label and centre-title colour. */
  textPrimary: string;
  /** `theme.palette.text.secondary` — centre summary colour. */
  textSecondary: string;
}

/**
 * Build the ECharts `option` for the selected chart type. Pure: everything
 * theme- or i18n-dependent comes in through the input, so the same input
 * always yields an equal option.
 */
export function buildChartOption({
  echartsData,
  vizType,
  maxDepth,
  t,
  textPrimary,
  textSecondary,
}: FolderVizChartOptionInput) {
  if (!echartsData) return {};

  const tooltipFormatter = (params: FolderVizChartParam) => {
    const size = params.value ?? 0;
    const count = params.data?.fileCount ?? 0;
    const lines = [
      escapeHtml(params.name),
      `${t('size')}: ${formatSize(size)}`,
    ];
    if (count > 0) lines.push(`${t('files')}: ${count}`);
    return lines.join('<br/>');
  };

  const common = {
    tooltip: {
      trigger: 'item',
      formatter: tooltipFormatter,
    },
    animationDuration: 300,
    animationDurationUpdate: 300,
  };

  if (vizType === 'tree' || vizType === 'radial') {
    return {
      ...common,
      series: [
        {
          type: 'tree',
          data: [echartsData],
          top: '5%',
          left: '5%',
          bottom: '5%',
          right: '20%',
          symbolSize: 10,
          layout: vizType === 'radial' ? 'radial' : 'orthogonal',
          orient: 'LR',
          initialTreeDepth: maxDepth,
          // For the orthogonal tree, `rotate: 0` overrides ECharts' default
          // of auto-rotating labels by the connecting branch angle
          // (see node_modules/echarts/lib/chart/tree/TreeView.js — when
          // `label.rotate` is null it sets `rotation: -rad`). In the
          // orthogonal layout, `rad` is computed from the straight
          // root→target line (not the L-shaped visual edge), so the tilt
          // accumulates for deep branches and siblings stacked at
          // different y. Radial mode is left undefined on purpose so it
          // keeps the ECharts `'tangential'` default.
          label: {
            position: vizType === 'radial' ? undefined : 'right',
            verticalAlign: 'middle',
            align: vizType === 'radial' ? undefined : 'left',
            rotate: vizType === 'radial' ? undefined : 0,
            fontSize: 12,
            color: textPrimary,
            textBorderWidth: 0,
          },
          leaves: {
            label: {
              position: vizType === 'radial' ? undefined : 'right',
              verticalAlign: 'middle',
              align: vizType === 'radial' ? undefined : 'left',
              rotate: vizType === 'radial' ? undefined : 0,
              color: textPrimary,
              textBorderWidth: 0,
            },
          },
          emphasis: { focus: 'descendant' },
          expandAndCollapse: true,
          animationDuration: 300,
          animationDurationUpdate: 300,
        },
      ],
    };
  }

  if (vizType === 'treemap') {
    // The size-weighted color is applied at the data layer (see
    // `buildEchartsData`) so each `node.itemStyle.color` is baked in. The
    // series config below only handles label / border.
    return {
      ...common,
      series: [
        {
          type: 'treemap',
          data: echartsData.children ?? [],
          breadcrumb: { show: false },
          label: {
            show: true,
            fontSize: 11,
            // Truncate long names so they don't overflow the tile
            // (plan §H.20 G). ECharts calls formatter with the data
            // item; we use `name`.
            formatter: (p: FolderVizChartParam) => truncate(p.name ?? '', 16),
          },
          itemStyle: { borderColor: '#fff', borderWidth: 1 },
          emphasis: { focus: 'ancestor' },
        },
      ],
    };
  }

  // sunburst
  // Center summary: use ECharts `graphic` to render 3 lines in the
  // donut hole — root name (truncated), total size, total file count
  // (plan §H.20 G). Data is read from the source `tree` (which is
  // the post-`buildTree` root, so values reflect any active filter).
  const rootSize = echartsData.value;
  const rootFileCount = echartsData.fileCount;
  const rootName = echartsData.name;
  return {
    ...common,
    // Reserve the inner 15% so the center summary has room.
    series: [
      {
        type: 'sunburst',
        data: echartsData.children ?? [],
        radius: ['15%', '90%'],
        label: {
          rotate: 'radial',
          fontSize: 11,
          formatter: (p: FolderVizChartParam) => truncate(p.name ?? '', 16),
        },
        // Hide labels in very thin slices — `minAngle` skips slices
        // narrower than N degrees so the label doesn't get crammed
        // into a hairline.
        minAngle: 5,
        emphasis: { focus: 'ancestor' },
      },
    ],
    graphic: [
      {
        type: 'text',
        left: 'center',
        top: '38%',
        style: {
          text: truncate(rootName, 24),
          fill: textPrimary,
          fontSize: 14,
          fontWeight: 600,
          textAlign: 'center',
        },
      },
      {
        type: 'text',
        left: 'center',
        top: '50%',
        style: {
          text: formatSize(rootSize),
          fill: textSecondary,
          fontSize: 12,
          textAlign: 'center',
        },
      },
      {
        type: 'text',
        left: 'center',
        top: '60%',
        style: {
          text: `${rootFileCount} ${t('files')}`,
          fill: textSecondary,
          fontSize: 12,
          textAlign: 'center',
        },
      },
    ],
  };
}
