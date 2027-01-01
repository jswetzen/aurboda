import type { RecalculateCaloriesResponse } from '@aurboda/api-spec'

import { addDays, differenceInCalendarDays, parseISO, subDays } from 'date-fns'

import { localDateKey, parseSince } from '../../utils/chart-range'

/** Each recalculated minute is queued for Health Connect, so a long range would hold up everything else queued. */
export const RECALCULATE_MAX_DAYS = 31

const METRICS: ReadonlySet<string> = new Set(['calories_active', 'calories_total', 'weight'])

/** The metrics whose page offers the recalculation: calories burned, and the weight they follow from. */
export const offersCalorieRecalculation = (metric: string): boolean => METRICS.has(metric)

export const defaultRecalculateDays = (now: Date): { from: string; to: string } => ({
  from: localDateKey(subDays(now, 6)),
  to: localDateKey(now),
})

/** The chosen days, both included, as the instants the API takes; or what is wrong with them. */
export const recalculateRange = (
  { from, to }: { from: string; to: string },
  now: Date,
): { end: string; start: string } | { error: string } => {
  if (!parseSince(from) || !parseSince(to)) return { error: 'Pick both dates.' }
  if (from > to) return { error: 'The first day is after the last.' }
  if (to > localDateKey(now)) return { error: 'The last day is in the future.' }
  const start = parseISO(from)
  const end = addDays(parseISO(to), 1)
  if (differenceInCalendarDays(end, start) > RECALCULATE_MAX_DAYS) {
    return { error: `Pick at most ${RECALCULATE_MAX_DAYS} days at a time.` }
  }
  return { end: end.toISOString(), start: start.toISOString() }
}

const SKIPPED_TEXT: Record<string, string> = {
  'birth_date not set': 'your birth date is not set in Settings',
  'no BMR and no height for fallback': 'there is no height or measured resting metabolism',
  'no settings': 'your sex and birth date are not set in Settings',
  'no weight data': 'there is no weigh-in from the 90 days before',
  'sex not set': 'your sex is not set in Settings',
}

export const recalculateOutcome = ({
  points_stored = 0,
  skipped_reason,
}: RecalculateCaloriesResponse): { ok: boolean; text: string } => {
  if (!skipped_reason) return { ok: true, text: 'Calories recalculated.' }
  const reason = SKIPPED_TEXT[skipped_reason] ?? skipped_reason
  return points_stored > 0
    ? { ok: true, text: `Calories recalculated, except for some days: ${reason}.` }
    : { ok: false, text: `Nothing was recalculated: ${reason}.` }
}
