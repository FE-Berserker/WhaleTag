import type { SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, Chip, Tab, Tabs } from '@mui/material';

import type { ShareMessage } from '../../../shared/share-messages';

export type TabValue = 'unread' | 'read' | 'sent';

interface MessageTabsProps {
  tab: TabValue;
  onTabChange: (event: SyntheticEvent, next: TabValue) => void;
  /** What is for this account and not read yet: the unread tab counts it. */
  unread: ShareMessage[];
}

/** The three tabs of the workbench panel, each over a board of cards. */
export function MessageTabs({ tab, onTabChange, unread }: MessageTabsProps) {
  const { t } = useTranslation();
  return (
    <Tabs
      value={tab}
      onChange={onTabChange}
      sx={{ borderBottom: 1, borderColor: 'divider' }}
      data-testid="share-message-tabs"
    >
      <Tab
        value="unread"
        label={
          <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75 }}>
            {t('msgTabUnread')}
            {unread.length > 0 ? (
              <Chip size="small" label={unread.length} sx={{ height: 18, fontSize: 11 }} />
            ) : null}
          </Box>
        }
      />
      <Tab value="read" label={t('msgTabRead')} />
      <Tab value="sent" label={t('msgTabSent')} />
    </Tabs>
  );
}
