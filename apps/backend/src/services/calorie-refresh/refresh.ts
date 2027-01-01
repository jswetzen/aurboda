import { subMinutes } from 'date-fns'
import { z } from 'zod'

import { dayKey, dayStartInTz, shiftDayKey } from '../day-keys.ts'
import { mergeSpans, spansFollowing, takeLatestDays } from './days.ts'

export const CALORIE_REFRESH_STATE_NAME = 'calories_follow_weight'

/** Days recalculated per run, so an import of years of weigh-ins does not hold up the other computed metrics. */
export const MAX_DAYS_PER_RUN = 31

/** `updated_at` is when a transaction began, so a slow one can commit a change from before the last run. */
const OVERLAP_MINUTES = 2

const stateSchema = z.object({
  pending: z.array(z.object({ from: z.string(), to: z.string() })),
  seen: z.string(),
})

export interface CalorieRefreshDeps {
  computeAndStoreCalories: (
    user: string,
    start: Date,
    end: Date,
    options: { skipSync: boolean },
  ) => Promise<unknown>
  getDerivedMetricStamp: (user: string, name: string) => Promise<string | null>
  getMetricTimeRange: (user: string, metric: string) => Promise<{ max: Date; min: Date } | null>
  getMetricTimesChangedSince: (user: string, metric: string, since: Date) => Promise<Date[]>
  getTimeSeries: (user: string, metric: string, start: Date, end: Date) => Promise<[Date, number][]>
  getUserTimezone: (user: string) => Promise<string>
  setDerivedMetricStamp: (user: string, name: string, stamp: string) => Promise<void>
}

/**
 * Recalculates the calories burned of the days whose weight was added, corrected or deleted since the last run,
 * latest first. The first run only notes the time: what is already stored is left as it is. The state is written
 * last, so a run that fails is done again.
 */
export const refreshCaloriesAfterWeightChange = async (
  user: string,
  deps: CalorieRefreshDeps,
  now: Date = new Date(),
): Promise<{ days: number }> => {
  const save = (pending: { from: string; to: string }[]) =>
    deps.setDerivedMetricStamp(
      user,
      CALORIE_REFRESH_STATE_NAME,
      JSON.stringify({ pending, seen: now.toISOString() }),
    )

  const stored = await deps.getDerivedMetricStamp(user, CALORIE_REFRESH_STATE_NAME)
  if (stored === null) {
    await save([])
    return { days: 0 }
  }
  const state = stateSchema.parse(JSON.parse(stored))
  const since = subMinutes(new Date(state.seen), OVERLAP_MINUTES)
  const changed = (await deps.getMetricTimesChangedSince(user, 'weight', since)).filter((time) => time <= now)
  if (changed.length === 0 && state.pending.length === 0) {
    await save([])
    return { days: 0 }
  }

  const [timezone, heartRate] = await Promise.all([
    deps.getUserTimezone(user),
    deps.getMetricTimeRange(user, 'heart_rate'),
  ])
  if (!heartRate) {
    await save([])
    return { days: 0 }
  }
  const today = dayKey(now, timezone)
  const weighIns = changed.length > 0 ? await deps.getTimeSeries(user, 'weight', changed[0], now) : []
  const daysOf = (times: Date[]) => [...new Set(times.map((time) => dayKey(time, timezone)))]
  const following = spansFollowing(daysOf(changed), daysOf(weighIns.map(([time]) => time)), {
    first: dayKey(heartRate.min, timezone),
    today,
  })

  const { rest, taken } = takeLatestDays(mergeSpans([...state.pending, ...following]), MAX_DAYS_PER_RUN)
  const syncedFrom = shiftDayKey(today, 1 - MAX_DAYS_PER_RUN)
  let days = 0
  for (const { from, to } of taken) {
    const [start, end] = [dayStartInTz(from, timezone), dayStartInTz(shiftDayKey(to, 1), timezone)]
    // Older days stay out of the Health Connect queue, as in a full recalculation.
    await deps.computeAndStoreCalories(user, start, end, { skipSync: from < syncedFrom })
    days += Math.round((end.getTime() - start.getTime()) / 86_400_000)
  }
  await save(rest)
  return { days }
}
