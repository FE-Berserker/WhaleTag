import { useTranslation } from 'react-i18next';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Box,
  Chip,
  Stack,
  Typography,
} from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import NewReleasesOutlinedIcon from '@mui/icons-material/NewReleasesOutlined';
// Bundled as text by webpack (`asset/source`); tests get the real file text via
// scripts/test-asset-stub.cjs.
import changelog from '../../../../CHANGELOG.md';
import { parseReleaseNotes, releaseNotesGroupKey } from './release-notes';

/**
 * "What's new in {{version}}" (docs/10 §18): the current version's section
 * of CHANGELOG.md, rendered under About so an upgrader can see what changed
 * without leaving the app. Collapsed by default — it is reference material,
 * not the first thing a new user should read. Renders nothing when the
 * running version has no section (dev builds, unreleased bumps).
 */
export function ReleaseNotesBlock({
  version,
  defaultExpanded = false,
}: {
  version: string;
  defaultExpanded?: boolean;
}): JSX.Element | null {
  const { t, i18n } = useTranslation();
  const notes = parseReleaseNotes(changelog, version, i18n.language);
  if (!notes || notes.itemCount === 0) return null;

  return (
    <Accordion
      disableGutters
      defaultExpanded={defaultExpanded}
      data-testid="release-notes"
      sx={{
        '&::before': { display: 'none' },
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: '1px !important',
      }}
    >
      <AccordionSummary
        expandIcon={<ExpandMoreIcon />}
        aria-controls="release-notes-content"
        id="release-notes-header"
      >
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, minWidth: 0 }}>
          <NewReleasesOutlinedIcon fontSize="small" sx={{ color: 'text.secondary' }} />
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {t('aboutWhatsNew', { version: notes.version })}
          </Typography>
          {notes.date ? (
            <Chip
              size="small"
              label={t('aboutReleaseDate', { date: notes.date })}
              sx={{ height: 20, fontSize: 11 }}
            />
          ) : null}
        </Stack>
      </AccordionSummary>
      <AccordionDetails id="release-notes-content">
        <Stack sx={{ gap: 1.5 }}>
          {notes.groups.map((group) => {
            const headingKey = releaseNotesGroupKey(group.heading);
            return (
              <Box key={group.heading}>
                <Typography
                  variant="overline"
                  component="div"
                  sx={{ color: 'text.secondary', display: 'block' }}
                >
                  {headingKey ? t(headingKey) : group.heading}
                </Typography>
                <Stack component="ul" sx={{ m: 0, p: 0, listStyle: 'none', gap: 0.75 }}>
                  {group.items.map((item, index) => (
                    <Box
                      component="li"
                      key={`${group.heading}-${index}`}
                      sx={{ pl: 1.5, borderLeft: 2, borderColor: 'divider' }}
                    >
                      {item.title ? (
                        <Typography variant="body2" component="div" sx={{ fontWeight: 600 }}>
                          {item.title}
                        </Typography>
                      ) : null}
                      {item.body ? (
                        <Typography variant="body2" color="text.secondary" component="div">
                          {item.body}
                        </Typography>
                      ) : null}
                    </Box>
                  ))}
                </Stack>
              </Box>
            );
          })}
        </Stack>
      </AccordionDetails>
    </Accordion>
  );
}

export default ReleaseNotesBlock;
