/**
 * Constants and types of the tag-cloud perspective (docs/19 P3-32): the
 * slices of ECharts' callback params its handlers read, the option lists the
 * toolbar picks from, and the shape of the per-location preferences. Pure
 * data — nothing here touches React or ECharts.
 */
import type { TagCategory } from '../../domain/tagcloud';

/** Minimal slice of ECharts' callback params for the wordCloud series — the
 *  data item carries the tag's raw key + display color/count. */
export interface TagCloudWordParam {
  name?: string;
  value?: number;
  data?: {
    name?: string;
    value?: number;
    rawTag?: string;
    color?: string;
    count?: number;
  };
  event?: { event?: MouseEvent };
}

/** Minimal slice of ECharts' callback params for the co-occurrence heatmap
 *  (data = [row, col, count]). */
export interface MatrixCellParam {
  data?: [number, number, number];
  event?: { event?: MouseEvent };
}

/** Default font-size band (px). Used when the container hasn't been measured yet
 *  (P1-4 takes over once ResizeObserver reports the first size). */
export const SIZE_RANGE_DEFAULT: [number, number] = [14, 72];
/** Hard cap on words — even with the slider set to "Unlimited" we never hand
 *  echarts-wordcloud more than this (it gets unreadable past ~1k). */
export const MAX_WORDS_HARD_CAP = 1000;

/** Discrete options for the max-words slider (P1-2). */
export const MAX_WORDS_OPTIONS = [100, 200, 300, 500, MAX_WORDS_HARD_CAP] as const;
/** Slider step uses index positions; mark labels show the actual word counts. */
export const MAX_WORDS_DEFAULT_INDEX = 2; // 300

/** Shapes echarts-wordcloud natively supports (P1-3). */
export const SHAPES = [
  'circle',
  'square',
  'diamond',
  'triangle',
  'pentagon',
  'star',
] as const;
export type CloudShape = (typeof SHAPES)[number];

export const SHAPE_LABEL: Record<CloudShape, string> = {
  circle: 'tagCloudShapeCircle',
  square: 'tagCloudShapeSquare',
  diamond: 'tagCloudShapeDiamond',
  triangle: 'tagCloudShapeTriangle',
  pentagon: 'tagCloudShapePentagon',
  star: 'tagCloudShapeStar',
};

/**
 * Fallback color for tags with no user/group/smart-tag color. Light-on-paper
 * in light mode, light-on-ink in dark mode so uncolored words stay readable
 * either way (P0-3, plan §H.22).
 */
export const FALLBACK_COLOR_LIGHT = '#7e9cd8';
export const FALLBACK_COLOR_DARK = '#a8c0e8';

/** How many top tags the keyboard-accessible jump Select lists (P1-5). */
export const JUMP_LIST_SIZE = 50;
/** Maximum number of tags shown on the co-occurrence matrix axes. Larger values
 *  make the heatmap unreadable on normal monitors. */
export const MATRIX_TAG_LIMIT = 40;
/** The two display modes for this perspective. */
export type TagCloudViewMode = 'cloud' | 'matrix';

// localStorage key shape: `whale.tagCloud.${locationId}` → TagCloudPrefs.
// Persisted per-location (plan §H.22 P2-2, mirroring FolderViz §H.20 D) so a
// user with multiple Whale locations keeps independent cloud preferences.
export const PREFS_KEY_PREFIX = 'whale.tagCloud.';

export interface TagCloudPrefs {
  shown: TagCategory[];
  shape: CloudShape;
  maxWordsIdx: number;
  layoutAnimation: boolean;
  view?: TagCloudViewMode;
}
