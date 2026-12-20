import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { SHARE_MESSAGE_MAX_LENGTH, type ShareMessagesView } from '../../../shared/share-messages';
import {
  completeMention,
  insertMention,
  mentionCandidates,
  mentionQueryAt,
  type MentionQuery,
} from '../../domain/share-mentions';

interface MentionComposerOptions {
  participants: ShareMessagesView['participants'];
  identity: string | null;
}

/**
 * The composer's field with its @ list: the text, the @-mention being typed,
 * the list of accounts offered for it and the one highlighted in it.
 */
export function useMentionComposer({ participants, identity }: MentionComposerOptions) {
  const [text, setText] = useState('');
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  // The @-mention being typed, and the account highlighted in the list under the field.
  const [query, setQuery] = useState<MentionQuery | null>(null);
  const [active, setActive] = useState(0);
  // The `@` whose list an Escape closed: it stays closed while the caret is in that word.
  const dismissedAt = useRef<number | null>(null);
  const highlighted = useRef<HTMLLIElement | null>(null);
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const caretAfter = useRef<number | null>(null);

  // The caret goes where the inserted @name ends, once the field shows it.
  useEffect(() => {
    const caret = caretAfter.current;
    if (caret === null) return;
    caretAfter.current = null;
    inputRef.current?.setSelectionRange(caret, caret);
  }, [text]);

  // After the button's menu is closed by a pick, the field takes the focus.
  // Not in the click itself: the menu is still open then and pulls the focus
  // back into itself. Closing it hands the focus to its button, as Escape
  // does — and that is right for Escape, so the menu keeps that behaviour.
  const focusAfterMenu = useRef(false);
  useEffect(() => {
    if (anchor !== null || !focusAfterMenu.current) return;
    focusAfterMenu.current = false;
    inputRef.current?.focus();
  }, [anchor]);

  // The highlighted account stays in view when the list is walked with the keyboard.
  useEffect(() => {
    const el = highlighted.current;
    if (query !== null && el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [active, query]);

  /**
   * Puts a picked account at the caret — from the button's menu, or a chip
   * dropped here. The list of the @ being typed is over, as it is after a
   * keystroke: it was open for a text the insertion has moved, and completing
   * it would slice the new text at the old place.
   */
  const pick = useCallback((name: string): void => {
    if (anchor !== null) focusAfterMenu.current = true;
    else inputRef.current?.focus();
    setAnchor(null);
    dismissedAt.current = null;
    setQuery(null);
    setActive(0);
    const { text: next, caret } = insertMention(text, name, inputRef.current?.selectionStart ?? text.length);
    caretAfter.current = caret;
    setText(next);
  }, [text, anchor]);

  /** Who is offered for the mention being typed. */
  const candidates = useMemo(
    () => (query === null ? [] : mentionCandidates(query, participants, identity)),
    [query, participants, identity]
  );

  /** Looks for the mention being typed at the caret; the list of accounts follows it. */
  const follow = useCallback((value: string, caret: number): void => {
    const found = mentionQueryAt(value, caret);
    if (found === null) {
      dismissedAt.current = null;
      setQuery(null);
      return;
    }
    setActive(0);
    if (dismissedAt.current === found.at) return;
    setQuery(found);
  }, []);

  /** Puts the chosen account where the mention is being typed. */
  const complete = (name: string): void => {
    if (query === null) return;
    const { text: next, caret } = completeMention(text, query, name);
    const limit = Math.min(next.length, SHARE_MESSAGE_MAX_LENGTH);
    caretAfter.current = Math.min(caret, limit);
    setText(next.slice(0, limit));
    setQuery(null);
    inputRef.current?.focus();
  };

  const listOpen = query !== null && candidates.length > 0;
  // The list may shrink under the highlighted account — a change on the share
  // read while it is open — so the highlight is held inside it.
  const highlightedIndex = Math.min(active, candidates.length - 1);
  return {
    text,
    setText,
    inputRef,
    anchor,
    setAnchor,
    query,
    setQuery,
    active,
    setActive,
    dismissedAt,
    highlighted,
    pick,
    follow,
    complete,
    candidates,
    listOpen,
    highlightedIndex,
  };
}
