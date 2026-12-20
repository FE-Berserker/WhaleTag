import type { TFunction } from 'i18next';

import type { WhaleLocation } from '../../../shared/ipc-types';
import { isValidShareName } from '../../../shared/win-share-rules';
import { locationContaining, sharedFolderSegments } from '../../domain/shared-folder';
import type { NameProblem, ShareProblem } from './draft';

/**
 * The wording of the "Folder sharing" pane that is chosen rather than
 * written out. The messages of the row problems are spelled out one key at
 * a time instead of built as `` t(`share${problem}`) `` so the locale guard
 * can see every reference.
 */

export function shareProblemText(t: TFunction, problem: ShareProblem): string {
  switch (problem) {
    case 'FolderRequired':
      return t('shareFolderRequired');
    case 'NameInvalid':
      return t('shareNameInvalid');
    case 'FolderTwice':
      return t('shareFolderTwice');
    case 'NameTwice':
      return t('shareNameTwice');
  }
}

export function nameProblemText(t: TFunction, problem: NameProblem): string {
  return problem === 'Invalid' ? t('shareUserInvalid') : t('shareUserDuplicate');
}

/** The line beside Apply: what happened on the last apply, or why Apply is on although nothing was edited; null for the standing hint. */
export function statusLineText(
  t: TFunction,
  notice: 'applied' | 'cancelled' | null,
  shareMissing: boolean
): string | null {
  if (notice === 'applied') return t('shareApplied');
  if (notice === 'cancelled') return t('shareCancelled');
  if (shareMissing) return t('shareShareMissing');
  return null;
}

/**
 * A shared folder by name: inside a location it is shown from there
 * ("Home › Photos"); a path outside every location is shown as is.
 */
export function folderLabelText(locations: WhaleLocation[], folderPath: string): string {
  const location = folderPath ? locationContaining(locations, folderPath) : null;
  const segments = location ? sharedFolderSegments(location, folderPath) : null;
  return segments ? segments.join(' › ') : folderPath;
}

/** `\\COMPUTER\name` for a share name that Windows would take; null otherwise. */
export function shareAddressFor(
  computerName: string | null | undefined,
  shareName: string
): string | null {
  const name = shareName.trim();
  if (!computerName || !name || !isValidShareName(name)) return null;
  return `\\\\${computerName}\\${name}`;
}
