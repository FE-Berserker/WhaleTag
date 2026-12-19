import { useEffect, useState } from 'react';
import type { ShareLocationRole } from '../../shared/win-share-types';
import { ipcApi } from '-/services/ipc-api';
import { SHARE_CHANGED_EVENT } from '../domain/share-network';

/**
 * How the current location takes part in folder sharing (docs/22): the folder
 * this computer shares (or a location around or inside it), or somebody
 * else's share added as a network location. `undefined` while the answer is
 * on its way (not "no share" yet: a caller must not drop what depends on the
 * share before the question is settled); `null` without a location, for an
 * ordinary location, and when Windows cannot say. Asked again when sharing
 * changes (`SHARE_CHANGED_EVENT`): the answer then counts for nothing from
 * the moment the question is asked again until the new one lands, and an
 * answer that was already on its way is dropped instead of settling the
 * question. Without a location no answer is kept.
 */
export function useShareRole(
  locationPath: string | null
): ShareLocationRole | null | undefined {
  const [answer, setAnswer] = useState<{
    path: string;
    /** The question this answered; one asked again makes the last one void. */
    attempt: number;
    role: ShareLocationRole | null;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);

  // The answer is for one location: it must not outlive it.
  useEffect(() => {
    if (locationPath === null) setAnswer(null);
  }, [locationPath]);

  useEffect(() => {
    if (locationPath === null) return;
    let cancelled = false;
    void ipcApi
      .describeShareLocation(locationPath)
      .catch(() => null)
      .then((role) => {
        if (!cancelled) setAnswer({ path: locationPath, attempt, role });
      });
    return () => {
      cancelled = true;
    };
  }, [locationPath, attempt]);

  useEffect(() => {
    const askAgain = (): void => setAttempt((n) => n + 1);
    window.addEventListener(SHARE_CHANGED_EVENT, askAgain);
    return () => window.removeEventListener(SHARE_CHANGED_EVENT, askAgain);
  }, []);

  if (locationPath === null) return null;
  return answer !== null && answer.path === locationPath && answer.attempt === attempt
    ? answer.role
    : undefined;
}
