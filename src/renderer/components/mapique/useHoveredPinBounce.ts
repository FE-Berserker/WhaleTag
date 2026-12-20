import { useEffect } from 'react';

import type { GeoEntry } from '../../domain/mapique';
import { cssAttrValue } from './pin-icon';

/**
 * P3-2: tray-row hover → bouncing marker. Extracted from `MapiqueView.tsx`
 * (docs/19 P3-30); the body is unchanged.
 */
export function useHoveredPinBounce(hoveredPath: string | null, knownGeo: GeoEntry[]): void {
  // P3-2: apply/remove the bounce class on the corresponding Leaflet marker
  // DOM element. Markers are not React-rendered DOM, so we mutate via querySelector.
  // Re-runs on `knownGeo` change so the class survives marker re-creation.
  useEffect(() => {
    document.querySelectorAll('.whale-pin-bounce').forEach((el) => {
      el.classList.remove('whale-pin-bounce');
    });
    if (hoveredPath) {
      const escaped = cssAttrValue(hoveredPath);
      const el = document.querySelector(`[data-entry-path="${escaped}"]`);
      if (el) el.classList.add('whale-pin-bounce');
    }
  }, [hoveredPath, knownGeo]);
}
