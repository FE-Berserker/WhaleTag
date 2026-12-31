import { useMemo } from 'react';
import { useSelector } from 'react-redux';
import { SAMPLE_LOCALES, samplePackFor, type SampleLocale } from '../../shared/sample-library';
import type { WhaleLocation } from '../../shared/ipc-types';
import type { RootState } from '-/reducers';
import { basename, CASE_INSENSITIVE_FS } from '-/services/path-util';

/** The sample library once it is one of the user's locations (docs/10 §18). */
export interface SampleLibraryLocation {
  location: WhaleLocation;
  /** Content pack the library was written with — its folder names are in that language. */
  locale: SampleLocale;
}

function sameName(a: string, b: string): boolean {
  return CASE_INSENSITIVE_FS ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Finds the sample library among the locations by the folder name a pack
 * gives it (`WhaleTag Sample`, `WhaleTag 示例`, …) — the one part the user
 * does not edit when renaming the location. Pure, so the match can be
 * tested without a store. The folder name of the UI language is tried
 * first, then the other packs (a library created under another language
 * is still the sample library).
 */
export function findSampleLibraryLocation(
  items: readonly WhaleLocation[],
  uiLanguage?: string
): SampleLibraryLocation | null {
  const order: SampleLocale[] = [...SAMPLE_LOCALES].sort((a, b) =>
    a === uiLanguage ? -1 : b === uiLanguage ? 1 : 0
  );
  for (const locale of order) {
    const folderName = samplePackFor(locale).folderName;
    const match = items.find((location) => sameName(basename(location.path), folderName));
    if (match) return { location: match, locale };
  }
  return null;
}

/**
 * The sample library as a location, or null while it has not been added
 * (yet). The location list is selected first so the result only changes
 * when that list does; nothing here reads the disk.
 */
const NO_LOCATIONS: readonly WhaleLocation[] = [];

export function useSampleLibraryLocation(uiLanguage?: string): SampleLibraryLocation | null {
  const items = useSelector((state: RootState) => state.locations?.items ?? NO_LOCATIONS);
  return useMemo(
    () => findSampleLibraryLocation(items, uiLanguage),
    [items, uiLanguage]
  );
}
