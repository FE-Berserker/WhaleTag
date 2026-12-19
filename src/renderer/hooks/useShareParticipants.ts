import { useEffect, useState } from 'react';
import type { WhaleLocation } from '../../shared/ipc-types';
import type { ShareParticipant } from '../../shared/share-messages';
import { ipcApi } from '-/services/ipc-api';
import { SHARE_CHANGED_EVENT } from '../domain/share-network';
import { useShareRole } from './useShareRole';

const NONE: ShareParticipant[] = [];

/**
 * The accounts of the share the location takes part in, for the user chips
 * under the tag groups (docs/22 §8): empty for a location without a share,
 * and until Windows has said which share it is. Asked again when sharing
 * changes (`SHARE_CHANGED_EVENT`). A share that cannot be read right now
 * has no chips until it can.
 */
export function useShareParticipants(location: WhaleLocation | null): ShareParticipant[] {
  const path = location === null ? null : location.path;
  const role = useShareRole(path);
  const shared = role === undefined ? 'pending' : role === null ? 'none' : 'shared';
  const [answer, setAnswer] = useState<{ path: string; users: ShareParticipant[] } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (path === null || shared !== 'shared') return undefined;
    let cancelled = false;
    const settle = (users: ShareParticipant[]): void => {
      if (!cancelled) setAnswer({ path, users });
    };
    void ipcApi
      .getShareMessages({ locationPath: path })
      .then((view) => settle(view.participants))
      .catch(() => settle(NONE));
    return () => {
      cancelled = true;
    };
  }, [path, shared, attempt]);

  useEffect(() => {
    const askAgain = (): void => setAttempt((n) => n + 1);
    window.addEventListener(SHARE_CHANGED_EVENT, askAgain);
    return () => window.removeEventListener(SHARE_CHANGED_EVENT, askAgain);
  }, []);

  if (path === null || shared !== 'shared') return NONE;
  return answer !== null && answer.path === path ? answer.users : NONE;
}
