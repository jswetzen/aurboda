import {
  type GoalHistoryPlan,
  type TrendGoalTarget,
  type TrendGoalTargetNote,
  type TrendGoalTargetPlan,
  type TrendGoalTargetProgress,
  type TrendGoalTargetProjection,
  type TrendHistoryPoint,
  targetBounds,
} from '@aurboda/api-spec'

import { shiftDayKey } from './day-keys.ts'

const DEFAULT_LOOKBACK_DAYS = 90
const MAX_LOOKBACK_DAYS = 3650
const MIN_HISTORY_DAYS = 14
const MAX_PROJECTION_DAYS = 3650
const MAX_PLAN_DAYS = 36_500
const MAIN_WINDOW_DAYS = 28
const RANGE_WINDOWS_DAYS = [14, 28, 42]
const SHORT_WINDOW_DAYS = 7

/** The WHO cut-off for underweight in adults, kg/m². */
const UNDERWEIGHT_BMI = 18.5
const FAR_TARGET_SHARE = 0.3
const FAR_TARGET_KG = 50

export const daysBetween = (from: string, to: string): number =>
  Temporal.PlainDate.from(from).until(Temporal.PlainDate.from(to)).days

/** Whole days up, forgiving float noise just above a whole number. */
const ceilDays = (days: number): number => Math.ceil(days - 1e-6)

/** At least the default, further back to reach `startDate`, and never past ten years. */
export const lookbackDaysTo = (startDate: string | undefined, today: string): number =>
  startDate === undefined
    ? DEFAULT_LOOKBACK_DAYS
    : Math.min(Math.max(DEFAULT_LOOKBACK_DAYS, daysBetween(startDate, today)), MAX_LOOKBACK_DAYS)

/** The trend has to reach the start date only while the start value is still to be read from it. */
export const targetLookbackDays = (target: TrendGoalTarget, today: string): number =>
  lookbackDaysTo(target.start_value === undefined ? target.start_date : undefined, today)

export const firstValueFrom = (
  history: TrendHistoryPoint[],
  startDate: string | undefined,
): number | undefined => history.find(({ date }) => startDate === undefined || date >= startDate)?.value

/** The plan's straight line, for a target with a known start and a date or a weekly rate. */
export const targetPlanLine = ({
  date,
  rate_pct_per_week: rate,
  start_date,
  start_value,
  value,
}: TrendGoalTarget): GoalHistoryPlan | undefined => {
  if (start_date === undefined || start_value === undefined || start_value === value) return undefined
  if (date !== undefined) return date > start_date ? { date, start_date, start_value, value } : undefined
  if (rate === undefined) return undefined
  const days = ceilDays((Math.abs(start_value - value) / ((rate / 100) * start_value)) * 7)
  return days > MAX_PLAN_DAYS
    ? undefined
    : { date: shiftDayKey(start_date, days), start_date, start_value, value }
}

const pctOf = (change: number, current: number): number | undefined =>
  current > 0 ? (change / current) * 100 : undefined

const planProgress = (
  line: GoalHistoryPlan,
  current: number,
  reached: boolean,
  today: string,
): TrendGoalTargetPlan => {
  const { date, start_date, start_value, value } = line
  const days = daysBetween(start_date, date)
  const share = Math.min(Math.max(daysBetween(start_date, today) / days, 0), 1)
  const value_today = start_value + (value - start_value) * share
  const rate_per_week = ((value - start_value) / days) * 7
  const daysLeft = daysBetween(today, date)
  const required = reached || daysLeft <= 0 ? undefined : ((value - current) / daysLeft) * 7
  const requiredPct = required === undefined ? undefined : pctOf(Math.abs(required), current)
  return {
    ahead_by: Math.sign(value - start_value) * (current - value_today),
    date,
    rate_pct_per_week: (Math.abs(rate_per_week) / start_value) * 100,
    rate_per_week,
    ...(requiredPct !== undefined ? { required_pct_per_week: requiredPct } : {}),
    ...(required !== undefined ? { required_per_week: required } : {}),
    value_today,
  }
}

/** The least-squares slope per day over the points of the last `days` days; undefined below two points. */
export const slopePerDay = (
  history: TrendHistoryPoint[],
  days: number,
  today: string,
): number | undefined => {
  const from = shiftDayKey(today, -days)
  const points = history
    .filter(({ date }) => date >= from && date <= today)
    .map(({ date, value }) => ({ x: daysBetween(from, date), y: value }))
  if (points.length < 2) return undefined
  const meanX = points.reduce((sum, p) => sum + p.x, 0) / points.length
  const meanY = points.reduce((sum, p) => sum + p.y, 0) / points.length
  const covariance = points.reduce((sum, p) => sum + (p.x - meanX) * (p.y - meanY), 0)
  return covariance / points.reduce((sum, p) => sum + (p.x - meanX) ** 2, 0)
}

const arrivalDays = (toTarget: number, slope: number | undefined): number | undefined => {
  if (slope === undefined || slope === 0) return undefined
  const days = toTarget / slope
  return days > 0 && days <= MAX_PROJECTION_DAYS ? Math.max(1, ceilDays(days)) : undefined
}

/**
 * The range is the spread between windows and not a standard error of the slope: neighbouring EMA points are
 * strongly correlated, which makes a least-squares standard error far too small.
 */
const projectionFrom = (
  history: TrendHistoryPoint[],
  toTarget: number,
  historyDays: number,
  today: string,
): TrendGoalTargetProjection | undefined => {
  const arrival = (window: number) => arrivalDays(toTarget, slopePerDay(history, window, today))
  const expected = arrival(MAIN_WINDOW_DAYS)
  if (expected === undefined) return undefined
  const windows =
    historyDays < MAIN_WINDOW_DAYS ? [SHORT_WINDOW_DAYS, ...RANGE_WINDOWS_DAYS] : RANGE_WINDOWS_DAYS
  const arrivals = windows.map(arrival)
  const reaching = arrivals.filter((days) => days !== undefined)
  return {
    earliest: shiftDayKey(today, Math.min(...reaching)),
    expected: shiftDayKey(today, expected),
    ...(reaching.length === arrivals.length ? { latest: shiftDayKey(today, Math.max(...reaching)) } : {}),
  }
}

const rateLevel = (pctPerWeek: number): TrendGoalTargetNote['level'] | undefined => {
  const pct = Math.abs(pctPerWeek)
  if (pct > 1.5) return 'strong'
  if (pct > 1) return 'warning'
  return pct > 0.5 ? 'info' : undefined
}

/** The health notes of a weight goal; `pacePct` only when the trend moves toward the target. */
export const weightNotes = ({
  height,
  pacePct,
  planPct,
  start,
  value,
}: {
  height?: number
  pacePct?: number
  planPct?: number
  start: number
  value: number
}): TrendGoalTargetNote[] => {
  const rateNote = (code: 'pace' | 'plan_rate', pct: number | undefined): TrendGoalTargetNote[] => {
    const level = pct === undefined ? undefined : rateLevel(pct)
    return level ? [{ code, level }] : []
  }
  const distance = Math.abs(start - value)
  const far = distance > FAR_TARGET_SHARE * start || distance > FAR_TARGET_KG
  const low = start > value && height !== undefined && height > 0 && value / height ** 2 < UNDERWEIGHT_BMI
  return [
    ...rateNote('plan_rate', planPct),
    ...rateNote('pace', pacePct),
    ...(far ? [{ code: 'far_target', level: 'warning' } as const] : []),
    ...(low ? [{ code: 'low_bmi', level: 'warning' } as const] : []),
  ]
}

const isReached = (value: number, start: number, current: number): boolean => {
  const { max, min } = targetBounds(value, start)
  return max === undefined ? current >= min! : current <= max
}

const shareDone = (value: number, start: number, current: number, reached: boolean): number => {
  if (reached) return 1
  return start === value ? 0 : Math.min(Math.max((start - current) / (start - value), 0), 1)
}

export interface GoalTargetInput {
  /** The latest height in metres. */
  height?: number
  /** The trend's daily values, oldest first, up to today. */
  history: TrendHistoryPoint[]
  isWeight: boolean
  target: TrendGoalTarget
  today: string
}

/** The pace over the main window, once there is enough history for one. */
const paceOf = (
  history: TrendHistoryPoint[],
  current: number,
  today: string,
): Pick<TrendGoalTargetProgress, 'pace_pct_per_week' | 'pace_per_week'> => {
  const slope = slopePerDay(history, MAIN_WINDOW_DAYS, today)
  if (slope === undefined) return {}
  const pct = pctOf(slope * 7, current)
  return { ...(pct !== undefined ? { pace_pct_per_week: pct } : {}), pace_per_week: slope * 7 }
}

const notesFor = (
  { height, isWeight, target: { value } }: GoalTargetInput,
  start: number,
  pacePct: number | undefined,
  plan: TrendGoalTargetPlan | undefined,
): TrendGoalTargetNote[] => {
  if (!isWeight) return []
  const towardTarget = pacePct !== undefined && pacePct * (start > value ? -1 : 1) > 0
  return weightNotes({
    height,
    pacePct: towardTarget ? pacePct : undefined,
    planPct: plan?.required_pct_per_week ?? plan?.rate_pct_per_week,
    start,
    value,
  })
}

const progressWithData = (
  input: GoalTargetInput,
  startValue: number | undefined,
  current: number,
): Pick<TrendGoalTargetProgress, 'notes' | 'status'> & Partial<TrendGoalTargetProgress> => {
  const { history, target, today } = input
  const start = startValue ?? current
  const reached = isReached(target.value, start, current)
  const historyDays = daysBetween(history[0]!.date, today)
  const enough = historyDays >= MIN_HISTORY_DAYS
  const line = targetPlanLine({ ...target, start_value: startValue })
  const plan = line && planProgress(line, current, reached, today)
  const pace = enough ? paceOf(history, current, today) : {}
  const shared = {
    ...pace,
    notes: notesFor(input, start, pace.pace_pct_per_week, plan),
    ...(plan ? { plan } : {}),
    ...(startValue !== undefined ? { progress: shareDone(target.value, startValue, current, reached) } : {}),
    remaining: reached ? 0 : Math.abs(target.value - current),
  }
  if (reached) return { ...shared, status: 'reached' }
  if (!enough) return { ...shared, status: 'not_enough_data' }
  const projection = projectionFrom(history, target.value - current, historyDays, today)
  return projection
    ? { ...shared, projection, status: 'projected' }
    : { ...shared, status: 'not_approaching' }
}

export const goalTargetProgress = (input: GoalTargetInput): TrendGoalTargetProgress => {
  const { history, target } = input
  const start_value = target.start_value ?? firstValueFrom(history, target.start_date)
  const base = { ...target, ...(start_value !== undefined ? { start_value } : {}) }
  const last = history.at(-1)
  if (last) return { ...base, ...progressWithData(input, start_value, last.value) }
  const notes = start_value === undefined ? [] : notesFor(input, start_value, undefined, undefined)
  return { ...base, notes, status: 'no_data' }
}
