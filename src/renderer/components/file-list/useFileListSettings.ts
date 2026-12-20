import { useCallback, useMemo } from 'react';
import { useDispatch } from 'react-redux';
import type { TFunction } from 'i18next';

import { RootState } from '-/reducers';
import {
  setListRowDensity,
  setListColumnWidths,
  setListHiddenColumns,
  setListZebra,
  setListDateFormat,
  setGalleryShowTags,
  type ListRowDensity,
} from '-/reducers/settings';
import { useShallowEqualSelector } from '-/hooks/useShallowEqualSelector';
import { LIST_COLUMN_BOUNDS } from '-/components/file-list-header/column-width';
import { useListColumnLabels } from '-/hooks/useListColumnLabels';
import { DEFAULT_KEYBINDINGS } from '../../domain/keybindings';

/** H.23 P1-3: density preset → px row height. Single source of truth. */
const rowHeightFromDensity = (
  d: 'compact' | 'normal' | 'comfortable'
): number => (d === 'compact' ? 32 : d === 'comfortable' ? 72 : 56);

/**
 * Every `settings.*` read of the file list plus the callbacks that write the
 * list's appearance preferences back (P2 FileList split — moved verbatim out
 * of `FileList.tsx`). Keeping the selectors in one place is what lets the
 * list follow the "one selector per field" rule; the callbacks stay
 * `useCallback`s so the memoized header stack does not re-render on
 * unrelated FileList renders.
 */
export type FileListSettings = ReturnType<typeof useFileListSettings>;

export function useFileListSettings(t: TFunction) {
  const dispatch = useDispatch();

  const tagColors = useShallowEqualSelector(
    (s: RootState) => s.settings?.tagColors ?? {}
  );
  const deleteToTrash = useShallowEqualSelector(
    (s: RootState) => s.settings?.deleteToTrash ?? true
  );
  const mapTileUrl = useShallowEqualSelector(
    (s: RootState) => s.settings?.mapTileUrl ?? ''
  );
  const mapProvider = useShallowEqualSelector(
    (s: RootState) => s.settings?.mapProvider ?? 'gaode'
  );
  const userCommands = useShallowEqualSelector(
    (s: RootState) => s.settings?.userCommands ?? []
  );
  const trayVisible = useShallowEqualSelector(
    (s: RootState) => s.settings?.trayVisible ?? true
  );
  const trayWidth = useShallowEqualSelector(
    (s: RootState) => s.settings?.trayWidth ?? 300
  );
  // H.23 P1-3: list-row density preset (compact 32 / normal 56 / comfortable
  // 72 px). Drives `rowHeight` below; the user toggles it from the list
  // header's 3-state button group.
  const listRowDensity = useShallowEqualSelector(
    (s: RootState) => s.settings?.listRowDensity ?? 'normal'
  );
  const rowHeight = rowHeightFromDensity(listRowDensity);

  // H.23 P2-1: zebra striping toggle. Off by default; when on, even-indexed
  // rows get an `action.hover` background tint to aid horizontal scanning.
  const listZebra = useShallowEqualSelector(
    (s: RootState) => s.settings?.listZebra ?? false
  );
  // H.23 P2-3: date format preset (absolute / relative) for the modified
  // column. Default 'absolute' matches the pre-P2-3 look.
  const listDateFormat = useShallowEqualSelector(
    (s: RootState) => s.settings?.listDateFormat ?? 'absolute'
  );
  // Gallery tag overlay toggle.
  const galleryShowTags = useShallowEqualSelector(
    (s: RootState) => s.settings?.galleryShowTags ?? true
  );
  // Key→action bindings (Settings ▸ Keyboard). Plain reference equality is
  // correct: the reducer returns a fresh object only on SET_KEYBINDING /
  // RESET_KEYBINDINGS, so unrelated dispatches skip this re-render and any
  // binding change re-renders FileList (cheap — handleKeyDown reads it inline).
  // `?? DEFAULT_KEYBINDINGS` covers the pre-rehydration first render.
  const keybindings = useShallowEqualSelector(
    (s: RootState) =>
      s.settings?.keybindings
        ? { ...DEFAULT_KEYBINDINGS, ...s.settings.keybindings }
        : DEFAULT_KEYBINDINGS
  );

  // H.23 P1-5: per-column width overrides + hidden column list.
  // Consumed by Row (cell width) and RowColumnLabels (header width + menu).
  // Defaults are first-class so an older persisted store doesn't break:
  //   name=240, size=64, modified=96 — matches the pre-P1-5 hardcoded
  // values, so the user sees no visual change on first launch.
  const listColumnWidthsState = useShallowEqualSelector(
    (s: RootState) => s.settings?.listColumnWidths
  );
  const listHiddenColumnsState = useShallowEqualSelector(
    (s: RootState) => s.settings?.listHiddenColumns
  );

  const columnWidths = useMemo(
    () => ({
      name: listColumnWidthsState?.name ?? 240,
      size: listColumnWidthsState?.size ?? 64,
      modified: listColumnWidthsState?.modified ?? 96,
    }),
    [
      listColumnWidthsState?.name,
      listColumnWidthsState?.size,
      listColumnWidthsState?.modified,
    ]
  );
  const hiddenColumns = useMemo<readonly string[]>(
    () => listHiddenColumnsState ?? [],
    [listHiddenColumnsState]
  );

  // H.23 P2-1: zebra toggle callback. `useCallback` so FileListHeader's
  // `IconButton.onClick` reference is stable across renders (otherwise the
  // header would re-render on every parent tick).
  const onToggleListZebra = useCallback(
    () => dispatch(setListZebra(!listZebra)),
    [dispatch, listZebra]
  );
  const onToggleListDateFormat = useCallback(
    () =>
      dispatch(
        setListDateFormat(listDateFormat === 'absolute' ? 'relative' : 'absolute')
      ),
    [dispatch, listDateFormat]
  );
  const onToggleGalleryShowTags = useCallback(
    () => dispatch(setGalleryShowTags(!galleryShowTags)),
    [dispatch, galleryShowTags]
  );
  // Stable column/density handlers for the header stack (RowColumnLabels +
  // FileListHeader). Were inline closures — a fresh identity every FileList
  // render, which defeated React.memo on both (the whole header re-rendered
  // on every selection / scroll tick).
  const handleColumnWidth = useCallback(
    (id: string, px: number) => {
      const bounds = LIST_COLUMN_BOUNDS[id as keyof typeof LIST_COLUMN_BOUNDS];
      if (!bounds) return;
      const clamped = Math.max(
        bounds.min,
        Math.min(bounds.max, Math.round(px))
      );
      dispatch(setListColumnWidths({ [id]: clamped } as Record<string, number>));
    },
    [dispatch]
  );
  const handleToggleColumn = useCallback(
    (columnId: string) => {
      const next = hiddenColumns.includes(columnId)
        ? hiddenColumns.filter((id) => id !== columnId)
        : [...hiddenColumns, columnId];
      dispatch(setListHiddenColumns(next));
    },
    [dispatch, hiddenColumns]
  );
  const handleChangeListRowDensity = useCallback(
    (d: ListRowDensity) => dispatch(setListRowDensity(d)),
    [dispatch]
  );
  // P2-2: stable column captions. The JSX used to inline
  // `{ name: t('name'), ... }` as an object literal, i.e. a fresh object on
  // every FileList render (selection tick, scroll, thumbnail) that defeated
  // the `memo` on `RowColumnLabels`. Identity now only changes when the
  // language does.
  const columnLabels = useListColumnLabels(t);

  return {
    tagColors,
    deleteToTrash,
    mapTileUrl,
    mapProvider,
    userCommands,
    trayVisible,
    trayWidth,
    listRowDensity,
    rowHeight,
    listZebra,
    listDateFormat,
    galleryShowTags,
    keybindings,
    columnWidths,
    hiddenColumns,
    onToggleListZebra,
    onToggleListDateFormat,
    onToggleGalleryShowTags,
    handleColumnWidth,
    handleToggleColumn,
    handleChangeListRowDensity,
    columnLabels,
  };
}
