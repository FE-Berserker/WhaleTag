/**
 * Filename-embedded tag utilities (Whale's default tagging mode, mirroring
 * TagSpaces): tags live in the basename as `name[tag1 tag2].ext`.
 *
 * Pure & dependency-free so both the main process (indexer) and the renderer
 * can use them.
 */

/** Shared by coordinate parsing and the exclusive family check during tag writes. */
export const GEO_TAG_RE = /^geo:\s*([-+]?\d+(?:\.\d+)?)\s*,\s*([-+]?\d+(?:\.\d+)?)\s*$/;

export function isGeoTag(tag: string): boolean {
  return GEO_TAG_RE.test(tag);
}

/** Splits a filename into { base, ext } where `ext` includes the leading dot. */
export function splitNameExt(name: string): { base: string; ext: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { base: name, ext: '' }; // no ext, or leading-dot file
  return { base: name.slice(0, dot), ext: name.slice(dot) };
}

/** Full filename with `[...]` tag groups removed, extension kept: `a[t1 t2].pdf` → `a.pdf`. */
export function stripTagsFromName(name: string): string {
  const { base, ext } = splitNameExt(name);
  return `${base.replace(/\s*\[[^\]]*\]\s*/g, ' ').trim()}${ext}`;
}

/**
 * Extracts tags embedded as `name[tag1 tag2].ext`. Unique, order-preserving.
 *
 * Splits on whitespace ONLY — not on commas — because some tags carry an
 * internal comma (`geo:lat,lng`); splitting on commas would fracture a geo
 * tag into two junk tags.
 */
export function extractTags(name: string): string[] {
  const { base } = splitNameExt(name);
  const tags: string[] = [];
  const seen = new Set<string>();
  const re = /\[([^\]]+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(base)) !== null) {
    for (const raw of m[1].split(/\s+/)) {
      const tag = raw.trim();
      if (tag && !seen.has(tag)) {
        seen.add(tag);
        tags.push(tag);
      }
    }
  }
  return tags;
}

/** A file's effective tags = filename-embedded ∪ sidecar tags (unique). */
export function mergeTags(fileName: string, sidecarTags: string[] = []): string[] {
  return [...new Set([...extractTags(fileName), ...sidecarTags])];
}
