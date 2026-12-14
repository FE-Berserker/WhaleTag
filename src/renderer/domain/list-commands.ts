/**
 * Plain (non-hook) helpers behind `useListCommands`: batch outcome accounting,
 * truthful-notice composition, and the three sidecar writers that receive
 * their dependencies as parameters.
 *
 * Moved verbatim out of `hooks/useListCommands.ts` — same parameter lists,
 * same bodies, same behaviour. Nothing here touches `window.whale`, redux or
 * React; every external dependency (translations, logging, IO, tag maps)
 * arrives through a parameter.
 */
import type { DirEntry } from '../../shared/ipc-types';
import { isSameOrDescendant, parentDir } from '-/services/path-util';
import { isDateTypedTag } from './calendar';

/** Sidecar dependencies shared by list commands without importing a hook. */
export interface TagSaveDeps {
  save: (
    entry: DirEntry,
    meta: { tags: string[]; description?: string }
  ) => Promise<void>;
  saveMany: (
    updates: {
      entry: DirEntry;
      meta: { tags: string[]; description?: string };
    }[]
  ) => Promise<void>;
  tagsByName: Map<string, string[]>;
  descByName: Map<string, string>;
  normalize: (tags: string[]) => string[];
}

/** Partial-write outcome retained on the rejected batch error. */
export interface TagMetaSaveManyError extends Error {
  updatedCount: number;
  errors: string[];
}

export interface BatchOperationOutcome<T> {
  succeeded: T[];
  errors: string[];
}

/** Keep notices bounded without losing the complete diagnostics in the log. */
export function summarizeBatchErrors(
  errors: readonly string[],
  andMore: (count: number) => string,
  logError: (...data: unknown[]) => void = console.error
): string {
  logError('[files] Batch operation errors:', errors);
  const visible = errors.slice(0, 3);
  if (errors.length > 3) visible.push(andMore(errors.length - 3));
  return visible.join('; ');
}

export interface BatchNotice {
  message: string;
  severity: 'success' | 'warning' | 'error';
}

/** Compose one truthful notice while keeping full diagnostics in the log. */
export function composeBatchNotice(
  successCount: number,
  successText: string,
  errors: readonly string[],
  translations: {
    andMore: (count: number) => string;
    operationFailed: (message: string) => string;
    partialFailure: (success: string, failure: string) => string;
  },
  successSeverity: 'success' | 'warning' = 'success',
  logError: (...data: unknown[]) => void = console.error
): BatchNotice | null {
  if (errors.length === 0) {
    return successCount > 0
      ? { message: successText, severity: successSeverity }
      : null;
  }
  const failureText = translations.operationFailed(
    summarizeBatchErrors(errors, translations.andMore, logError)
  );
  if (successCount === 0) return { message: failureText, severity: 'error' };
  return {
    message: translations.partialFailure(successText, failureText),
    severity: 'warning',
  };
}

/** Read the partial outcome attached by TagMetaContextProvider.saveMany. */
export function tagMetaSaveManyFailure(
  error: unknown
): TagMetaSaveManyError | null {
  if (!(error instanceof Error)) return null;
  const candidate = error as Partial<TagMetaSaveManyError>;
  if (
    typeof candidate.updatedCount !== 'number' ||
    !Number.isSafeInteger(candidate.updatedCount) ||
    candidate.updatedCount < 0 ||
    !Array.isArray(candidate.errors) ||
    candidate.errors.length === 0 ||
    !candidate.errors.every((detail) => typeof detail === 'string')
  ) {
    return null;
  }
  return error as TagMetaSaveManyError;
}

/** Reject self/descendant moves as item errors so mixed batches stay truthful. */
export function moveValidationError(
  source: DirEntry,
  targetPath: string,
  message: string
): string | null {
  return source.path === targetPath || isSameOrDescendant(source.path, targetPath)
    ? message
    : null;
}

/**
 * Run every item even after a failure, then reconcile the listing once. Both
 * item and refresh failures are returned to the caller for one truthful notice.
 */
export async function runBatchWithRefresh<T>(
  items: readonly T[],
  operation: (item: T) => Promise<void>,
  refresh: (succeeded: readonly T[]) => Promise<void>,
  label: (item: T) => string,
  refreshLabel: string
): Promise<BatchOperationOutcome<T>> {
  const succeeded: T[] = [];
  const errors: string[] = [];
  for (const item of items) {
    try {
      await operation(item);
      succeeded.push(item);
    } catch (error) {
      errors.push(
        `${label(item)}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
  try {
    await refresh(succeeded);
  } catch (error) {
    errors.push(
      `${refreshLabel}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  return { succeeded, errors };
}

/**
 * Tree paths affected by successful deletes, or moves when destinationDir is
 * supplied. Failed items contribute nothing; Set preserves first-use order.
 */
export function affectedTreePathsAfterBatch(
  succeeded: readonly DirEntry[],
  destinationDir?: string
): string[] {
  const paths = new Set<string>();
  for (const entry of succeeded) {
    paths.add(parentDir(entry.path));
    if (destinationDir !== undefined) paths.add(destinationDir);
  }
  return [...paths];
}

/** Remove only paths whose IO actually succeeded; failed/unrelated paths stay selected. */
export function selectionAfterBatch(
  previous: Set<string>,
  succeeded: readonly DirEntry[]
): Set<string> {
  if (succeeded.length === 0) return previous;
  const paths = new Set(succeeded.map((entry) => entry.path));
  const next = new Set(previous);
  let changed = false;
  for (const path of paths) {
    if (next.delete(path)) changed = true;
  }
  return changed ? next : previous;
}

/** Build and persist one logical tag drop, using saveMany for a multi-target drop. */
export async function saveTagToEntries(
  targets: readonly DirEntry[],
  resolvedTag: string,
  deps: TagSaveDeps
): Promise<number> {
  const updates: {
    entry: DirEntry;
    meta: { tags: string[]; description?: string };
  }[] = [];
  for (const entry of targets) {
    const current = deps.tagsByName.get(entry.path) ?? [];
    if (current.includes(resolvedTag)) continue;
    const description = deps.descByName.get(entry.path);
    updates.push({
      entry,
      meta: {
        tags: deps.normalize([...current, resolvedTag]),
        ...(description ? { description } : {}),
      },
    });
  }
  if (updates.length === 0) return 0;
  if (targets.length === 1) {
    await deps.save(updates[0].entry, updates[0].meta);
  } else {
    await deps.saveMany(updates);
  }
  return updates.length;
}

/**
 * P1-2 (gui-audit 2026-11): persist one logical multi-entry date-tag drop
 * (Calendar day cell). Every target keeps its non-date tags and gets
 * `dateKey` swapped in — same rule as the single-entry
 * `handleSetEntryDateTag`. A multi-target drop is written with ONE
 * `saveMany` round-trip instead of N single-entry `save` calls (each of which
 * separately re-read the sidecar and recomputed the listing); the
 * single-target case keeps the plain `save` API.
 *
 * Returns the number of sidecars written (0 for an empty drop). Write
 * failures propagate to the caller so the host can surface the notice.
 */
export async function setDateTagForEntries(
  targets: readonly DirEntry[],
  dateKey: string,
  deps: TagSaveDeps
): Promise<number> {
  const updates: {
    entry: DirEntry;
    meta: { tags: string[]; description?: string };
  }[] = [];
  for (const entry of targets) {
    const current = deps.tagsByName.get(entry.path) ?? [];
    const kept = current.filter((tag) => !isDateTypedTag(tag));
    const description = deps.descByName.get(entry.path);
    updates.push({
      entry,
      meta: {
        // No no-op skip here: setting the date is an explicit "make this the
        // date", matching the single-entry handler's behavior (idempotent
        // write). Non-date tags are preserved, exactly like the single path.
        tags: deps.normalize([...kept, dateKey]),
        ...(description ? { description } : {}),
      },
    });
  }
  if (updates.length === 0) return 0;
  if (targets.length === 1) {
    await deps.save(updates[0].entry, updates[0].meta);
  } else {
    await deps.saveMany(updates);
  }
  return updates.length;
}

/**
 * P1-2 (gui-audit 2026-11): batch companion of `setDateTagForEntries` for
 * drops that clear the date (Gantt Triage). Entries that carry no date tag
 * are skipped (no sidecar write), mirroring the single-entry
 * `handleRemoveEntryDateTag` no-op guard — a drop where every entry is
 * already clean writes nothing. Multi-target writes go through ONE
 * `saveMany`.
 */
export async function removeDateTagsFromEntries(
  targets: readonly DirEntry[],
  deps: TagSaveDeps
): Promise<number> {
  const updates: {
    entry: DirEntry;
    meta: { tags: string[]; description?: string };
  }[] = [];
  for (const entry of targets) {
    const current = deps.tagsByName.get(entry.path) ?? [];
    const kept = current.filter((tag) => !isDateTypedTag(tag));
    if (kept.length === current.length) continue;
    const description = deps.descByName.get(entry.path);
    updates.push({
      entry,
      meta: {
        tags: deps.normalize(kept),
        ...(description ? { description } : {}),
      },
    });
  }
  if (updates.length === 0) return 0;
  if (targets.length === 1) {
    await deps.save(updates[0].entry, updates[0].meta);
  } else {
    await deps.saveMany(updates);
  }
  return updates.length;
}
