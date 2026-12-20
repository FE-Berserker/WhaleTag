/**
 * The two ECharts options of the tag-cloud perspective, as pure functions:
 * the wordCloud series and the co-occurrence heatmap. Built from what
 * `cloudData` hands over and the theme; they hold no state.
 */
import type { TFunction } from 'i18next';
import type { Theme } from '@mui/material/styles';
import type { TagCooccurrenceMatrix } from '../../domain/tagcloud';
import { escapeHtml } from '-/services/escape-html';
import { type CloudShape, type TagCloudWordParam } from './model';
import type { CloudWord } from './cloudData';

export interface CloudOptionSource {
  words: CloudWord[];
  shape: CloudShape;
  /** The font-size band `[smallest, largest]` in px, scaled off the container. */
  sizeRange: [number, number];
  layoutAnimation: boolean;
  /** The tag filtered by, drawn white; null when no tag is active. */
  activeTag: string | null;
  fallbackColor: string;
  t: TFunction;
}

/** The wordCloud series: the words laid out in the chosen shape, the active tag in white, a tooltip with the file count. */
export function buildCloudOption({
  words,
  shape,
  sizeRange,
  layoutAnimation,
  activeTag,
  fallbackColor,
  t,
}: CloudOptionSource) {
  return {
  tooltip: {
    show: true,
    formatter: (params: TagCloudWordParam) =>
      `${escapeHtml(params.name)}<br/>${t('tagCloudCount', { count: params.data?.count ?? 0 })}`,
  },
  series: [
    {
      type: 'wordCloud',
      shape,
      left: 'center',
      top: 'center',
      width: '96%',
      height: '92%',
      sizeRange,
      rotationRange: [0, 0],
      gridSize: 10,
      drawOutOfBound: false,
      shrinkToFit: true,
      layoutAnimation,
      textStyle: {
        fontWeight: 600,
        color: (params: TagCloudWordParam) =>
          params.data?.rawTag === activeTag
            ? '#ffffff'
            : params.data?.color ?? fallbackColor,
      },
      emphasis: {
        textStyle: { fontWeight: 800 },
      },
      data: words,
    },
  ],
  };
}

export interface MatrixOptionSource {
  matrixData: TagCooccurrenceMatrix;
  matrixLabels: string[];
  theme: Theme;
  t: TFunction;
}

/**
 * ECharts heatmap option for the co-occurrence matrix view. Uses the same
 * localized tag labels as the cloud and shares the chart ref / export path.
 */
export function buildMatrixOption({ matrixData, matrixLabels, theme, t }: MatrixOptionSource) {
  const { tags, matrix } = matrixData;
  const data: [number, number, number][] = [];
  let maxCount = 0;
  for (let i = 0; i < tags.length; i += 1) {
    for (let j = 0; j < tags.length; j += 1) {
      const count = matrix[i]?.[j] ?? 0;
      data.push([i, j, count]);
      if (count > maxCount) maxCount = count;
    }
  }
  return {
    tooltip: {
      // ECharts passes the raw series datum of the hovered cell. Read it
      // defensively: the formatter signature is a union of every series
      // shape, and only the `[x, y, value]` triple matters here.
      formatter: (params: unknown) => {
        const datum = (params as { data?: unknown }).data;
        if (!Array.isArray(datum) || datum.length < 3) {
          return '';
        }
        const i = Number(datum[0]);
        const j = Number(datum[1]);
        const count = Number(datum[2]);
        if (i === j) {
          return `${escapeHtml(matrixLabels[i])}<br/>${t('tagCloudCount', { count })}`;
        }
        return `${escapeHtml(matrixLabels[i])} + ${escapeHtml(matrixLabels[j])}<br/>${t('tagCloudCooccurrenceCount', { count })}`;
      },
    },
    grid: { top: 16, right: 16, bottom: 128, left: 128 },
    xAxis: {
      type: 'category',
      data: matrixLabels,
      splitArea: { show: true },
      axisLabel: { rotate: 45, interval: 0 },
    },
    yAxis: {
      type: 'category',
      data: matrixLabels,
      splitArea: { show: true },
      axisLabel: { interval: 0 },
    },
    visualMap: {
      min: 0,
      max: Math.max(1, maxCount),
      calculable: true,
      orient: 'horizontal',
      left: 'center',
      bottom: 16,
      itemWidth: 16,
      itemHeight: 80,
      inRange: {
        color: [
          theme.palette.background.paper,
          theme.palette.primary.light,
          theme.palette.primary.main,
          theme.palette.primary.dark,
        ],
      },
    },
    series: [
      {
        type: 'heatmap',
        data,
        label: { show: true, fontSize: 10 },
        emphasis: {
          itemStyle: { shadowBlur: 8, shadowColor: 'rgba(0,0,0,0.5)' },
        },
      },
    ],
  };
}
