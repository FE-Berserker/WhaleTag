import path from 'path';
import { BrowserWindow, dialog } from 'electron';
import {
  acceptRootsFromRenderer,
  flushKnownRootsWrites,
  rememberPickedRoot,
} from '../known-roots';
import {
  setAllowedRoots,
  setReadOnlyRoots,
  getAllowedRoots,
} from '../allowed-roots';
import { foldPath } from '../path-fold';
import { closeIndexDb } from '../index-worker-host';
import { syncWatchedRoots } from '../dir-watcher';
import { recoverRegisteredSampleGuides } from '../sample-guide-migration';
import { triggerStartupMigration } from '../migrate-date-tags';
import { typedHandle } from './typed';
import { parseNetworkAddress, shareAddress } from '../../shared/win-share-rules';

/** The exact UNC share root, or null for a local/device/non-share path. */
function networkLocationRoot(raw: string): string | null {
  if (process.platform !== 'win32' || typeof raw !== 'string') return null;
  const resolved = path.resolve(raw);
  if (!resolved.startsWith('\\\\')) return null;
  const parsed = parseNetworkAddress(resolved);
  if (!parsed?.share || parsed.share.toLowerCase() === 'ipc$') return null;
  return shareAddress(parsed.host, parsed.share);
}

/**
 * Native approval for a UNC location restored from an older renderer state.
 * The pure lexical known-roots check has already refused it without SMB IO;
 * only an explicit Add location response may put it into that trust record.
 */
function approveRestoredNetworkLocations(addresses: string[], win: BrowserWindow | null): boolean {
  const options = {
    type: 'question' as const,
    buttons: [addresses.length === 1 ? 'Add location' : 'Add locations', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    title: 'Add network location',
    message: addresses.length === 1
      ? `Add this network location?\n\n${addresses[0]}`
      : `Add these ${addresses.length} network locations?`,
    detail: `${addresses.join('\n')}\n\nApproved locations are connected and made available in WhaleTag.`,
    noLink: true,
  };
  const response = win
    ? dialog.showMessageBoxSync(win, options)
    : dialog.showMessageBoxSync(options);
  return response === 0;
}

/**
 * Location-root handlers: the parent probe + the renderer's
 * `fs:setAllowedRoots` sync push. Split out of the old god-registrar `ipc.ts`
 * (docs/01 §13) — behavior is verbatim; only the module boundary is new.
 */

export function registerFsRootsHandlers(): void {
  typedHandle('fs:parentDir', (_event, dirPath) => path.dirname(dirPath));

  // Raw (un-folded) roots from the previous push. index-db keys its
  // connection cache by the exact renderer-pushed strings, so removed
  // locations must be diffed against these — `getAllowedRoots()` is
  // case-folded/normalized and its entries wouldn't match the db keys
  // (docs/04 §10).
  let lastSyncedRoots: string[] = [];
  // One batched recovery prompt on the first root sync only. Unknown roots on
  // later pushes are simply refused, so a compromised renderer cannot generate
  // a modal-dialog loop or clear a refusal by removing/re-adding an address.
  let firstRootSync = true;

  // The renderer syncs its configured locations here so write handlers can
  // confine mutations to those roots (see assertWithinAllowedRoot). The push
  // is filtered through the main-process record of directories the user
  // actually picked (known-roots.ts) — otherwise a compromised renderer could
  // register `/` and defeat the whole boundary.
  typedHandle(
    'fs:setAllowedRoots',
    (event, roots, readOnlyRoots) => {
      const incoming = roots ?? [];
      const offerNetworkRestore = firstRootSync;
      firstRootSync = false;
      let decision = acceptRootsFromRenderer(incoming);
      if (offerNetworkRestore) {
        const candidates = [
          ...new Map(
            decision.refused
              .map((raw) => networkLocationRoot(raw))
              .filter((raw): raw is string => raw !== null)
              .map((raw) => [foldPath(path.resolve(raw)), raw])
          ).values(),
        ].slice(0, 8);
        if (candidates.length > 0) {
          const win = BrowserWindow.fromWebContents(event.sender);
          if (approveRestoredNetworkLocations(candidates, win)) {
            for (const address of candidates) rememberPickedRoot(address);
            decision = acceptRootsFromRenderer(incoming);
            // The location works in this session even if the disk write later
            // fails; surface that failure rather than rejecting the root IPC.
            void flushKnownRootsWrites().catch((error: unknown) => {
              console.error('[roots] saving approved network locations failed:', error);
            });
          }
        }
      }
      const { accepted: next, refused } = decision;
      for (const raw of refused) {
        console.warn(
          '[roots] ignoring a location that was never picked by the user:',
          raw
        );
      }
      // A root that disappeared = a removed location: close its index.db in
      // the worker so per-location handles don't leak for the rest of the
      // session (docs/04 §10). Fire-and-forget — a later query for a still-
      // registered root simply reopens its db lazily.
      //
      // Compare folded paths: the renderer can re-push the same location with a
      // different spelling (`C:\Foo` vs `c:\foo`, trailing separator). Exact
      // string comparison treated those as removals and closed a live db.
      const nextFolded = new Set(next.map((r) => foldPath(path.resolve(r))));
      for (const prev of lastSyncedRoots) {
        if (next.includes(prev)) continue;
        if (nextFolded.has(foldPath(path.resolve(prev)))) continue;
        void closeIndexDb(prev).catch((e: unknown) => {
          // The location is gone from the UI either way, but a handle that
          // failed to close keeps index.db locked on disk — worth a log line.
          console.warn('[fs-roots] closing the index of a removed location failed:', prev, e);
        });
      }
      lastSyncedRoots = [...next];
      setAllowedRoots(next);
      // Read-only is a property of a location the renderer already knows.
      // Accept only entries that survived the known-roots filter: a root that
      // was refused above must not be able to make anything read-only, and a
      // stale entry for a removed location must not outlive it.
      setReadOnlyRoots(
        (readOnlyRoots ?? []).filter((r) =>
          nextFolded.has(foldPath(path.resolve(r)))
        )
      );
      // docs/04 §10: reconcile fs.watch coverage with the same root set (added
      // locations get a watcher, removed ones are closed). Drives the
      // `fs:dirChanged` push + incremental index rebuilds on external change.
      syncWatchedRoots(next);
      // The startup date-tag migration must wait for this push: at bootstrap
      // the root set is always still empty (the renderer hasn't mounted yet),
      // so running it there silently did nothing (docs/09 §24). The trigger's
      // once-guard keeps later re-pushes (location add/remove) from re-running.
      void triggerStartupMigration(getAllowedRoots());
      void recoverRegisteredSampleGuides(next).catch((error: unknown) => {
        console.warn('[onboarding] could not check interrupted guide migrations:', error);
      });
    }
  );
}
