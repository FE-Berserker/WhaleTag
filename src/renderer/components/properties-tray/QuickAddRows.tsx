import { Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';

import type { WorkflowStage } from '-/domain/workflow';
import type { usePeriodTagDialog } from '-/components/PeriodTagDialog';
import { SmartTagChip, StageChip, PeriodChip } from '-/components/QuickTagChips';
import { tagDisplayLabel } from '-/services/tag-display';
import {
  SMART_TAGS,
  RATING_TAGS,
  RATING_COLOR,
  QUADRANT_TAGS,
  quadrantColor,
  resolveSmartTag,
  smartTagGlyph,
  smartTagI18nKey,
} from '../../../shared/smart-tags';

/**
 * The smart / rating / workflow / quadrant quick-add rows of the properties
 * tray. The single-selection panel and the multi-selection panel render these
 * same four rows — same chips, same labels, same click handlers, same
 * `!readOnly` / `stages.length > 0` guards — so they live here once instead of
 * being maintained twice.
 *
 * Rendering contract: this component returns a Fragment, so the rows stay
 * DIRECT children of the caller's `<Stack spacing={2}>` in the DOM (no extra
 * wrapper element, no change to Stack's spacing selector).
 */

/** The write-side actions from `useTagActions` that these rows call. */
export interface QuickAddTagActions {
  addSmartTag: (tag: string) => Promise<void>;
  setRating: (tag: string) => Promise<void>;
  setWorkflow: (tag: string, stageValues: string[]) => Promise<void>;
  setQuadrant: (tag: string) => Promise<void>;
  setPeriod: (period: string) => Promise<void>;
}

interface QuickAddRowsProps {
  readOnly: boolean;
  /** User-defined workflow stages (`workflow.stages`). */
  stages: WorkflowStage[];
  /** `stages.map((s) => s.value)` — the single-workflow exclusion set. */
  stageValues: string[];
  /** `settings.tagColors` — per-tag accent for the stage chips. */
  tagColors: Record<string, string>;
  tagActions: QuickAddTagActions;
  /** `usePeriodTagDialog().openDialog` — opened by the period chip. */
  openPeriodDialog: ReturnType<typeof usePeriodTagDialog>['openDialog'];
}

export function QuickAddRows({
  readOnly,
  stages,
  stageValues,
  tagColors,
  tagActions,
  openPeriodDialog,
}: QuickAddRowsProps) {
  const { t } = useTranslation();
  return (
    <>
      {/* Smart tag quick-add: stamps today/now/yesterday/... on the file.
          Period chip lives in the SAME row as smart tags (it's a
          date-family template too) — same layout as TagGroups.tsx,
          visually distinguished only by its DateRange icon + violet
          accent. Click opens PeriodTagDialog. */}
      {!readOnly && (
        <QuickRow label={t('smartTags')}>
          {SMART_TAGS.map((def) => (
            <SmartTagChip
              key={def.functionality}
              def={def}
              label={t(smartTagI18nKey(def.functionality))}
              onClick={() => {
                const resolved = resolveSmartTag(
                  def.functionality,
                  new Date()
                );
                if (resolved) void tagActions.addSmartTag(resolved);
              }}
            />
          ))}
          <PeriodChip
            label={t('tagPeriod')}
            hint={t('periodHint')}
            onClick={() =>
              openPeriodDialog({
                onConfirm: (period) => {
                  void tagActions.setPeriod(period);
                },
              })
            }
          />
        </QuickRow>
      )}

      {/* Ratings: 1..5 stars. Mutually exclusive — replaces existing rating. */}
      {!readOnly && (
        <QuickRow label={t('ratings')}>
          {RATING_TAGS.map((def) => {
            const resolved = resolveSmartTag(
              def.functionality,
              new Date()
            );
            return (
              <SmartTagChip
                key={def.functionality}
                def={def}
                label={smartTagGlyph(def.functionality) ?? def.title}
                color={RATING_COLOR}
                onClick={() => {
                  if (resolved) void tagActions.setRating(resolved);
                }}
              />
            );
          })}
        </QuickRow>
      )}

      {/* Workflow: dynamic stages from the user's settings. */}
      {!readOnly && stages.length > 0 && (
        <QuickRow label={t('workflow')}>
          {stages.map((stage) => (
            <StageChip
              key={stage.id}
              value={stage.value}
              label={tagDisplayLabel(stage.value, t)}
              // `||` not `??`: a cleared tag stores an empty-string marker
              // which must fall back to the stage's own color.
              color={tagColors[stage.value] || stage.color}
              onClick={() =>
                void tagActions.setWorkflow(stage.value, stageValues)
              }
            />
          ))}
        </QuickRow>
      )}

      {/* Task quadrant (Eisenhower matrix). Mutually exclusive. */}
      {!readOnly && (
        <QuickRow label={t('quadrant')}>
          {QUADRANT_TAGS.map((def) => {
            const resolved = resolveSmartTag(
              def.functionality,
              new Date()
            );
            return (
              <SmartTagChip
                key={def.functionality}
                def={def}
                label={t(smartTagI18nKey(def.functionality))}
                color={quadrantColor(def.functionality)}
                onClick={() => {
                  if (resolved) void tagActions.setQuadrant(resolved);
                }}
              />
            );
          })}
        </QuickRow>
      )}
    </>
  );
}

/** Compact label + chip-row used by the smart / rating / workflow / quadrant
 *  quick-add sections. Keeps the visual rhythm of "label : chips" without
 *  each section reimplementing the same Stack/sx. */
function QuickRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <Stack
      direction="row"
      sx={{ alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}
    >
      <Typography variant="caption" color="text.secondary">
        {label}:
      </Typography>
      {children}
    </Stack>
  );
}
