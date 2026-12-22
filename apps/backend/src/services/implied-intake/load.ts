import type { GetImpliedIntakeQuery, ImpliedIntakeResult } from '@aurboda/api-spec'

import type { FlaggedWindow } from '../../db/index.ts'
import type { ImpliedIntakeMetricsDeps } from './refresh.ts'

import { dayEndInTz, dayKey, dayStartInTz, shiftDayKey } from '../day-keys.ts'
import { flaggedDays, flaggedExclusion, withoutFlagged } from '../flagged-windows.ts'
import { estimateIntake, type Sample } from './estimate.ts'

export type ImpliedIntakeDeps = Pick<
  ImpliedIntakeMetricsDeps,
  'getDailyCalories' | 'getFlaggedWindows' | 'getTimeSeries' | 'getUserSettings' | 'getUserTimezone'
>

export type ImpliedIntakeOutcome =
  | { data: ImpliedIntakeResult; success: true }
  | { error: string; success: false }

const roundOrNull = (n: number | null, decimals = 0): number | null =>
  n === null ? null : Number(n.toFixed(decimals))

const exclusionOf = (
  flagged: FlaggedWindow[],
  weights: Sample[],
  calories: Map<string, number>,
  today: string,
  tz: string,
) => {
  const days = flaggedDays(flagged, tz)
  return flaggedExclusion(flagged, {
    excluded_days: [...calories].filter(([key, kcal]) => kcal > 0 && key < today && days.has(key)).length,
    excluded_points: withoutFlagged(weights, ([time]) => time.getTime(), flagged).excluded,
  })
}

/** The intake estimate for one window; refused for a `date` after the user's today. */
export const getImpliedIntake = async (
  user: string,
  { date, include_flagged: includeFlagged, window_days: windowDays }: GetImpliedIntakeQuery,
  deps: ImpliedIntakeDeps,
  now: Date = new Date(),
): Promise<ImpliedIntakeOutcome> => {
  const [settings, tz] = await Promise.all([deps.getUserSettings(user), deps.getUserTimezone(user)])
  const today = dayKey(now, tz)
  const end = date ?? today
  if (end > today) return { error: `date ${end} is in the future (today is ${today})`, success: false }

  const windowStart = shiftDayKey(end, 1 - windowDays)
  const from = dayStartInTz(windowStart, tz)
  const to = end === today ? now : dayEndInTz(end, tz)
  const [weights, calories, flagged] = await Promise.all([
    deps.getTimeSeries(user, 'weight', from, to),
    deps.getDailyCalories(user, from, to, tz),
    includeFlagged ? [] : deps.getFlaggedWindows(user, from, to),
  ])
  const { interval, weight_slope_kg_per_day, ...estimate } = estimateIntake({
    calories,
    end,
    flagged,
    today,
    tz,
    weights,
    window_days: windowDays,
  })
  return {
    data: {
      ...estimate,
      date: end,
      energy_source: settings?.energy_source ?? 'aurboda',
      expenditure: roundOrNull(estimate.expenditure),
      interval: interval && { high: Math.round(interval.high), low: Math.round(interval.low) },
      value: roundOrNull(estimate.value),
      weight_slope_kg_per_week: roundOrNull(weight_slope_kg_per_day && weight_slope_kg_per_day * 7, 3),
      window_days: windowDays,
      window_start: windowStart,
      ...exclusionOf(flagged, weights, calories, today, tz),
    },
    success: true,
  }
}
