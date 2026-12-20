import { useCallback, useEffect, useRef, useState } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import type { SidecarMeta } from '../../../shared/whale-meta';
import { stripTagsFromName } from '-/services/tags';

/** The description field and the inline rename of the one selected entry. */
export function useTrayEditBuffers({
  single,
  readOnly,
  descByName,
  save,
  renameEntry,
  onError,
}: {
  /** The selected entry, or null for a multi-selection (nothing to edit). */
  single: DirEntry | null;
  readOnly: boolean;
  descByName: Map<string, string>;
  save: (entry: DirEntry, meta: SidecarMeta) => Promise<void>;
  renameEntry: (oldPath: string, newName: string) => Promise<void>;
  /** Failure sink for the saves that are otherwise silent (blur, Enter). */
  onError?: (msg: string) => void;
}) {
  const [desc, setDesc] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState('');
  const selectionKey = single?.path ?? null;
  const singleName = single?.name;

  // The edit buffers belong to the selected entry, not to the latest refresh.
  // `entries` and `descByName` take new identities on every directory refresh
  // (any tag save, an external file change), so resetting on them threw away a
  // typed description and closed a half-typed rename the moment the list
  // refreshed. Reset only when the selection moves to another entry, or away
  // from the single selection.
  const selectionKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (selectionKeyRef.current === selectionKey) return;
    selectionKeyRef.current = selectionKey;
    setRenaming(false);
    if (selectionKey === null) return;
    setDesc(descByName.get(selectionKey) ?? '');
    setNewName(stripTagsFromName(singleName ?? ''));
  }, [selectionKey, descByName, singleName]);

  // Same entry, refreshed metadata (a save elsewhere, undo, an external
  // change): follow the stored description — unless the user is inside the
  // field, where their unsaved text must win.
  const descFocusedRef = useRef(false);
  useEffect(() => {
    if (selectionKey === null || descFocusedRef.current) return;
    setDesc(descByName.get(selectionKey) ?? '');
  }, [selectionKey, descByName]);

  const handleSaveDescription = useCallback(async () => {
    if (!single) return;
    const current = descByName.get(single.path) ?? '';
    if (desc.trim() === current.trim()) return;
    try {
      await save(single, { description: desc.trim() });
    } catch (e) {
      // Blur-save is otherwise silent — a failure must surface somewhere
      // (and must not become an unhandled rejection from onBlur).
      onError?.(e instanceof Error ? e.message : String(e));
    }
  }, [single, desc, descByName, save, onError]);

  // Focus lives in a ref because the store-following effect reads it when a
  // refresh lands, which is not tied to a re-render of this component.
  const handleDescFocus = useCallback(() => {
    descFocusedRef.current = true;
  }, []);
  const handleDescBlur = useCallback(() => {
    descFocusedRef.current = false;
    void handleSaveDescription();
  }, [handleSaveDescription]);

  const handleRenameStart = useCallback(() => {
    if (!single) return;
    setNewName(stripTagsFromName(single.name));
    setRenaming(true);
  }, [single]);

  const handleRenameCommit = useCallback(async () => {
    if (!single || readOnly) return;
    const trimmed = newName.trim();
    if (!trimmed || trimmed === stripTagsFromName(single.name)) {
      setRenaming(false);
      return;
    }
    try {
      await renameEntry(single.path, trimmed);
      setRenaming(false);
    } catch (e) {
      onError?.(e instanceof Error ? e.message : String(e));
      // Keep the context notification and reset input on failure.
      setNewName(stripTagsFromName(single.name));
      setRenaming(false);
    }
  }, [single, readOnly, newName, renameEntry, onError]);

  return {
    desc,
    setDesc,
    renaming,
    setRenaming,
    newName,
    setNewName,
    handleRenameStart,
    handleRenameCommit,
    handleSaveDescription,
    handleDescFocus,
    handleDescBlur,
  };
}
