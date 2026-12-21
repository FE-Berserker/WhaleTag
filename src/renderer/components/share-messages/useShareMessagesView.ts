import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { WhaleLocation } from '../../../shared/ipc-types';
import {
  canDeleteShareMessage,
  type ShareMessage,
  type ShareMessagesView,
} from '../../../shared/share-messages';
import { errorMessage } from '-/services/errors';
import { ipcApi } from '-/services/ipc-api';
import { SHARE_CHANGED_EVENT } from '../../domain/share-network';
import {
  EMPTY_MESSAGE_TRAYS,
  isOwnMessage,
  splitMessages,
} from '../../domain/share-mentions';

/**
 * The share is read again this often while the panel is open: files written
 * under `.whale` raise no directory event (docs/22 §8).
 */
export const SHARE_MESSAGES_POLL_MS = 5_000;

export interface ErrorNote {
  /** A failed read clears away with the next good read; a failed change stays until the next change. */
  source: 'read' | 'write';
  message: string;
}

interface ShareMessagesViewOptions {
  location: WhaleLocation;
  /** The one file the panel is narrowed to (the properties tray), if it is. */
  file: string | undefined;
}

/**
 * The share as this account sees it (docs/22 §8): read once the panel stands
 * somewhere, again every `SHARE_MESSAGES_POLL_MS` while the page is visible,
 * and again whenever the share says it changed. `change` runs one change
 * against the share; a read that set out before a change, or an answer that
 * came back after a newer one, is made up for by a read once the last change
 * on its way has landed.
 */
export function useShareMessagesView({ location, file }: ShareMessagesViewOptions) {
  const [view, setView] = useState<ShareMessagesView | null>(null);
  const [error, setError] = useState<ErrorNote | null>(null);
  const [busy, setBusy] = useState(false);

  // A change on the share makes every read that started before it obsolete;
  // no read starts while a change is on its way (it would see the old state).
  const mutation = useRef(0);
  const inFlight = useRef(0);
  /**
   * Set when the view must be read afresh once the changes on their way have
   * landed: a read came up meanwhile, or an answer was passed over.
   */
  const reread = useRef(false);
  /** The number of the last change started, so an older answer landing later is known. */
  const lastChange = useRef(0);
  /** The read of the moment, for `change` to read again with. */
  const readNow = useRef<(() => void) | null>(null);
  /**
   * Where the panel stands — its location and file — once mounted there, and
   * null in between: the answer of a change counts only for the place it was
   * made for, and for none once the panel is gone.
   */
  const standing = useRef<string | null>(null);
  const place = `${location.path}\u0000${file ?? ''}`;

  useEffect(() => {
    standing.current = place;
    reread.current = false;
    return () => {
      standing.current = null;
    };
  }, [place]);

  useEffect(() => {
    let cancelled = false;
    let reading = false;
    let rereadAfterRead = false;
    const request = { locationPath: location.path, ...(file ? { file } : {}) };
    const read = (): void => {
      if (inFlight.current > 0) {
        // It would see the state from before the change: `change` reads anew
        // once the last change on its way has landed.
        reread.current = true;
        return;
      }
      if (reading) {
        // Poll, focus and visibility events can arrive together. Keep one
        // read in flight and make one fresh request after it, so an older,
        // slower snapshot can never overwrite a newer answer.
        rereadAfterRead = true;
        return;
      }
      reading = true;
      const seen = mutation.current;
      const current = (): boolean => !cancelled && seen === mutation.current;
      void ipcApi
        .getShareMessages(request)
        .then((next) => {
          if (!current()) {
            // A change began since this read set out, so what it brought is
            // the state from before it: read again for the state after the
            // change (its own answer is that only when it went through) — at
            // once, or once the change has landed while it still is on its way.
            if (!cancelled) read();
            return;
          }
          setView(next);
          setError((note) => (note?.source === 'read' ? null : note));
        })
        .catch((e) => {
          if (current()) setError({ source: 'read', message: errorMessage(e) });
        })
        .finally(() => {
          reading = false;
          if (!cancelled && rereadAfterRead) {
            rereadAfterRead = false;
            read();
          }
        });
    };
    read();
    readNow.current = read;
    const readWhenVisible = (): void => {
      if (document.visibilityState === 'visible') read();
    };
    const timer = window.setInterval(readWhenVisible, SHARE_MESSAGES_POLL_MS);
    window.addEventListener('focus', readWhenVisible);
    document.addEventListener('visibilitychange', readWhenVisible);
    window.addEventListener(SHARE_CHANGED_EVENT, read);
    return () => {
      cancelled = true;
      readNow.current = null;
      window.clearInterval(timer);
      window.removeEventListener('focus', readWhenVisible);
      document.removeEventListener('visibilitychange', readWhenVisible);
      window.removeEventListener(SHARE_CHANGED_EVENT, read);
    };
  }, [location.path, file]);

  /**
   * One change on the share; its answer replaces the view — unless a later
   * change was started meanwhile (that answer is the newer state) or the
   * panel moved on to another location or file. An answer passed over is
   * made up for by a read once the last change on its way has landed.
   */
  const change = useCallback(
    async (call: () => Promise<ShareMessagesView>): Promise<boolean> => {
      const mine = (lastChange.current += 1);
      const madeFor = place;
      mutation.current += 1;
      inFlight.current += 1;
      setBusy(true);
      setError(null);
      try {
        const next = await call();
        if (standing.current !== null && standing.current === madeFor && mine === lastChange.current) {
          setView(next);
        } else {
          reread.current = true;
        }
        return true;
      } catch (e) {
        if (standing.current === madeFor) {
          setError({ source: 'write', message: errorMessage(e) });
        }
        return false;
      } finally {
        inFlight.current -= 1;
        setBusy(inFlight.current > 0);
        // A read passed over while changes were on their way, or an answer
        // passed over: read the state afresh once the last one has landed.
        if (inFlight.current === 0 && reread.current) {
          reread.current = false;
          readNow.current?.();
        }
      }
    },
    [place]
  );

  const participants = useMemo(() => view?.participants ?? [], [view]);
  const identity = view?.identity ?? null;
  const { unread, read, sent } = useMemo(
    () => (view ? splitMessages(view) : EMPTY_MESSAGE_TRAYS),
    [view]
  );
  // What this account is shown, on any tab: a card counts the notes about
  // its file among these — sent ones included — not the ones meant for somebody else.
  const about = useMemo(
    () => (file: string | undefined): number =>
      unread.filter((m) => m.file === file).length +
      read.filter((m) => m.file === file).length +
      sent.filter((m) => m.file === file).length,
    [unread, read, sent]
  );

  const mine = useCallback(
    (message: ShareMessage): boolean => identity !== null && isOwnMessage(message, identity),
    [identity]
  );

  /** Whether this account may delete a message; the main process checks again. */
  const deletable = useCallback(
    (message: ShareMessage): boolean =>
      view !== null &&
      canDeleteShareMessage(message, {
        identity: view.identity,
        ownShare: view.identityLocked,
        canWrite: view.canWrite,
      }),
    [view]
  );

  const canWriteMessages = view !== null && view.canWrite && identity !== null;
  return {
    view,
    error,
    setError,
    busy,
    change,
    participants,
    identity,
    unread,
    read,
    sent,
    about,
    mine,
    deletable,
    canWriteMessages,
  };
}
