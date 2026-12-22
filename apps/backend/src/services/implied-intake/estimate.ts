import {
  IMPLIED_INTAKE_KCAL_PER_KG,
  IMPLIED_INTAKE_MAX_HALF_WIDTH_KCAL,
  IMPLIED_INTAKE_MINIMUMS,
  type ImpliedIntakeMissing,
  type ImpliedIntakeUntrustedReason,
} from '@aurboda/api-spec'

import type { FlaggedWindow } from '../../db/index.ts'

import { dayKey } from '../day-keys.ts'
import { flaggedDays, inFlaggedWindow } from '../flagged-windows.ts'

export type Sample = [Date, number]

export interface IntakeInputs {
  /** kcal burned per local day (`YYYY-MM-DD`), past the window too: the latest day may still be partial and is left out */
  calories: ReadonlyMap<string, number>
  flagged: FlaggedWindow[]
  /** The user's current local day, whose calories are still partial */
  today: string
  tz: string
  /** Kilograms, every source */
  weights: Sample[]
}

/** The usable values per local day, keyed by days since the epoch so a window is a run of integers. */
export interface IntakeDays {
  calories: ReadonlyMap<number, number>
  today: number
  weights: ReadonlyMap<number, number>
}

export interface IntakeWindow {
  /** Last local day, `YYYY-MM-DD` */
  end: string
  window_days: number
}

export interface IntakeEstimate {
  excluded_days: number
  expenditure: number | null
  interval: { high: number; low: number } | null
  missing: ImpliedIntakeMissing[]
  n_calorie_days: number
  n_weigh_ins: number
  trusted: boolean
  untrusted_reasons: ImpliedIntakeUntrustedReason[]
  value: number | null
  weight_slope_kg_per_day: number | null
}

const DAY_MS = 86_400_000

/** What each half of the window needs before the halves are compared for a changed intake. */
const HALF_MINIMUMS = { calorie_days: 4, weigh_in_span_days: 5, weigh_ins: 4 } as const
const CHANGED_MIN_KCAL = 500
const CHANGED_Z = 1.96

/** 0.90 quantiles of Student's t for 1 to 40 degrees of freedom (a 42-day window has at most 40). */
const T_90 = [
  3.078, 1.886, 1.638, 1.533, 1.476, 1.44, 1.415, 1.397, 1.383, 1.372, 1.363, 1.356, 1.35, 1.345, 1.341,
  1.337, 1.333, 1.33, 1.328, 1.325, 1.323, 1.321, 1.319, 1.318, 1.316, 1.315, 1.314, 1.313, 1.311, 1.31,
  1.309, 1.309, 1.308, 1.307, 1.306, 1.306, 1.305, 1.304, 1.304, 1.303,
]

const t90 = (df: number): number => T_90[Math.min(df, T_90.length) - 1] ?? Infinity

const dayNumber = (key: string): number => Date.parse(`${key}T00:00:00Z`) / DAY_MS

const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0)
const mean = (values: number[]): number => sum(values) / values.length

export const intakeDays = ({ calories, flagged, today, tz, weights }: IntakeInputs): IntakeDays => {
  const byDay = new Map<string, number[]>()
  for (const [time, kg] of weights) {
    if (!Number.isFinite(kg) || kg <= 0 || inFlaggedWindow(flagged, time.getTime())) continue
    byDay.getOrInsertComputed(dayKey(time, tz), () => []).push(kg)
  }
  const skipped = flaggedDays(flagged, tz)
  const latest = [...calories].reduce((max, [key]) => (key > max ? key : max), '')
  return {
    calories: new Map(
      [...calories]
        .filter(
          ([key, kcal]) =>
            key < today && key < latest && kcal > 0 && Number.isFinite(kcal) && !skipped.has(key),
        )
        .map(([key, kcal]) => [dayNumber(key), kcal]),
    ),
    today: dayNumber(today),
    // One value per day: the same reading often arrives from several sources and would understate the error.
    weights: new Map([...byDay].map(([key, values]) => [dayNumber(key), mean(values)])),
  }
}

interface Slice {
  calories: number[]
  span: number
  weights: [number, number][]
}

const sliceOf = (days: IntakeDays, first: number, last: number): Slice => {
  const calories: number[] = []
  const weights: [number, number][] = []
  for (let day = first; day <= last; day++) {
    const kcal = days.calories.get(day)
    if (kcal !== undefined) calories.push(kcal)
    const kg = days.weights.get(day)
    if (kg !== undefined) weights.push([day, kg])
  }
  return { calories, span: (weights.at(-1)?.[0] ?? 0) - (weights[0]?.[0] ?? 0), weights }
}

interface Fit {
  se: number
  value: number
}

/** Least squares slope in kg per day. */
const slopeOf = (points: [number, number][]): Fit => {
  const mx = mean(points.map(([x]) => x))
  const my = mean(points.map(([, y]) => y))
  const sxx = sum(points.map(([x]) => (x - mx) ** 2))
  const value = sum(points.map(([x, y]) => (x - mx) * (y - my))) / sxx
  const ssr = sum(points.map(([x, y]) => (y - my - value * (x - mx)) ** 2))
  return { se: Math.sqrt(ssr / (points.length - 2) / sxx), value }
}

const meanOf = (values: number[]): Fit => {
  const value = mean(values)
  const variance = sum(values.map((v) => (v - value) ** 2)) / (values.length - 1)
  return { se: Math.sqrt(variance / values.length), value }
}

const intakeOf = (expenditure: Fit, slope: Fit): Fit => ({
  se: Math.hypot(expenditure.se, IMPLIED_INTAKE_KCAL_PER_KG * slope.se),
  value: expenditure.value + IMPLIED_INTAKE_KCAL_PER_KG * slope.value,
})

interface Minimums {
  calorie_days: number
  weigh_in_span_days: number
  weigh_ins: number
}

const shortfalls = (slice: Slice, minimums: Minimums): ImpliedIntakeMissing[] => [
  ...(slice.weights.length < minimums.weigh_ins ? (['weigh_ins'] as const) : []),
  ...(slice.span < minimums.weigh_in_span_days ? (['weigh_in_span'] as const) : []),
  ...(slice.calories.length < minimums.calorie_days ? (['calorie_days'] as const) : []),
]

const intakeChanged = (days: IntakeDays, first: number, last: number): boolean => {
  const newerFirst = first + Math.floor((last - first + 1) / 2)
  const halves = [sliceOf(days, first, newerFirst - 1), sliceOf(days, newerFirst, last)]
  if (halves.some((half) => shortfalls(half, HALF_MINIMUMS).length > 0)) return false
  const [older, newer] = halves.map((half) => intakeOf(meanOf(half.calories), slopeOf(half.weights)))
  if (!older || !newer) return false
  const difference = Math.abs(newer.value - older.value)
  return difference > CHANGED_MIN_KCAL && difference > CHANGED_Z * Math.hypot(older.se, newer.se)
}

/** The estimate over the `window_days` local days ending on `end`. */
export const estimateFromDays = (
  days: IntakeDays,
  { end, window_days: windowDays }: IntakeWindow,
): IntakeEstimate => {
  const last = dayNumber(end)
  const first = last - windowDays + 1
  const slice = sliceOf(days, first, last)
  const completeDays = Math.max(0, Math.min(last, days.today - 1) - first + 1)
  const missing = shortfalls(slice, IMPLIED_INTAKE_MINIMUMS)

  const expenditure = missing.includes('calorie_days') ? null : meanOf(slice.calories)
  const slope =
    missing.includes('weigh_ins') || missing.includes('weigh_in_span') ? null : slopeOf(slice.weights)
  const base = {
    excluded_days: completeDays - slice.calories.length,
    expenditure: expenditure?.value ?? null,
    n_calorie_days: slice.calories.length,
    n_weigh_ins: slice.weights.length,
    weight_slope_kg_per_day: slope?.value ?? null,
  }
  const none = { ...base, interval: null, trusted: false, untrusted_reasons: [], value: null }
  if (!expenditure || !slope) return { ...none, missing }

  const intake = intakeOf(expenditure, slope)
  if (Math.round(intake.value) <= 0) return { ...none, missing: ['implausible'] }

  const halfWidth = t90(Math.min(slice.weights.length - 2, slice.calories.length - 1)) * intake.se
  const reasons: ImpliedIntakeUntrustedReason[] = [
    ...(slice.span < windowDays / 2 ? (['short_span'] as const) : []),
    ...(slice.calories.length < windowDays / 2 ? (['few_calorie_days'] as const) : []),
    ...(halfWidth > IMPLIED_INTAKE_MAX_HALF_WIDTH_KCAL ? (['wide_interval'] as const) : []),
    ...(intakeChanged(days, first, last) ? (['intake_changed'] as const) : []),
  ]
  return {
    ...base,
    interval: { high: intake.value + halfWidth, low: intake.value - halfWidth },
    missing: [],
    trusted: reasons.length === 0,
    untrusted_reasons: reasons,
    value: intake.value,
  }
}

export const estimateIntake = (inputs: IntakeInputs & IntakeWindow): IntakeEstimate =>
  estimateFromDays(intakeDays(inputs), inputs)
