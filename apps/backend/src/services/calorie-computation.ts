/**
 * Triggered after HR data is ingested (from Health Connect, Oura, Garmin).
 * Computes per-minute calories using the zone-METs model (calibrated HR zones
 * + lab/Mifflin-St Jeor BMR) and stores both `calories_active` and
 * `calories_total` with source 'aurboda'. Outbound sync is queued so the
 * mobile app can write `calories_active` back to Health Connect, unless the
 * user reads calories from a provider (`energy_source`): Health Connect's
 * daily total would then contain Aurboda's own numbers.
 *
 * For minutes without HR coverage in a covered day, a BMR/min floor point is
 * written so the daily sum naturally equals BMR + active.
 */

import type { BiologicalSex } from '@aurboda/api-spec'

import type { TimeSeriesPoint, UserSettings } from '../db/types.ts'

import { localMidnightToUtc } from '../db/health-connect.ts'
import { enqueueOutboundSyncInsertsIfChanged, getUserSettings } from '../db/index.ts'
import {
  deleteTimeSeriesBySource,
  getMetricTimeRange,
  getTimeSeries,
  insertTimeSeries,
} from '../db/time-series.ts'
import { isHealthConnectSyncableMetric, metricToHealthConnectType } from '../schema.ts'
import { auditError, auditInfo } from './audit-log.ts'
import {
  computeCaloriesPerMinuteZoneMets,
  defaultHrZoneThresholds,
  estimateBmrMifflinStJeor,
  type ZoneMetsCaloriePoint,
  type ZoneMetsContext,
} from './calories.ts'
import { hrZonesFromSettings } from './settings.ts'
import { markImpulsesDirty } from './training-load/dirty.ts'

const calculateAge = (birthDate: string): number => {
  const birth = new Date(birthDate)
  const today = new Date()
  let age = today.getFullYear() - birth.getFullYear()
  const monthDiff = today.getMonth() - birth.getMonth()
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
    age--
  }
  return age
}

const getLatestMetricValue = async (
  user: string,
  metric: string,
  beforeTime: Date,
  lookbackDays = 90,
): Promise<number | null> => {
  const lookbackStart = new Date(beforeTime.getTime() - lookbackDays * 24 * 60 * 60 * 1000)
  const data = await getTimeSeries(user, metric, lookbackStart, beforeTime)
  if (data.length === 0) return null
  return data[data.length - 1][1]
}

/**
 * Queue outbound sync entries for active-calorie data points (best-effort).
 *
 * When `skipSync` is true (used during full historical recomputes), no entries
 * are queued to avoid flooding the outbound queue with thousands of old data
 * points that would starve more important entries (exercises, weight, etc.).
 *
 * For normal incremental computation (triggered by new HR data), every
 * recomputed minute is offered regardless of its timestamp, but only minutes
 * that are new or whose value changed since they were last queued get a row.
 */
export const enqueueCalorieSync = async (
  user: string,
  points: { time: Date; end_time: Date; kcal_active: number }[],
): Promise<void> => {
  try {
    if (points.length === 0) return
    if (!isHealthConnectSyncableMetric('calories_active')) return
    const hcRecordType = metricToHealthConnectType.calories_active
    if (!hcRecordType) return

    await enqueueOutboundSyncInsertsIfChanged(
      user,
      'time_series',
      hcRecordType,
      points.map((p) => ({
        entity_id: `calories_active|${p.time.toISOString()}`,
        payload: {
          end_time: p.end_time.toISOString(),
          metric: 'calories_active',
          time: p.time.toISOString(),
          unit: 'kcal',
          value: p.kcal_active,
        },
      })),
    )
  } catch (err) {
    auditError(user, 'data', 'Failed to enqueue calorie outbound sync', { error: String(err) })
  }
}

/** The training load impulses from `fromTime` on are recomputed from the new calories on the next read. */
const invalidateTrainingLoadImpulses = async (user: string, fromTime: Date): Promise<void> => {
  try {
    await markImpulsesDirty(user, fromTime)
  } catch (err) {
    auditError(user, 'data', 'Failed to invalidate training load impulses', { error: String(err) })
  }
}

/** Default resting HR (bpm) when the user has no resting_heart_rate metric. */
const DEFAULT_RESTING_HR = 60

const skippedResult = (
  reason: string,
  bmrSource: 'lab' | 'mifflin_st_jeor' = 'mifflin_st_jeor',
): CalorieComputationResult => ({
  bmr_source: bmrSource,
  points_computed: 0,
  points_stored: 0,
  skipped_reason: reason,
})

export interface CalorieComputationResult {
  points_computed: number
  points_stored: number
  bmr_source: 'lab' | 'mifflin_st_jeor'
  skipped_reason?: string
}

/**
 * Resolve the BMR (kcal/day) to use for calorie computation.
 *
 * Priority: latest `basal_metabolic_rate` metric (e.g. InBody lab measurement,
 * looked back up to 2 years) → Mifflin-St Jeor fallback from weight/height/age/sex.
 * Returns null if no usable inputs are available.
 */
const resolveBmr = async (
  user: string,
  beforeTime: Date,
  inputs: {
    sex: BiologicalSex
    age: number
    weight_kg: number
    height_cm: number | null
  },
): Promise<{ value: number; source: 'lab' | 'mifflin_st_jeor' } | null> => {
  const labBmr = await getLatestMetricValue(user, 'basal_metabolic_rate', beforeTime, 730)
  if (labBmr !== null && labBmr > 0) return { source: 'lab', value: labBmr }
  if (inputs.height_cm === null || inputs.height_cm <= 0) return null
  return {
    source: 'mifflin_st_jeor',
    value: estimateBmrMifflinStJeor(inputs.weight_kg, inputs.height_cm, inputs.age, inputs.sex),
  }
}

/**
 * Resolve the zone-METs context for a user from already-loaded settings.
 * Picks the most-recent observed HR max (settings.training_load.observed_hr_max)
 * with a 220-age fallback and the zones `hrZonesFromSettings` picks, then applies
 * one more post-hoc fallback if those zones look unusable for this user
 * (e.g. zone-1 start at or below resting HR).
 */
export const resolveZoneMetsContext = (
  settings: UserSettings,
  age: number,
  restingHr: number,
): ZoneMetsContext => {
  const observedMax = settings.training_load?.observed_hr_max ?? 220 - age
  let { zones } = hrZonesFromSettings(settings)
  if (zones[1] <= restingHr) zones = defaultHrZoneThresholds(restingHr, observedMax)
  return { observed_hr_max: observedMax, resting_hr: restingHr, zones }
}

/**
 * Build per-minute time_series points covering every minute in [dayStart, dayEnd)
 * for `calories_total` (BMR-floored) and `calories_active`, merging HR-derived
 * points where present and BMR/min floors for uncovered minutes.
 */
const buildFullDayPoints = (
  dayStartMs: number,
  dayEndMs: number,
  bmrPerMin: number,
  hrPoints: ZoneMetsCaloriePoint[],
): { total: TimeSeriesPoint[]; active: TimeSeriesPoint[] } => {
  const hrByMinute = new Map<number, ZoneMetsCaloriePoint>()
  for (const p of hrPoints) hrByMinute.set(Math.floor(p.time.getTime() / 60_000), p)

  const total: TimeSeriesPoint[] = []
  const active: TimeSeriesPoint[] = []
  for (let ms = dayStartMs; ms < dayEndMs; ms += 60_000) {
    const minuteKey = Math.floor(ms / 60_000)
    const p = hrByMinute.get(minuteKey)
    const totalKcal = p?.kcal_total ?? bmrPerMin
    const activeKcal = p?.kcal_active ?? 0
    const time = new Date(ms)
    total.push({ metric: 'calories_total', source: 'aurboda', time, unit: 'kcal', value: totalKcal })
    if (activeKcal > 0) {
      active.push({ metric: 'calories_active', source: 'aurboda', time, unit: 'kcal', value: activeKcal })
    }
  }
  return { active, total }
}

interface DayRange {
  start: Date
  end: Date
}

/** The next local midnight; the +26h buffer makes 23h and 25h days land on the right one. */
const nextLocalDayStart = (dayStart: Date, timezone?: string): Date =>
  getLocalDayStart(new Date(dayStart.getTime() + 26 * 60 * 60 * 1000), timezone)

/** Every local day that [start, end) touches, whole. */
const localDaysOverlapping = (start: Date, end: Date, timezone?: string): DayRange[] => {
  const lastTouched = new Date(Math.max(end.getTime() - 1, start.getTime()))
  const days: DayRange[] = []
  let dayStart = getLocalDayStart(start, timezone)
  while (dayStart <= lastTouched) {
    const dayEnd = nextLocalDayStart(dayStart, timezone)
    days.push({ end: dayEnd, start: dayStart })
    dayStart = dayEnd
  }
  return days
}

interface CalorieInputs {
  bmr: { value: number; source: 'lab' | 'mifflin_st_jeor' }
  zoneCtx: ZoneMetsContext
}

/** The user's measurements as of just before `end`, or why calories cannot be computed from them. */
const resolveCalorieInputs = async (
  user: string,
  settings: UserSettings,
  person: { age: number; sex: BiologicalSex },
  end: Date,
): Promise<CalorieInputs | { skipped_reason: string }> => {
  const asOf = new Date(end.getTime() - 1)
  const weight = await getLatestMetricValue(user, 'weight', asOf)
  if (weight === null) return { skipped_reason: 'no weight data' }
  // The `height` metric is stored in metres (canonical unit 'm'); Mifflin-St Jeor
  // needs centimetres, so convert before passing it in.
  const heightMeters = await getLatestMetricValue(user, 'height', asOf, 3650)
  const heightCm = heightMeters !== null ? heightMeters * 100 : null

  const bmr = await resolveBmr(user, asOf, { ...person, height_cm: heightCm, weight_kg: weight })
  if (bmr === null) return { skipped_reason: 'no BMR and no height for fallback' }

  const restingHr = (await getLatestMetricValue(user, 'resting_heart_rate', asOf)) ?? DEFAULT_RESTING_HR
  return { bmr, zoneCtx: resolveZoneMetsContext(settings, person.age, restingHr) }
}

const computeAndStoreDay = async (
  user: string,
  { start, end }: DayRange,
  { bmr, zoneCtx }: CalorieInputs,
  queueSync: boolean,
): Promise<{ points_computed: number; points_stored: number }> => {
  const hrData = await getTimeSeries(user, 'heart_rate', start, end)

  await deleteTimeSeriesBySource(user, 'calories_active', 'aurboda', start, end)
  await deleteTimeSeriesBySource(user, 'calories_active', 'aurboda_gap_fill', start, end)
  await deleteTimeSeriesBySource(user, 'calories_total', 'aurboda', start, end)

  const allHrPoints =
    hrData.length === 0
      ? []
      : computeCaloriesPerMinuteZoneMets({
          bmr_kcal_per_day: bmr.value,
          hr_samples: hrData,
          zone_context: zoneCtx,
        })

  // The hold-forward loop can extend up to MAX_HOLD_MINUTES-1 past the last
  // HR sample's minute, so its tail may land in the next day. Clamp before
  // writing/queueing so DB rows and outbound sync entries stay in lock-step.
  const hrPoints = allHrPoints.filter((p) => p.time >= start && p.time < end)

  const { total, active } = buildFullDayPoints(start.getTime(), end.getTime(), bmr.value / 1440, hrPoints)
  await insertTimeSeries(user, [...total, ...active])
  if (queueSync) await enqueueCalorieSync(user, hrPoints)

  return { points_computed: hrPoints.length, points_stored: total.length + active.length }
}

/**
 * Compute and store calories for the local day(s) overlapping a time range.
 *
 * Because `calories_total` is sourced exclusively from aurboda per-minute
 * data (no fallback to HC/Garmin daily aggregates), the BMR/min floor must
 * cover every minute of every affected day, so the caller's [start, end) is
 * expanded to whole local days.
 *
 * Each day is computed from the measurements as of its own end, so the result
 * does not depend on which other days are in the range. A day before the first
 * weigh-in (or height) takes the ones as of the range's end.
 *
 * Idempotent: a day's prior aurboda rows are deleted before it is written.
 */
export const computeAndStoreCalories = async (
  user: string,
  start: Date,
  end: Date,
  options?: { skipSync?: boolean },
): Promise<CalorieComputationResult> => {
  const settings = await getUserSettings(user)
  if (!settings) return skippedResult('no settings')

  const sex = settings.sex as BiologicalSex | undefined
  if (!sex) return skippedResult('sex not set')
  if (!settings.birth_date) return skippedResult('birth_date not set')
  const person = { age: calculateAge(settings.birth_date), sex }

  const days = localDaysOverlapping(start, end, settings.device_timezone)
  const inputsAt = (at: Date) => resolveCalorieInputs(user, settings, person, at)
  const atRangeEnd = await inputsAt(days[days.length - 1].end)
  const queueSync = !options?.skipSync && (settings.energy_source ?? 'aurboda') === 'aurboda'

  const result: CalorieComputationResult = {
    bmr_source: 'mifflin_st_jeor',
    points_computed: 0,
    points_stored: 0,
  }
  let firstStored: Date | undefined
  try {
    for (const [index, day] of days.entries()) {
      const own = index === days.length - 1 ? atRangeEnd : await inputsAt(day.end)
      const inputs = 'skipped_reason' in own ? atRangeEnd : own
      if ('skipped_reason' in inputs) {
        result.skipped_reason = inputs.skipped_reason
        continue
      }
      firstStored ??= day.start
      const stored = await computeAndStoreDay(user, day, inputs, queueSync)
      result.points_computed += stored.points_computed
      result.points_stored += stored.points_stored
      result.bmr_source = inputs.bmr.source
    }
  } finally {
    if (firstStored) await invalidateTrainingLoadImpulses(user, firstStored)
  }
  return result
}

/**
 * Used by full-recompute to align day boundaries to local midnight.
 */
const getDeviceTimezone = async (user: string): Promise<string | undefined> => {
  const settings = await getUserSettings(user)
  return (settings?.device_timezone as string) ?? undefined
}

const getLocalDayStart = (utcTime: Date, timezone?: string): Date => {
  if (!timezone) {
    const dayMs = 24 * 60 * 60 * 1000
    return new Date(Math.floor(utcTime.getTime() / dayMs) * dayMs)
  }
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    day: '2-digit',
    month: '2-digit',
    timeZone: timezone,
    year: 'numeric',
  })
  const localDateStr = formatter.format(utcTime)
  return localMidnightToUtc(localDateStr, timezone)
}

/**
 * Processes in daily chunks to avoid memory issues. Deletes existing aurboda
 * calorie data for each chunk before recomputing.
 */
export const computeAndStoreCaloriesAll = async (
  user: string,
): Promise<CalorieComputationResult & { days_processed: number }> => {
  const range = await getMetricTimeRange(user, 'heart_rate')
  if (!range) {
    return {
      bmr_source: 'mifflin_st_jeor',
      days_processed: 0,
      points_computed: 0,
      points_stored: 0,
      skipped_reason: 'no HR data found',
    }
  }

  const timezone = await getDeviceTimezone(user)

  let totalComputed = 0
  let totalStored = 0
  let daysProcessed = 0
  let bmrSource: 'lab' | 'mifflin_st_jeor' = 'mifflin_st_jeor'

  // Walk local-midnight day boundaries from min..max. Re-anchor each
  // iteration via getLocalDayStart so DST transitions (23h / 25h days)
  // stay aligned to local midnight rather than drifting by an hour for
  // every chunk after the first DST event.
  let chunkStart = getLocalDayStart(range.min, timezone)
  const lastDay = getLocalDayStart(range.max, timezone)

  while (chunkStart.getTime() <= lastDay.getTime()) {
    const nextChunkStart = nextLocalDayStart(chunkStart, timezone)
    const result = await computeAndStoreCalories(user, chunkStart, nextChunkStart, {
      skipSync: true,
    })

    totalComputed += result.points_computed
    totalStored += result.points_stored
    if (result.bmr_source === 'lab') bmrSource = 'lab'
    daysProcessed++

    chunkStart = nextChunkStart
  }

  auditInfo(user, 'data', `Full calorie recompute: ${totalStored} points across ${daysProcessed} days`, {
    bmr_source: bmrSource,
  })

  return {
    bmr_source: bmrSource,
    days_processed: daysProcessed,
    points_computed: totalComputed,
    points_stored: totalStored,
  }
}

/**
 * Best-effort, never throws.
 */
export const triggerCalorieComputation = async (user: string, start: Date, end: Date): Promise<void> => {
  try {
    const result = await computeAndStoreCalories(user, start, end)
    if (result.points_stored > 0) {
      auditInfo(user, 'data', `Computed ${result.points_stored} calorie points`, {
        bmr_source: result.bmr_source,
      })
    }
  } catch (err) {
    auditError(user, 'data', 'Calorie computation failed', { error: String(err) })
  }
}
