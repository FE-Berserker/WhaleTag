/**
 * Parse a `whale-extension://<extId>[/<path>]` URL for the two places that
 * must agree on what "a bundled extension's URL" is: the permission policy
 * (permissions.ts decides which extension document asked for a capability)
 * and the protocol handler (whale-extension.ts picks the document's CSP).
 *
 * Only the bare scheme with a host is accepted. An empty host, credentials or
 * an explicit port make a URL that reads like an extension but is not one a
 * bundled document was ever served from, so they are rejected here, once,
 * for both callers. Returns null for anything that does not parse.
 */
export function parseExtensionUrl(rawUrl: string): URL | null {
  try {
    const url = new URL(rawUrl);
    if (
      url.protocol !== 'whale-extension:' ||
      url.hostname === '' ||
      url.username ||
      url.password ||
      url.port
    ) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}
