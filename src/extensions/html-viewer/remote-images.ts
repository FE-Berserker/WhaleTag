/**
 * html-viewer — remote image blocking
 *
 * Opening a file must not contact the Internet. A saved page can carry
 * `<img src="https://tracker.example/pixel.gif?user=…">` (and `url(…)` /
 * `@import` in CSS), and merely previewing it tells the remote side that the
 * file was opened, from where, and when — so remote references are neutralised
 * unless the user opts in for the viewer ("Remote images: On", persisted).
 *
 * Document-relative images (`./pic.png`) are local and unaffected: the host
 * streams them via `whale-file://` (see resolve-image-src.ts).
 *
 * The DOM helper needs a `document` (jsdom in tests).
 */

const HAS_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const PROTOCOL_RELATIVE_RE = /^[\\/]{2}/;
/** Windows drive path (`C:\photos\x.png`, `C:/x`) — a local path, not a scheme. */
const DRIVE_LETTER_RE = /^[a-zA-Z]:[\\/]/;

/**
 * Whether a `src` / CSS `url()` reference points at the network (or at
 * anything else that is not self-contained): `http(s):`, protocol-relative
 * `//host/…`, `ftp:`, `file:`, … — everything with a scheme except `data:`
 * and `blob:`. Plain paths (and Windows drive paths) are local → `false`.
 */
export function isRemoteUrl(ref: string | null | undefined): boolean {
  const value = (ref ?? '').trim();
  if (!value) return false;
  // `//cdn.example.com/x.png` inherits the page scheme — network, whatever it is.
  if (PROTOCOL_RELATIVE_RE.test(value)) return true;
  if (DRIVE_LETTER_RE.test(value)) return false;
  if (!HAS_SCHEME_RE.test(value)) return false;
  return !/^(data|blob):/i.test(value);
}

/** The host a remote reference points at, for the placeholder (`cdn.example.com`). */
export function remoteHostOf(ref: string): string {
  try {
    const host = new URL(ref).host;
    if (host) return host;
  } catch {
    // Not parseable (protocol-relative under a non-special scheme, `ftp:` without
    // authority, …) — fall through to a trimmed excerpt.
  }
  return ref.length > 64 ? `${ref.slice(0, 64)}…` : ref;
}

/**
 * Replace every remote `<img>` under `root` with a placeholder span that names
 * the host (full URL in `title`, the image's `alt` kept as text) — nothing is
 * fetched. Returns the number of images replaced.
 */
export function blockRemoteImages(root: ParentNode, label: string): number {
  let blocked = 0;
  for (const img of Array.from(root.querySelectorAll('img'))) {
    const src = img.getAttribute('src');
    if (!isRemoteUrl(src)) continue;
    const placeholder = document.createElement('span');
    placeholder.className = 'whale-remote-blocked';
    placeholder.setAttribute('data-whale-host', remoteHostOf(src!));
    placeholder.title = src!;
    const alt = img.getAttribute('alt')?.trim();
    if (alt) placeholder.setAttribute('data-whale-alt', alt);
    placeholder.textContent = alt
      ? `${label} ${remoteHostOf(src!)} — ${alt}`
      : `${label} ${remoteHostOf(src!)}`;
    img.replaceWith(placeholder);
    blocked += 1;
  }
  return blocked;
}

/** Re-word existing placeholders after a locale change (host and title stay). */
export function relabelRemotePlaceholders(root: ParentNode, label: string): void {
  for (const el of Array.from(root.querySelectorAll('.whale-remote-blocked'))) {
    const host = el.getAttribute('data-whale-host') ?? '';
    const alt = el.getAttribute('data-whale-alt') ?? '';
    el.textContent = alt ? `${label} ${host} — ${alt}` : `${label} ${host}`;
  }
}
