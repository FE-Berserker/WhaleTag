/** Replace controls and bidi overrides before untrusted names reach a dialog. */
export function visibleApprovalText(raw: string): string {
  let visible = '';
  for (const char of raw) {
    const code = char.codePointAt(0) ?? 0;
    const unsafe =
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069);
    visible += unsafe ? '\uFFFD' : char;
  }
  return visible;
}
