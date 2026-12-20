import { useEffect, useRef, useState } from 'react';
import { DEFAULT_SHOWN_CATEGORIES, readPrefs, sanitizeShownCategories, writePrefs } from '../../domain/perspective-prefs';
import type { TagCategory } from '../../domain/tagcloud';
import {
  MAX_WORDS_DEFAULT_INDEX,
  MAX_WORDS_OPTIONS,
  PREFS_KEY_PREFIX,
  SHAPES,
  type CloudShape,
  type TagCloudPrefs,
  type TagCloudViewMode,
} from './model';

/**
 * The cloud's preferences — the categories shown, the view, the shape, the
 * max-words step and the layout-animation switch — restored for a location
 * and written back for it (plan §H.22 P2-2, mirroring FolderViz §H.20 D): a
 * user with several Whale locations keeps independent cloud preferences.
 * Written 200 ms after the last change, and at once on unmount or on a change
 * of location, so switching perspectives right after a toggle does not lose
 * it. Each restored value goes through its guard, so a stored value that is
 * corrupt or out of range falls back to the default instead of breaking the
 * view. Without a location nothing is read or written.
 */
export function useTagCloudPrefs(locationId: string | undefined) {
  const [shown, setShown] = useState<TagCategory[]>(DEFAULT_SHOWN_CATEGORIES);
  const [shape, setShape] = useState<CloudShape>('circle');
  const [maxWordsIdx, setMaxWordsIdx] = useState(MAX_WORDS_DEFAULT_INDEX);
  const [layoutAnimation, setLayoutAnimation] = useState(true);
  const [view, setView] = useState<TagCloudViewMode>('cloud');

  // P2-2: keep a live ref to the latest prefs so the unmount cleanup can flush
  // them immediately. This prevents losing a just-toggled filter when the user
  // switches perspectives within the 200ms debounce window.
  const prefsRef = useRef<TagCloudPrefs>({
    shown,
    shape,
    maxWordsIdx,
    layoutAnimation,
    view,
  });
  useEffect(() => {
    prefsRef.current = { shown, shape, maxWordsIdx, layoutAnimation, view };
  });

  // P2-2: restore persisted prefs when the location changes (mount + cross-
  // location switch). Mirrors FolderViz: each setter is guarded by a sanitizer
  // so a corrupt / out-of-range stored value falls back to the current default
  // instead of breaking the view. Same-location subdirectory navigation keeps
  // the deps stable, so prefs survive `navigateTo` within a location.
  useEffect(() => {
    const id = locationId;
    if (!id) return;
    const prefs = readPrefs<TagCloudPrefs>(PREFS_KEY_PREFIX + id);
    if (!prefs) return;
    const shownV = sanitizeShownCategories(prefs.shown);
    if (shownV !== null) setShown(shownV);
    if (typeof prefs.shape === 'string' && (SHAPES as readonly string[]).includes(prefs.shape)) {
      setShape(prefs.shape);
    }
    if (
      typeof prefs.maxWordsIdx === 'number' &&
      prefs.maxWordsIdx >= 0 &&
      prefs.maxWordsIdx < MAX_WORDS_OPTIONS.length
    ) {
      setMaxWordsIdx(prefs.maxWordsIdx);
    }
    if (typeof prefs.layoutAnimation === 'boolean') setLayoutAnimation(prefs.layoutAnimation);
    if (prefs.view === 'cloud' || prefs.view === 'matrix') setView(prefs.view);
  }, [locationId]);

  // P2-2: persist prefs 200ms after the last change (debounced so dragging the
  // depth / max-words sliders doesn't hammer localStorage). Only the unmount /
  // location switch flushes immediately, so a quick perspective switch doesn't
  // lose the most recent filter toggle. (The cleanup used to flush on EVERY
  // change as well, so each toggle wrote the prefs twice.)
  useEffect(() => {
    const id = locationId;
    if (!id) return undefined;
    const handle = window.setTimeout(() => {
      writePrefs<TagCloudPrefs>(PREFS_KEY_PREFIX + id, prefsRef.current);
    }, 200);
    return () => window.clearTimeout(handle);
  }, [locationId, shown, shape, maxWordsIdx, layoutAnimation, view]);
  useEffect(() => {
    const id = locationId;
    if (!id) return undefined;
    return () => {
      writePrefs<TagCloudPrefs>(PREFS_KEY_PREFIX + id, prefsRef.current);
    };
  }, [locationId]);

  return {
    shown,
    setShown,
    shape,
    setShape,
    maxWordsIdx,
    setMaxWordsIdx,
    layoutAnimation,
    setLayoutAnimation,
    view,
    setView,
  };
}
