import { useId, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import { Box, IconButton, Stack, Tooltip, Typography } from '@mui/material';
import LightbulbOutlinedIcon from '@mui/icons-material/LightbulbOutlined';
import NavigateNextOutlinedIcon from '@mui/icons-material/NavigateNextOutlined';
import VisibilityOutlinedIcon from '@mui/icons-material/VisibilityOutlined';
import CloseIcon from '@mui/icons-material/Close';
import { dismissTip, type TipId } from '-/reducers/settings';
import type { RootState } from '-/reducers';
import { useCoachHighlight, type CoachTarget } from '-/hooks/useCoachHighlight';
import type { ViewMode } from '../../shared/whale-meta';
import {
  useOptionalSettingsDialog,
  type SettingsSectionId,
} from './SettingsDialogProvider';

/**
 * First-run tips shown as a one-line strip above the file list (docs/10 §18).
 * Tips rotate in a fixed order; dismissing one stores its id in
 * `settings.tipsDismissed` so it never comes back until the tutorial's
 * "Show tips again" resets the list. With nothing left to show the strip
 * renders nothing — it must never take space from the list.
 *
 * Each tip can point at the control it describes: a `show` target spotlights
 * it — the rest of the window dims, a ring marks the control and a callout
 * repeats the tip (`hooks/useCoachHighlight`; the button only renders while
 * the control is on screen), a `settingsSection` opens Settings on that tab.
 * A tip with a `view` only joins the rotation while that view is the active
 * one (`viewMode` from the directory context, handed in by `MainLayout`), so
 * the board, calendar and knowledge-graph tips arrive when they can be tried.
 */

// Static literals on purpose: scripts/check-unused-locale-keys.test.ts only
// sees keys written as quoted strings.
const TIPS: {
  id: TipId;
  titleKey: string;
  bodyKey: string;
  show?: CoachTarget;
  settingsSection?: SettingsSectionId;
  view?: ViewMode;
}[] = [
  { id: 'views', titleKey: 'tipViewsTitle', bodyKey: 'tipViewsBody', show: 'views' },
  { id: 'properties', titleKey: 'tipPropertiesTitle', bodyKey: 'tipPropertiesBody', show: 'properties' },
  { id: 'search', titleKey: 'tipSearchTitle', bodyKey: 'tipSearchBody', show: 'search' },
  {
    id: 'board',
    titleKey: 'tipBoardTitle',
    bodyKey: 'tipBoardBody',
    show: 'board',
    view: 'task',
  },
  {
    id: 'calendar',
    titleKey: 'tipCalendarTitle',
    bodyKey: 'tipCalendarBody',
    show: 'calendar',
    view: 'calendar',
  },
  {
    id: 'graph',
    titleKey: 'tipGraphTitle',
    bodyKey: 'tipGraphBody',
    show: 'graph',
    view: 'knowledge-graph',
  },
  {
    id: 'shortcuts',
    titleKey: 'tipShortcutsTitle',
    bodyKey: 'tipShortcutsBody',
    settingsSection: 'keyboard',
  },
];

export default function TipsBanner({ viewMode }: { viewMode?: ViewMode }): JSX.Element | null {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  const settings = useOptionalSettingsDialog();
  const dismissed = useSelector((state: RootState) => state.settings?.tipsDismissed ?? []);
  const [index, setIndex] = useState(0);
  const labelId = useId();

  const visible = TIPS.filter(
    (tip) => !dismissed.includes(tip.id) && (tip.view === undefined || tip.view === viewMode)
  );
  const tip = visible[index % visible.length];
  const { available, highlight } = useCoachHighlight(
    tip?.show ?? null,
    tip
      ? {
          title: t(tip.titleKey),
          body: t(tip.bodyKey),
          dismissLabel: t('coachDismiss'),
          closeHint: t('coachCloseHint'),
        }
      : undefined,
  );
  if (!tip) return null;
  // Modulo keeps the index in range for any dismissal pattern: dismissing the
  // current tip advances naturally to the next one at the same index.
  const canShow =
    (Boolean(tip.show) && available) || Boolean(tip.settingsSection && settings);

  const handleShow = () => {
    if (tip.show && available) {
      highlight();
    } else if (tip.settingsSection) {
      settings?.openDialog({ section: tip.settingsSection });
    }
  };

  return (
    <Box
      component="section"
      aria-labelledby={labelId}
      data-testid="tips-banner"
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        px: 1.5,
        py: 0.5,
        borderBottom: '1px solid',
        borderColor: 'divider',
        bgcolor: 'action.hover',
        minHeight: 36,
      }}
    >
      <LightbulbOutlinedIcon color="primary" fontSize="small" sx={{ flexShrink: 0 }} />
      <Typography
        id={labelId}
        variant="body2"
        component="div"
        noWrap
        sx={{ flex: 1, minWidth: 0 }}
        title={t(tip.bodyKey)}
      >
        <Box component="strong" sx={{ fontWeight: 600 }}>
          {t(tip.titleKey)}
        </Box>
        {' — '}
        {t(tip.bodyKey)}
      </Typography>
      <Stack direction="row" sx={{ flexShrink: 0 }}>
        {canShow ? (
          <Tooltip title={t('coachShow')}>
            <IconButton
              size="small"
              aria-label={t('coachShow')}
              data-testid="tips-show"
              onClick={handleShow}
            >
              <VisibilityOutlinedIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        ) : null}
        {visible.length > 1 ? (
          <Tooltip title={t('tipsNext')}>
            <IconButton
              size="small"
              aria-label={t('tipsNext')}
              data-testid="tips-next"
              onClick={() => setIndex((i) => i + 1)}
            >
              <NavigateNextOutlinedIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        ) : null}
        <Tooltip title={t('tipsDismiss')}>
          <IconButton
            size="small"
            aria-label={t('tipsDismiss')}
            data-testid="tips-dismiss"
            onClick={() => dispatch(dismissTip(tip.id))}
          >
            <CloseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Stack>
    </Box>
  );
}
