import type { DirEntry } from '../../shared/ipc-types';
import { ipcApi } from './ipc-api';

/**
 * How long a folder's listing is taken as it was read. The message board
 * reads the share again every thirty seconds; a listing older than that is
 * read anew when it is, behind the cards that show it.
 */
export const LISTING_FRESH_MS = 30_000;

/** The folders whose listings are held: as many as were asked for last. */
const LISTING_FOLDERS_HELD = 64;

interface Held {
  /** The last listing read, however old; null until one was. */
  listing: { entries: DirEntry[]; readAt: number } | null;
  /** The read on its way, if one is. */
  reading: Promise<DirEntry[]> | null;
}

const held = new Map<string, Held>();

/** A folder is held under one spelling of its path: Windows does not mind the case. */
const keyOf = (folder: string): string => folder.toLowerCase();

/**
 * The listing of a folder. The cards of the message board each want to know
 * whether their file is still there — hundreds of them, in a few folders —
 * so a listing is read once per folder and held: everybody asking while a
 * read is on its way gets that read, everybody asking within
 * `LISTING_FRESH_MS` gets the listing as it was read, and only then is the
 * folder read again.
 *
 * A read that fails holds nothing of a folder read for the first time; of a
 * folder read before, it keeps what was read before, for whoever would
 * rather show that than nothing (`peekFolder`).
 */
export function listFolder(folder: string, now: number = Date.now()): Promise<DirEntry[]> {
  const key = keyOf(folder);
  const known = held.get(key);
  if (known?.reading) return known.reading;
  if (known?.listing && now - known.listing.readAt < LISTING_FRESH_MS) {
    touch(key, known);
    return Promise.resolve(known.listing.entries);
  }
  const state: Held = { listing: known?.listing ?? null, reading: null };
  held.set(key, state);
  state.reading = ipcApi
    .listDirectory(folder)
    .then(
      (entries) => {
        held.set(key, { listing: { entries, readAt: Date.now() }, reading: null });
        evict();
        return entries;
      },
      (e: unknown) => {
        if (held.get(key) !== state) throw e;
        if (state.listing) held.set(key, { listing: state.listing, reading: null });
        else held.delete(key);
        throw e;
      }
    );
  return state.reading;
}

/**
 * The listing held for a folder, however old — for showing a file at once
 * while a listing older than a moment is read again. Undefined for a folder
 * never read.
 */
export function peekFolder(folder: string): DirEntry[] | undefined {
  const key = keyOf(folder);
  const known = held.get(key);
  if (!known) return undefined;
  touch(key, known);
  return known.listing?.entries;
}

/** Forgets every listing: the next ask reads the folder again. */
export function forgetListings(): void {
  held.clear();
}

/** A folder asked for again is held on to in preference to one asked for long ago. */
function touch(key: string, state: Held): void {
  held.delete(key);
  held.set(key, state);
}

function evict(): void {
  if (held.size <= LISTING_FOLDERS_HELD) return;
  for (const [key, state] of held) {
    if (state.reading !== null) continue;
    held.delete(key);
    if (held.size <= LISTING_FOLDERS_HELD) return;
  }
}
