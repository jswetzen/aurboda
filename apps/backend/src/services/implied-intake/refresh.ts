import { type DataSource, IMPLIED_INTAKE_WINDOW_DAYS, impliedIntakeMetrics } from '@aurboda/api-spec'

import type {
  FlaggedWindow,
  MetricChangeAggregate,
  SampleRangeAggregate,
  TimeSeriesPoint,
  UserSettings,
} from '../../db/index.ts'
import type { Sample } from './estimate.ts'

import { dayKey, dayStartInTz, shiftDayKey } from '../day-keys.ts'
import { impliedIntakePoints } from './series.ts'
import { impliedIntakeStamp, type ImpliedIntakeStampInputs } from './stamp.ts'

export const IMPLIED_INTAKE_STATE_NAME = 'implied_intake'

/** Complete days before today whose calories are checked for a change on every run. */
export const STAMP_CALORIE_DAYS = 60

export interface ImpliedIntakeMetricsDeps {
  energySourcesFor: (user: string, metrics: readonly string[]) => Promise<DataSource[]>
  getDailyCalories: (user: string, start: Date, end: Date, tz: string) => Promise<Map<string, number>>
  getDerivedMetricStamp: (user: string, name: string) => Promise<string | null>
  getFlaggedWindows: (user: string, start: Date, end: Date) => Promise<FlaggedWindow[]>
  getMetricChangeAggregates: (
    user: string,
    metrics: readonly string[],
  ) => Promise<Record<string, MetricChangeAggregate>>
  getSampleRangeAggregate: (
    user: string,
    metric: string,
    sources: readonly string[],
    start: Date,
    end: Date,
  ) => Promise<SampleRangeAggregate>
  getTimeSeries: (user: string, metric: string, start: Date, end: Date) => Promise<Sample[]>
  getUserSettings: (user: string) => Promise<Pick<UserSettings, 'energy_source'> | null>
  getUserTimezone: (user: string) => Promise<string>
  reconcileTimeSeries: (
    user: string,
    source: string,
    metrics: readonly string[],
    points: TimeSeriesPoint[],
  ) => Promise<{ removed: number; written: number }>
  setDerivedMetricStamp: (user: string, name: string, stamp: string) => Promise<void>
}

export type ImpliedIntakeRefreshResult =
  | { skipped: true }
  | { removed: number; skipped: false; written: number }

const recentCalories = async (
  user: string,
  deps: ImpliedIntakeMetricsDeps,
  today: string,
  tz: string,
  now: Date,
): Promise<Pick<ImpliedIntakeStampInputs, 'calories' | 'calories_today'>> => {
  const sources = await deps.energySourcesFor(user, ['calories_total'])
  const todayStart = dayStartInTz(today, tz)
  const [calories, sinceMidnight] = await Promise.all([
    deps.getSampleRangeAggregate(
      user,
      'calories_total',
      sources,
      dayStartInTz(shiftDayKey(today, -STAMP_CALORIE_DAYS), tz),
      todayStart,
    ),
    deps.getSampleRangeAggregate(user, 'calories_total', sources, todayStart, now),
  ])
  return { calories, calories_today: sinceMidnight.count > 0 }
}

const loadPoints = async (
  user: string,
  deps: ImpliedIntakeMetricsDeps,
  flagged: FlaggedWindow[],
  tz: string,
  now: Date,
): Promise<TimeSeriesPoint[]> => {
  const weights = await deps.getTimeSeries(user, 'weight', new Date(0), now)
  const first = weights[0]
  if (!first) return []
  // The first estimates' windows reach back before the first weigh-in.
  const start = dayStartInTz(shiftDayKey(dayKey(first[0], tz), 1 - IMPLIED_INTAKE_WINDOW_DAYS.default), tz)
  const calories = await deps.getDailyCalories(user, start, now, tz)
  return impliedIntakePoints({ calories, flagged, tz, weights }, now)
}

/**
 * Brings the user's stored estimated intake up to date, unless nothing in its stamp changed since the last run. The
 * stamp is read before the calculation, so a change landing meanwhile makes the next run differ and redo it.
 */
export const refreshImpliedIntakeMetric = async (
  user: string,
  deps: ImpliedIntakeMetricsDeps,
  now: Date = new Date(),
): Promise<ImpliedIntakeRefreshResult> => {
  const [aggregates, flagged, settings, timezone, stored] = await Promise.all([
    deps.getMetricChangeAggregates(user, ['weight']),
    deps.getFlaggedWindows(user, new Date(0), now),
    deps.getUserSettings(user),
    deps.getUserTimezone(user),
    deps.getDerivedMetricStamp(user, IMPLIED_INTAKE_STATE_NAME),
  ])
  const weight = aggregates.weight ?? { changed_at: null, count: 0, deleted: 0 }
  const today = dayKey(now, timezone)
  const stamp = impliedIntakeStamp({
    ...(weight.count === 0
      ? { calories: null, calories_today: false }
      : await recentCalories(user, deps, today, timezone, now)),
    energy_source: settings?.energy_source ?? 'aurboda',
    flagged,
    timezone,
    today,
    weight,
  })
  if (stamp === stored) return { skipped: true }

  const points = weight.count === 0 ? [] : await loadPoints(user, deps, flagged, timezone, now)
  const { removed, written } = await deps.reconcileTimeSeries(user, 'aurboda', impliedIntakeMetrics, points)
  await deps.setDerivedMetricStamp(user, IMPLIED_INTAKE_STATE_NAME, stamp)
  return { removed, skipped: false, written }
}
