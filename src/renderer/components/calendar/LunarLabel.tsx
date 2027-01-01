import { useMemo } from 'react';
import { Typography } from '@mui/material';
import { lunarDayLabel } from '../../domain/lunar';

export default function LunarLabel({ date }: { date: Date }) {
  const label = useMemo(() => lunarDayLabel(date), [date]);
  if (!label) return null;
  return (
    <Typography
      variant="caption"
      sx={{ mr: 'auto', fontSize: '0.65rem', color: 'text.secondary', lineHeight: 1 }}
    >
      {label}
    </Typography>
  );
}
