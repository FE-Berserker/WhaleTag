/**
 * What the cloud and the matrix draw, before any ECharts option is built:
 * the words (one per distinct tag, sized by the square root of how many files
 * carry it), the tag co-occurrence matrix, its axis labels, and the words
 * left after the search box. Pure functions over the handler bag's data, and
 * one hook that memoizes them the way `TagCloudView` used to inline.
 */
import { useMemo } from 'react';
import type { TFunction } from 'i18next';
import {
  tagCloudData,
  tagCooccurrenceMatrix,
  type TagCategory,
  type TagCooccurrenceMatrix,
} from '../../domain/tagcloud';
import { getTagColor } from '../../domain/tag-colors';
import { FILTERABLE_CATEGORIES } from '../../domain/perspective-prefs';
import type { TagGroup } from '../../domain/tag-library';
import { geoTagDisplayLabel, tagDisplayLabel } from '-/services/tag-display';
import { MATRIX_TAG_LIMIT } from './model';

/** A word of the cloud: its display name, the sizing value, the raw count, the stored tag and its color. */
export interface CloudWord {
  name: string;
  value: number;
  count: number;
  rawTag: string;
  color: string;
}

/** The files shown and what is known about their tags. */
export interface TagListsSource {
  entries: ReadonlyArray<{ path: string }>;
  tagsByName: Map<string, string[]>;
}

export interface CloudWordsSource extends TagListsSource {
  tagColors: Record<string, string>;
  groups: TagGroup[];
  /** The categories whose tags are drawn; the other filterable ones are left out. */
  shown: TagCategory[];
  /** The most words to draw. */
  maxWords: number;
  /** The color of a tag that has no color of its own (follows the theme). */
  fallbackColor: string;
  t: TFunction;
}

/** One word per distinct tag, the most frequent first, with the labels and colors the list's chips use. */
export function buildCloudWords({
  entries,
  tagsByName,
  tagColors,
  groups,
  shown,
  maxWords,
  fallbackColor,
  t,
}: CloudWordsSource): CloudWord[] {
  const lists = entries.map((e) => tagsByName.get(e.path));
  const exclude = FILTERABLE_CATEGORIES.filter((c) => !shown.includes(c));
  return tagCloudData(lists, { scale: 'sqrt', limit: maxWords, exclude }).map((d) => ({
    // P0-1: geo tags → 📍 coords (i18n key) instead of the raw `geo:lat,lng`
    // token. tagDisplayLabel handles everything else (date smart tags fall
    // through to today / this month via the smartFunctionalityOfTag branch).
    name: geoTagDisplayLabel(d.name, t) ?? tagDisplayLabel(d.name, t),
    value: d.value,
    count: d.count,
    rawTag: d.name,
    color: getTagColor(d.name, tagColors, groups) ?? fallbackColor,
  }));
}

/**
 * Square co-occurrence matrix for the matrix view. Axis labels are the top-N
 * most frequent tags after applying the same category filter as the cloud.
 */
export function buildMatrix({ entries, tagsByName, shown }: TagListsSource & { shown: TagCategory[] }): TagCooccurrenceMatrix {
  const lists = entries.map((e) => tagsByName.get(e.path));
  const exclude = FILTERABLE_CATEGORIES.filter((c) => !shown.includes(c));
  return tagCooccurrenceMatrix(lists, { limit: MATRIX_TAG_LIMIT, exclude });
}

/** The labels of the matrix's two axes: the same localized display form as the cloud words. */
export function matrixAxisLabels(tags: readonly string[], t: TFunction): string[] {
  return tags.map(
      (tag) => geoTagDisplayLabel(tag, t) ?? tagDisplayLabel(tag, t)
  );
}

/**
 * The words left after the search box. Two-stage filter so the search can
 * match the *display* label (e.g. user searches "今天" finds `today-20251223`)
 * and not just the raw stored value.
 */
export function filterWords(words: CloudWord[], search: string): CloudWord[] {
  const needle = search.trim().toLowerCase();
  if (!needle) return words;
  return words.filter((w) => w.name.toLowerCase().includes(needle));
}

export interface TagCloudDataSource extends CloudWordsSource {
  /** The search box's text (deferred by the caller so each keystroke does not re-layout the cloud). */
  search: string;
}

/** The words, the matrix, its labels and the filtered words, each recomputed only when what it reads changes. */
export function useTagCloudData({
  entries,
  tagsByName,
  tagColors,
  groups,
  shown,
  maxWords,
  fallbackColor,
  t,
  search,
}: TagCloudDataSource) {
  // One {name(label), value(sqrt), count, rawTag, color} item per distinct tag.
  const words = useMemo(
    () => buildCloudWords({ entries, tagsByName, tagColors, groups, shown, maxWords, fallbackColor, t }),
    [entries, tagsByName, tagColors, groups, shown, maxWords, t, fallbackColor]
  );

  // Square co-occurrence matrix for the matrix view. Axis labels are the top-N
  // most frequent tags after applying the same category filter as the cloud.
  const matrixData = useMemo(() => buildMatrix({ entries, tagsByName, shown }), [entries, tagsByName, shown]);

  // Labels used on both axes of the matrix (same localized display form as the
  // cloud words).
  const matrixLabels = useMemo(() => matrixAxisLabels(matrixData.tags, t), [matrixData.tags, t]);

  // P1-1 + P1-2 + P1-3: filtered list. Two-stage filter so the search box can
  // match the *display* label (e.g. user searches "今天" finds `today-20251223`)
  // and not just the raw stored value.
  const filteredWords = useMemo(() => filterWords(words, search), [words, search]);

  return { words, matrixData, matrixLabels, filteredWords };
}
