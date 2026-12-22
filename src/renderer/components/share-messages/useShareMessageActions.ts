import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import type { WhaleLocation } from '../../../shared/ipc-types';
import type { ShareMessage, ShareMessagesView } from '../../../shared/share-messages';
import { useConfirmOptional } from '-/components/ConfirmDialogProvider';
import { ipcApi } from '-/services/ipc-api';
import type { TabValue } from './MessageTabs';

interface ShareMessageActionsOptions {
  location: WhaleLocation;
  /** The one file a note is about (the properties tray), if there is one. */
  file: string | undefined;
  compact: boolean;
  /** Runs one change on the share; true once it went through. */
  change: (call: () => Promise<ShareMessagesView>) => Promise<boolean>;
  canSend: boolean;
  /** The text without its ends, as it is sent. */
  body: string;
  /** The @names of the draft. */
  mentions: string[];
  /** The account picked in the chooser. */
  choice: string;
  setText: (text: string) => void;
  setTab: (tab: TabValue) => void;
  setRechoose: (rechoose: boolean) => void;
}

/** What the panel does on the share: post a note, mark one as read, delete one, choose the account. */
export function useShareMessageActions({
  location,
  file,
  compact,
  change,
  canSend,
  body,
  mentions,
  choice,
  setText,
  setTab,
  setRechoose,
}: ShareMessageActionsOptions) {
  const { t } = useTranslation();
  const confirm = useConfirmOptional();

  // A note sent from here shows up on the sent tab only: the tab opens for
  // it, so that the sender sees it land.
  const submit = useCallback(async () => {
    if (!canSend) return;
    const posted = await change(() =>
      file
        ? ipcApi.postShareMessage({ locationPath: location.path, text: body, mentions, file })
        : ipcApi.postShareMessage({ locationPath: location.path, text: body, mentions })
    );
    if (posted) {
      setText('');
      if (!compact) setTab('sent');
    }
  }, [canSend, change, file, compact, location.path, body, mentions, setText, setTab]);

  const markRead = useCallback(
    (id: string): void => {
      void change(() => ipcApi.readShareMessages({ locationPath: location.path, ids: [id] }));
    },
    [change, location.path]
  );

  /** Asks first: hidden here now, permanently gone once every participant deletes it. */
  const remove = useCallback(
    (message: ShareMessage): void => {
      void (async () => {
        const yes = await confirm({
          title: t('msgDelete'),
          message: t('msgDeleteConfirm'),
          confirmLabel: t('delete'),
          danger: true,
        });
        if (!yes) return;
        await change(() =>
          ipcApi.deleteShareMessage({
            locationPath: location.path,
            id: message.id,
            ...(file ? { file } : {}),
          })
        );
      })();
    },
    [change, confirm, file, location.path, t]
  );

  const choose = useCallback(async () => {
    if (choice === '') return;
    const chosen = await change(() =>
      ipcApi.setShareMessageIdentity({ locationPath: location.path, name: choice })
    );
    if (chosen) setRechoose(false);
  }, [choice, change, location.path, setRechoose]);
  return { submit, markRead, remove, choose };
}
