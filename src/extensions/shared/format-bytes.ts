/**
 * Human-readable byte sizes shared by the bundled extension viewers.
 *
 * text-editor is the consumer today (`editor-stats.ts` re-exports it); the
 * helper lives here so every extension bundle renders the same four
 * thresholds through the same relative import the other `shared/*` helpers
 * use.
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
