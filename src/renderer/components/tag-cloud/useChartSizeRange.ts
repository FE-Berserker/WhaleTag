import { useCallback, useEffect, useRef, useState } from 'react';
import { SIZE_RANGE_DEFAULT } from './model';

/**
 * The font-size band of the cloud and the callback ref of the element it is
 * measured from. `containerRef` goes on the chart's wrapper; the band follows
 * the wrapper's shorter edge (plan §H.22 P1-4).
 */
export function useChartSizeRange() {
  const resizeObserverRef = useRef<ResizeObserver | null>(null);

  // P1-4: track container size and scale SIZE_RANGE off the smaller edge so
  // words stay readable when the panel is small (and don't grow past 72px on a
  // 4K monitor — `Math.min(width, height) / 12` caps the band reasonably).
  const [sizeRange, setSizeRange] = useState<[number, number]>(SIZE_RANGE_DEFAULT);
  // The measured element is NOT stable: it only exists while a chart is shown
  // (the loading / empty states render something else, and matrix and cloud
  // are different nodes). A one-shot effect with `[]` deps could therefore run
  // against nothing and never attach, or keep observing an unmounted node. A
  // callback ref follows whichever element is current instead.
  const measure = useCallback((el: HTMLElement) => {
    const { width, height } = el.getBoundingClientRect();
    const base = Math.min(width, height);
    if (base <= 0) return;
    // Headline size scales linearly with the shorter edge; clamp so a tiny
    // panel still gives the smallest word a fighting chance to render.
    const headline = Math.max(14, Math.min(72, Math.round(base / 12)));
    const tail = Math.max(10, Math.round(headline * 0.4));
    setSizeRange([tail, headline]);
  }, []);
  const containerRef = useCallback(
    (el: HTMLDivElement | null) => {
      resizeObserverRef.current?.disconnect();
      resizeObserverRef.current = null;
      if (!el) return;
      measure(el);
      const ro = new ResizeObserver(() => measure(el));
      ro.observe(el);
      resizeObserverRef.current = ro;
    },
    [measure]
  );
  useEffect(() => () => resizeObserverRef.current?.disconnect(), []);

  return { sizeRange, containerRef };
}
