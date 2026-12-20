import { powerSaveBlocker } from 'electron';
import { getWinShareConfig } from './config';

/**
 * The keep-awake switch of folder sharing (docs/22 §3.7): while it is on,
 * WhaleTag holds a `prevent-app-suspension` power save blocker, so Windows
 * does not put the computer to sleep because nobody touches it — the admin
 * leaves the computer on for the others, and a sleeping computer answers
 * nobody on the SMB port (the member side then sees "unreachable").
 *
 * What this does and does not do, so the panel's hint stays honest:
 * - It blocks the idle sleep only. The display still turns off as usual, and
 *   closing the lid, sleeping by hand or shutting down still takes the
 *   shares offline — those are the user's own actions, not idleness.
 * - It lasts as long as this process does. The blocker belongs to WhaleTag,
 *   so it ends with the app; the persisted switch (`config.keepAwake`) makes
 *   the next start hold it again (`restoreKeepAwake`).
 * - It never touches the power plan. Nothing is written to Windows' own
 *   settings, so switching it off leaves the computer exactly as it was.
 */

/**
 * The system stays awake; the screen may turn off. (`prevent-display-sleep`
 * would keep the screen on too — a share host does not need that.)
 */
const BLOCKER_TYPE = 'prevent-app-suspension' as const;

/** The blocker held, or null while the switch is off. */
let blockerId: number | null = null;

/** Whether WhaleTag holds the blocker right now. */
export function isKeepAwakeActive(): boolean {
  return blockerId !== null && powerSaveBlocker.isStarted(blockerId);
}

/**
 * Start or stop holding the blocker; returns whether it is held afterwards.
 * Starting twice keeps the one blocker.
 */
export function setKeepAwake(enabled: boolean): boolean {
  if (!enabled) {
    if (blockerId !== null && powerSaveBlocker.isStarted(blockerId)) powerSaveBlocker.stop(blockerId);
    blockerId = null;
    return false;
  }
  if (blockerId === null || !powerSaveBlocker.isStarted(blockerId)) {
    blockerId = powerSaveBlocker.start(BLOCKER_TYPE);
  }
  return true;
}

/**
 * At startup: hold the blocker when the persisted switch is on. Called once
 * the app is ready (powerSaveBlocker needs that, like the IPC handlers). A
 * failure here is logged and leaves the app running — the shares work, only
 * the computer may sleep.
 */
export function restoreKeepAwake(): boolean {
  try {
    return setKeepAwake(getWinShareConfig().keepAwake === true);
  } catch (e) {
    console.warn('[win-share] keep-awake could not be restored:', e);
    return false;
  }
}

/** On quit: release the blocker with the app, without waiting for process exit. */
export function stopKeepAwake(): void {
  setKeepAwake(false);
}

/** Test seam: forget the blocker held, so the next start is a fresh one. */
export function __resetKeepAwakeForTest(): void {
  blockerId = null;
}
