import { useTranslation } from 'react-i18next';
import { ListItemIcon, ListItemText, Menu, MenuItem } from '@mui/material';
import EditIcon from '@mui/icons-material/Edit';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';

import type { DirEntry } from '../../../shared/ipc-types';
import { tagDisplayLabel } from '-/services/tag-display';
import { isPeriodTag } from '../../../shared/smart-tags';
import { dateTagRangeKey } from '../../domain/calendar';
import { usePeriodTagDialog } from '../PeriodTagDialog';
import { useTagMetaContext } from '-/hooks/TagMetaContextProvider';
import { useDirectoryContent } from '-/hooks/DirectoryContentContextProvider';

/**
 * Per-tag context menu (right-click a row's tag chip → Remove tag).
 * Single-MenuItem dialog — kept tiny on purpose (the whole action is a
 * single confirm). Moved out of `EntryContextMenu.tsx` (P3 file split);
 * it used to live in the same file because it shares the `t` + readOnly
 * pattern and the parent's anchor-position Menu machinery.
 */
export interface TagChipContextMenuProps {
  ctx:
    | {
        x: number;
        y: number;
        entry: DirEntry;
        tag: string;
      }
    | null;
  readOnly: boolean;
  onClose: () => void;
  onRemoveTag: (entry: DirEntry, tag: string) => Promise<void> | void;
  /**
   * H.23 P2-5 bulk variant: when the right-clicked row's entry is part of
   * a multi-selection, also offer a one-click "Remove from N files" action.
   * The parent supplies the pre-filtered list of selected entries.
   */
  isInBulkContext?: (entry: DirEntry) => boolean;
  selectedEntries?: readonly DirEntry[];
  onRemoveTagFromMany?: (entries: DirEntry[], tag: string) => Promise<number> | void;
  /** Failure sink — the remove handlers are fire-and-forget in the menu. */
  showError?: (msg: string) => void;
}

export function TagChipContextMenu(props: TagChipContextMenuProps) {
  const { t } = useTranslation();
  const { openDialog: openPeriodDialog } = usePeriodTagDialog();
  // Edit-period flow needs to read the current tags + write a new meta —
  // both go through the shared tag / directory contexts, not through
  // the parent callbacks.
  const { save } = useTagMetaContext();
  const { tagsByName, descByName, geoByName } = useDirectoryContent();
  const {
    ctx,
    readOnly,
    onClose,
    onRemoveTag,
    isInBulkContext,
    selectedEntries,
    onRemoveTagFromMany,
    showError,
  } = props;
  const bulk = ctx ? !!isInBulkContext?.(ctx.entry) : false;
  // Same closed-state guard as `EntryContextMenu` — `FileList` mounts
  // this one unconditionally too, and both context subscriptions
  // (`useTagMetaContext`, `useDirectoryContent`) would re-run on every render
  // for a menu that is not open. After all hooks, for the same reason.
  if (ctx === null) return null;

  return (
    <Menu
      open={ctx !== null}
      onClose={onClose}
      anchorReference="anchorPosition"
      anchorPosition={ctx ? { top: ctx.y, left: ctx.x } : undefined}
    >
      {ctx ? (
        <>
          {/* Phase 5 / §8: edit a period tag's start + end dates. Only
              shown for tags whose shape is a period (YYYYMMDD-YYYYMMDD).
              Opens the same PeriodTagDialog used by drop, pre-filled with
              the current bounds; on confirm we replace the old token
              (remove + add) in a single write via `save()`. The exclusion
              family rule guarantees only one period per file, so the
              remove + add pattern keeps invariant. Multi-select edit
              is left as a follow-up (would need a separate add-many
              primitive on `useListCommands`). */}
          {isPeriodTag(ctx.tag) ? (
            <MenuItem
              disabled={readOnly}
              data-testid="entry-context-edit-period"
              onClick={() => {
                const range = dateTagRangeKey(ctx.tag);
                if (!range) {
                  onClose();
                  return;
                }
                openPeriodDialog({
                  defaultStart: range.startKey,
                  defaultEnd: range.endKey,
                  onConfirm: async (newPeriod) => {
                    if (newPeriod === ctx.tag) {
                      // No change — just close.
                      return;
                    }
                    const oldTags = tagsByName.get(ctx.entry.path) ?? [];
                    // Drop the existing period token (the tag we
                    // right-clicked on) and append the new one. The exclusion
                    // family rule is implicit here: a file carries at
                    // most one period, so after this write it's exactly
                    // the new token.
                    const nextTags = [
                      ...oldTags.filter((t) => t !== ctx.tag),
                      newPeriod,
                    ];
                    const existing = descByName.get(ctx.entry.path);
                    const existingGeo = geoByName.get(ctx.entry.path);
                    // save() requires the full SidecarMeta (desc / geo
                    // / tags). Re-use whatever the directory context
                    // already has so we don't clobber unrelated fields.
                    // `Parameters<typeof save>[1]` infers the type without
                    // pulling SidecarMeta into this module's imports.
                    const meta = {
                      tags: nextTags,
                      ...(existing !== undefined ? { description: existing } : {}),
                      ...(existingGeo ? { geo: existingGeo } : {}),
                    } as Parameters<typeof save>[1];
                    try {
                      await save(ctx.entry, meta);
                    } catch (err) {
                      // The dialog has already closed by now; without this the
                      // user would see the old period chip and no explanation.
                      showError?.(
                        err instanceof Error ? err.message : String(err)
                      );
                    }
                  },
                });
                onClose();
              }}
            >
              <ListItemIcon>
                <EditIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>
                {t('editPeriodTag', {
                  defaultValue: 'Edit period dates',
                })}
              </ListItemText>
            </MenuItem>
          ) : null}
          {/* H.23 P2-5: single-entry removal (always present). */}
          <MenuItem
            disabled={readOnly}
            onClick={() => {
              void Promise.resolve(onRemoveTag(ctx.entry, ctx.tag)).catch(
                (e) => showError?.(e instanceof Error ? e.message : String(e))
              );
              onClose();
            }}
          >
            <ListItemIcon>
              <DeleteOutlineIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>
            {t('removeTagNamed', {
              tag: tagDisplayLabel(ctx.tag, t),
            })}
          </ListItemText>
        </MenuItem>
        {/* H.23 P2-5: bulk removal — only when the right-clicked chip is on a
            row that's part of a multi-selection. We use `selectedEntries`
            (not just the right-clicked one) so the user sees exactly how
            many files will be affected. The bulk path uses
            `useListCommands.removeTagFromMany` (single saveMany round-trip). */}
        {bulk &&
        selectedEntries &&
        selectedEntries.length > 1 &&
        onRemoveTagFromMany ? (
          <MenuItem
            disabled={readOnly}
            onClick={() => {
              void Promise.resolve(
                onRemoveTagFromMany(selectedEntries as DirEntry[], ctx.tag)
              ).catch((e) =>
                showError?.(e instanceof Error ? e.message : String(e))
              );
              onClose();
            }}
          >
            <ListItemIcon>
              <DeleteOutlineIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>
              {t('removeTagFromMany', {
                count: selectedEntries.length,
                tag: tagDisplayLabel(ctx.tag, t),
              })}
            </ListItemText>
          </MenuItem>
        ) : null}
        </>
      ) : null}
    </Menu>
  );
}
