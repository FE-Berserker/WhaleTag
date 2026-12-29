import { useCallback, useState } from 'react';

import type { FileListNotice } from './FileListNotice';

/**
 * `FileList`'s structured notice state and its reporter (P2 FileList split —
 * moved verbatim out of `FileList.tsx`). Every extracted list hook that can
 * surface a failure takes `showNotice` typed as `ShowNotice`.
 */
export type ShowNotice = (
  text: string,
  severity?: FileListNotice['severity'],
  opts?: { openTrash?: boolean; backupPath?: string; revealPath?: string }
) => void;

export function useFileListNotice() {
  // Structured notice: severity is decided at the call site, never inferred
  // from the localized text (prefix-matching translations mislabeled error
  // toasts as success in ja/ko and success toasts as errors in en/zh).
  // The shape lives with the snackbar in ./FileListNotice.
  const [notice, setNotice] = useState<FileListNotice | null>(null);
  // Reporter for success/warning/info + every error path (`showNotice(msg)`
  // defaults to error). `setNotice` itself stays for the close handlers.
  const showNotice = useCallback(
    (
      text: string,
      severity: 'success' | 'info' | 'warning' | 'error' = 'error',
      opts?: { openTrash?: boolean; backupPath?: string; revealPath?: string }
    ) => setNotice({ text, severity, ...opts }),
    []
  );

  return { notice, setNotice, showNotice };
}
