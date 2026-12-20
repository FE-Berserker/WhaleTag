import type { TFunction } from 'i18next';

import PromptDialog from '-/components/PromptDialog';
import { basename } from '-/services/path-util';

import type { CreateRequest } from './useDirectoryTreeActions';

/** The two prompts behind the tree's menus: "New folder / file" and "Rename". */
export interface TreeDialogsProps {
  t: TFunction;
  createKind: CreateRequest | null;
  renameTarget: string | null;
  onConfirmCreate: (name: string) => Promise<void>;
  onCreateClose: () => void;
  onConfirmRename: (newName: string) => Promise<void>;
  onRenameClose: () => void;
}

export function TreeDialogs({
  t,
  createKind,
  renameTarget,
  onConfirmCreate,
  onCreateClose,
  onConfirmRename,
  onRenameClose,
}: TreeDialogsProps) {
  return (
    <>
      <PromptDialog
        open={createKind !== null}
        title={createKind?.kind === 'folder' ? t('newFolder') : t('newFile')}
        label={t('name')}
        onConfirm={onConfirmCreate}
        onClose={onCreateClose}
      />

      <PromptDialog
        open={renameTarget !== null}
        title={t('rename')}
        label={t('name')}
        defaultValue={renameTarget ? basename(renameTarget) : ''}
        onConfirm={onConfirmRename}
        onClose={onRenameClose}
      />
    </>
  );
}
