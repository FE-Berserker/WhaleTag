import { useCallback, useState } from 'react';
import { useDispatch, useSelector, useStore } from 'react-redux';
import { useTranslation } from 'react-i18next';
import { ipcApi } from '-/services/ipc-api';
import { addLocation, setActiveLocation } from '-/reducers/locations';
import type { RootState } from '-/reducers';

export type SampleLocationOutcome =
  | { kind: 'created'; path: string; fileCount: number }
  /** `missingCount` > 0: files of the current pack the library lacks → "Update sample content". */
  | { kind: 'exists'; path: string; fileCount: number; missingCount: number }
  /** Counts are both 0 when there was nothing to bring up to date. */
  | { kind: 'upgraded'; path: string; writtenCount: number; movedCount: number }
  | { kind: 'error'; message: string };

export interface CreateSampleLocationApi {
  /** True while the native folder picker / the writes are in flight. */
  busy: boolean;
  /** Last finished request; null before the first one and after `reset()`. A cancelled picker leaves it null. */
  outcome: SampleLocationOutcome | null;
  /** Opens the native picker and writes the sample library next to the chosen folder. Resolves to the outcome (null when the picker was cancelled). */
  create: () => Promise<SampleLocationOutcome | null>;
  /**
   * Brings the library of the last `exists` outcome up to the current sample
   * content (`onboarding:upgradeSampleLocation`): writes missing files, moves
   * the earlier layout's guide notes. A no-op for the user to click unless
   * `outcome.missingCount` is above zero.
   */
  upgrade: () => Promise<void>;
  /**
   * Makes the folder of the last outcome the active location so the user
   * lands in the sample library (a no-op when it is not a location yet).
   * `path` overrides the last outcome's folder, for a caller that opens the
   * library right after `create()` resolved (state not updated yet).
   */
  open: (path?: string) => void;
  reset: () => void;
}

/**
 * "Create sample location" (docs/10 §18) for the welcome panel and the
 * tutorial. Main does the picking and the writing
 * (`onboarding:createSampleLocation`); this hook adds the result as a
 * location — unless that folder is already one — and keeps a short outcome
 * for the caller to show. The UI language picks the content pack, so the
 * sample's notes and folder names match what the user is reading.
 */
export function useCreateSampleLocation(): CreateSampleLocationApi {
  const dispatch = useDispatch();
  const store = useStore<RootState>();
  const { i18n } = useTranslation();
  const locations = useSelector(
    (state: RootState) => state.locations?.items ?? []
  );
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<SampleLocationOutcome | null>(null);

  const create = useCallback(async (): Promise<SampleLocationOutcome | null> => {
    setBusy(true);
    setOutcome(null);
    try {
      const result = await ipcApi.createSampleLocation(i18n.language);
      if (result.status === 'cancelled') return null;
      if (!locations.some((location) => location.path === result.path)) {
        dispatch(addLocation(result.locationName, result.path, false));
      }
      const next: SampleLocationOutcome = {
        kind: result.status,
        path: result.path,
        fileCount: result.fileCount,
        missingCount: result.missingCount,
      };
      setOutcome(next);
      return next;
    } catch (error) {
      const next: SampleLocationOutcome = {
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      };
      setOutcome(next);
      return next;
    } finally {
      setBusy(false);
    }
  }, [dispatch, i18n.language, locations]);

  const upgrade = useCallback(async (): Promise<void> => {
    if (!outcome || outcome.kind !== 'exists') return;
    setBusy(true);
    try {
      const result = await ipcApi.upgradeSampleLocation(i18n.language);
      // `none` (main no longer remembers the library, or it is not ours any
      // more) leaves nothing to report beyond "up to date".
      setOutcome({
        kind: 'upgraded',
        path: outcome.path,
        writtenCount: result.status === 'upgraded' ? result.writtenCount : 0,
        movedCount: result.status === 'upgraded' ? result.movedCount : 0,
      });
    } catch (error) {
      setOutcome({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setBusy(false);
    }
  }, [i18n.language, outcome]);

  const open = useCallback((path?: string): void => {
    const target = path ?? (outcome && outcome.kind !== 'error' ? outcome.path : null);
    if (!target) return;
    // Read the store at click time: the ADD_LOCATION above has been reduced
    // by then even if the hook has not re-rendered yet.
    const location = store.getState().locations?.items.find((item) => item.path === target);
    if (location) dispatch(setActiveLocation(location.id));
  }, [dispatch, outcome, store]);

  const reset = useCallback((): void => setOutcome(null), []);

  return { busy, outcome, create, upgrade, open, reset };
}

/** Message key + interpolation for an outcome, or null when there is nothing to show. */
export function describeSampleOutcome(
  outcome: SampleLocationOutcome,
  t: (key: string, options?: Record<string, unknown>) => string
): { severity: 'success' | 'info' | 'error'; text: string } {
  switch (outcome.kind) {
    case 'created':
      return {
        severity: 'success',
        text: t('sampleCreated', { path: outcome.path, count: outcome.fileCount }),
      };
    case 'exists':
      return outcome.missingCount > 0
        ? {
            severity: 'info',
            text: t('sampleExistsOutdated', { path: outcome.path, count: outcome.missingCount }),
          }
        : { severity: 'info', text: t('sampleExists', { path: outcome.path }) };
    case 'upgraded':
      return outcome.writtenCount + outcome.movedCount > 0
        ? {
            severity: 'success',
            text: t('sampleUpgraded', {
              path: outcome.path,
              count: outcome.writtenCount,
              written: outcome.writtenCount,
              moved: outcome.movedCount,
            }),
          }
        : { severity: 'info', text: t('sampleUpToDate', { path: outcome.path }) };
    case 'error':
      return { severity: 'error', text: t('sampleFailed', { message: outcome.message }) };
  }
}
