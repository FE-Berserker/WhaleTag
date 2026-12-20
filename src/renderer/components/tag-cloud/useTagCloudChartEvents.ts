import { useCallback, useMemo, type Dispatch, type SetStateAction } from 'react';
import type { TagCooccurrenceMatrix } from '../../domain/tagcloud';
import { type MatrixCellParam, type TagCloudWordParam } from './model';

/** Where the context menu opens, and the word it was opened on (absent on an empty spot). */
export interface ContextMenuState {
  x: number;
  y: number;
  tag?: string;
}

/**
 * What a click and a right-click on the two charts do: a click filters by the
 * word's tag (or by the row tag of a matrix cell), a right-click opens the
 * context menu at the pointer, with the tag when the pointer was on a word.
 */
export function useTagCloudChartEvents({
  onClickTag,
  matrixData,
  setCtxMenu,
}: {
  onClickTag: (tag: string) => void;
  matrixData: TagCooccurrenceMatrix;
  setCtxMenu: Dispatch<SetStateAction<ContextMenuState | null>>;
}) {
  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({ x: e.clientX, y: e.clientY });
  }, [setCtxMenu]);

  // P1-6: when the right-click landed on a specific word, record which tag so
  // the menu can offer tag-specific actions (copy / filter-by-tag) in
  // addition to the chart-wide save / copy-to-clipboard options.
  const onEvents = useMemo(
    () => ({
      click: (params: TagCloudWordParam) => {
        const tag: string | undefined = params.data?.rawTag;
        if (tag) onClickTag(tag);
      },
      contextmenu: (params: TagCloudWordParam) => {
        const evt = params.event?.event;
        if (!evt) return;
        evt.preventDefault();
        evt.stopPropagation();
        setCtxMenu({
          x: evt.clientX,
          y: evt.clientY,
          tag: params.data?.rawTag,
        });
      },
    }),
    [onClickTag, setCtxMenu]
  );

  // Matrix interactions: clicking any cell filters by the row tag; right-click
  // opens the tag-specific context menu for the row tag.
  const onMatrixEvents = useMemo(
    () => ({
      click: (params: MatrixCellParam) => {
        const i = params.data?.[0];
        const tag = typeof i === 'number' ? matrixData.tags[i] : undefined;
        if (tag) onClickTag(tag);
      },
      contextmenu: (params: MatrixCellParam) => {
        const evt = params.event?.event;
        if (!evt) return;
        evt.preventDefault();
        evt.stopPropagation();
        const i = params.data?.[0];
        const tag = typeof i === 'number' ? matrixData.tags[i] : undefined;
        setCtxMenu({ x: evt.clientX, y: evt.clientY, tag });
      },
    }),
    [matrixData.tags, onClickTag, setCtxMenu]
  );

  return { handleContextMenu, onEvents, onMatrixEvents };
}
