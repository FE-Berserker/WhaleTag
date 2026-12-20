/**
 * The bounded index window the lightbox's filmstrip renders (P2-4). The
 * strip mirrors the playlist but only materialises `radius` cells either
 * side of the active item, so a 10,000-file folder costs the same as a
 * 40-file one.
 */

/** Clamp an explicitly requested page so previous/next-window controls can
 * reach any playlist cell without rendering the full playlist. */
export function filmstripPage(
  length: number,
  requestedStart: number,
  radius = 20
): { start: number; end: number } {
  const safeLength = Math.max(0, Math.floor(length));
  if (safeLength === 0) return { start: 0, end: 0 };
  const safeRadius = Math.max(0, Math.floor(radius));
  const size = Math.min(safeLength, safeRadius * 2 + 1);
  const desired = Number.isFinite(requestedStart)
    ? Math.floor(requestedStart)
    : 0;
  const start = Math.max(0, Math.min(desired, safeLength - size));
  return { start, end: start + size };
}

/** Return a bounded, half-open index window centered on the active item. */
export function filmstripWindow(
  length: number,
  currentIndex: number,
  radius = 20
): { start: number; end: number } {
  const safeLength = Math.max(0, Math.floor(length));
  if (safeLength === 0) return { start: 0, end: 0 };
  const safeRadius = Math.max(0, Math.floor(radius));
  const size = Math.min(safeLength, safeRadius * 2 + 1);
  const safeIndex = Number.isFinite(currentIndex)
    ? Math.min(safeLength - 1, Math.max(0, Math.floor(currentIndex)))
    : 0;
  const start = Math.max(
    0,
    Math.min(safeIndex - safeRadius, safeLength - size)
  );
  return { start, end: start + size };
}
