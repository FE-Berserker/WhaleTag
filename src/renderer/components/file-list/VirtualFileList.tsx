import { memo, useImperativeHandle, useState, type Ref } from 'react';
import { useVirtualizer, type ListImperativeAPI } from 'react-window';
import Row from '../Row';
import type { FileCellData } from '../file-cell';

interface SlotProps {
  data: FileCellData;
  index: number;
  height: number;
}

// Stable props for the rows that stay on screen. Only rows entering the
// window need fresh contents when the viewport advances by a few entries.
const Slot = memo(function Slot({ data, index, height }: SlotProps) {
  return (
    <Row
      {...data}
      index={index}
      ariaAttributes={{
        role: 'listitem',
        'aria-posinset': index + 1,
        'aria-setsize': data.entries.length,
      }}
      style={{ width: '100%', height }}
    />
  );
});

/** Fixed-height file rows. Keep react-window's measurement, overscan and
 * smart keyboard scrolling but recycle slots as rows leave the viewport. */
export function VirtualFileList({
  data,
  rowHeight,
  listRef,
}: {
  data: FileCellData;
  rowHeight: number;
  listRef: Ref<ListImperativeAPI>;
}) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const { items, totalSize, scrollToIndex } = useVirtualizer({
    element,
    count: data.entries.length,
    itemSize: rowHeight,
    overscanCount: 3,
  });
  useImperativeHandle(listRef, () => ({
    element,
    scrollToRow: scrollToIndex,
  }), [element, scrollToIndex]);

  // items is a contiguous range. The high-water mark keeps keys unique
  // through resizes and stable when a partial row appears or disappears.
  const [capacity, setCapacity] = useState(0);
  const slots = Math.max(capacity, items.length);
  if (slots !== capacity) setCapacity(slots);

  return (
    <div
      role="list"
      tabIndex={-1}
      ref={setElement}
      style={{ position: 'relative', height: '100%', overflowY: 'auto', overflowAnchor: 'none' }}
    >
      <div style={{ height: totalSize }}>
        <div style={{ transform: `translateY(${items[0]?.offset ?? 0}px)` }}>
          {items.map(({ index, size }) => (
            <Slot key={index % slots} data={data} index={index} height={size} />
          ))}
        </div>
      </div>
    </div>
  );
}
