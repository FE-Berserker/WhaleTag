import { useLayoutEffect, useState, type KeyboardEvent } from 'react';
import { useVirtualizer } from 'react-window';
import type { IndexEntry } from '../../shared/ipc-types';
import { joinPath } from '-/services/path-util';
import SearchResultButton from './SearchResultButton';

const ROW_HEIGHT = 54;
const MAX_HEIGHT = 240;

interface Props {
  rootPath: string;
  entries: IndexEntry[];
  onPick: (entry: IndexEntry) => void;
}

/** Keep the same scroll container across pages, mounting only nearby results. */
export default function AdvancedSearchResults({ rootPath, entries, onPick }: Props) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [focusTarget, setFocusTarget] = useState<number | null>(null);
  const height = Math.min(MAX_HEIGHT, entries.length * ROW_HEIGHT);
  const { items, totalSize, scrollToIndex } = useVirtualizer({
    element,
    count: entries.length,
    itemSize: ROW_HEIGHT,
    defaultSize: height,
  });

  // A distant target (e.g. End) doesn't exist in the DOM until after scrolling.
  useLayoutEffect(() => {
    if (focusTarget === null || !element) return;
    const button = element.querySelector<HTMLElement>(`[data-index="${focusTarget}"]`);
    if (button) {
      button.focus();
      setFocusTarget(null);
    }
  }, [element, focusTarget, items]);

  function navigate(event: KeyboardEvent, index: number) {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const last = entries.length - 1;
    let target: number;
    switch (event.key) {
      case 'ArrowUp': target = Math.max(index - 1, 0); break;
      case 'ArrowDown': target = Math.min(index + 1, last); break;
      case 'Home': target = 0; break;
      case 'End': target = last; break;
      default: return;
    }
    event.preventDefault();
    scrollToIndex({ index: target, align: 'auto' });
    setFocusTarget(target);
  }

  return (
    <div
      ref={setElement}
      role="list"
      data-count={entries.length}
      style={{ height, overflowY: 'auto', overflowAnchor: 'none' }}
    >
      <div style={{ height: totalSize, position: 'relative' }}>
        {items.map(({ index, size, offset }) => {
          const entry = entries[index];
          return (
            <div
              key={entry.path}
              role="listitem"
              aria-posinset={index + 1}
              aria-setsize={entries.length}
              style={{ position: 'absolute', top: offset, width: '100%', height: size }}
            >
              <SearchResultButton
                index={index}
                rootPath={rootPath}
                path={joinPath(rootPath, entry.path)}
                name={entry.name}
                isDir={entry.isDir}
                onPick={() => onPick(entry)}
                onKeyDown={(event) => navigate(event, index)}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
