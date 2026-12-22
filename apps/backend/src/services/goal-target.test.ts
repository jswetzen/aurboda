import type { TrendGoalTarget, TrendHistoryPoint } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { shiftDayKey } from './day-keys.ts'
import {
  goalTargetProgress,
  lookbackDaysTo,
  targetLookbackDays,
  targetPlanLine,
  weightNotes,
} from './goal-target.ts'

const today = '2027-01-15'

/** One value per day ending today, `daysAgo` from `days` to 0. */
const series = (days: number, valueAt: (daysAgo: number) => number): TrendHistoryPoint[] =>
  Array.from({ length: days + 1 }, (_, i) => ({
    date: shiftDayKey(today, i - days),
    value: valueAt(days - i),
  }))

const progress = (
  target: TrendGoalTarget,
  history: TrendHistoryPoint[],
  over: { height?: number; isWeight?: boolean } = {},
) => goalTargetProgress({ history, isWeight: true, target, today, ...over })

const losing: TrendGoalTarget = { start_date: '2026-11-01', start_value: 85, value: 78 }

describe('goalTargetProgress', () => {
  test('losing at a steady pace: every window gives the same arrival day', () => {
    const result = progress(
      losing,
      series(60, (ago) => 80 + ago * 0.05),
    )

    expect(result.status).toBe('projected')
    expect(result.progress).toBeCloseTo(5 / 7)
    expect(result.remaining).toBeCloseTo(2)
    expect(result.pace_per_week).toBeCloseTo(-0.35)
    expect(result.pace_pct_per_week).toBeCloseTo((-0.35 / 80) * 100)
    const arrival = shiftDayKey(today, 40)
    expect(result.projection).toEqual({ earliest: arrival, expected: arrival, latest: arrival })
    expect(result.notes).toEqual([])
    expect(result.plan).toBeUndefined()
  })

  test('gaining toward a higher target', () => {
    const result = progress(
      { ...losing, start_value: 60, value: 65 },
      series(60, (ago) => 63 - ago * 0.05),
    )

    expect(result.status).toBe('projected')
    expect(result.progress).toBeCloseTo(3 / 5)
    expect(result.pace_per_week).toBeCloseTo(0.35)
    expect(result.projection?.expected).toBe(shiftDayKey(today, 40))
  })

  test.each([
    ['exactly at the target', 78],
    ['past the target', 77.5],
  ])('reached %s', (_name, current) => {
    const result = progress(
      losing,
      series(60, (ago) => current + ago * 0.02),
    )

    expect(result).toMatchObject({ progress: 1, remaining: 0, status: 'reached' })
    expect(result.projection).toBeUndefined()
  })

  test('a start equal to the target has gone none of the way until it is reached', () => {
    const result = progress(
      { ...losing, start_value: 78 },
      series(30, () => 77.2),
    )
    expect(result.status).toBe('not_approaching')
    expect(result.progress).toBe(0)
  })

  test('reached wins over a short history', () => {
    expect(
      progress(
        losing,
        series(3, () => 77),
      ).status,
    ).toBe('reached')
  })

  test('no data: nothing is computed from the missing value', () => {
    expect(progress(losing, [])).toEqual({ ...losing, notes: [], status: 'no_data' })
  })

  test('less than 14 days of trend has no pace and no projection', () => {
    const thirteen = progress(
      losing,
      series(13, (ago) => 80 + ago * 0.05),
    )
    expect(thirteen.status).toBe('not_enough_data')
    expect(thirteen.pace_per_week).toBeUndefined()
    expect(thirteen.progress).toBeCloseTo(5 / 7)
    expect(
      progress(
        losing,
        series(14, (ago) => 80 + ago * 0.05),
      ).status,
    ).toBe('projected')
  })

  test.each([
    ['flat', () => 80],
    ['away', (ago: number) => 80 - ago * 0.05],
    ['too slow', (ago: number) => 80 + ago * 0.0005],
  ])('%s is not approaching', (_name, valueAt) => {
    const result = progress(losing, series(60, valueAt))
    expect(result.status).toBe('not_approaching')
    expect(result.projection).toBeUndefined()
  })

  test('one window moving away makes the range open-ended', () => {
    const result = progress(
      losing,
      series(60, (ago) => (ago >= 14 ? 80 + (ago - 14) * 0.2 : 80 + (14 - ago) * 0.03)),
    )
    expect(result.status).toBe('projected')
    expect(result.projection?.latest).toBeUndefined()
    expect(result.projection!.earliest <= result.projection!.expected).toBe(true)
  })

  test('a faster last fortnight spreads the range', () => {
    const { projection } = progress(
      losing,
      series(60, (ago) => (ago > 14 ? 80 + 1.4 + (ago - 14) * 0.02 : 80 + ago * 0.1)),
    )
    expect(projection!.earliest < projection!.expected).toBe(true)
    expect(projection!.expected < projection!.latest!).toBe(true)
  })

  test('under 28 days of history the last week counts too', () => {
    const { projection } = progress(
      losing,
      series(20, (ago) => (ago > 7 ? 81 : 80 + ago / 7)),
    )
    expect(projection?.earliest).toBe(shiftDayKey(today, 14))
  })

  test('the start value is the first trend point on or after the start date when none is stored', () => {
    const history = series(60, (ago) => 80 + ago * 0.05)
    const result = progress({ start_date: shiftDayKey(today, -20), value: 78 }, history)
    expect(result.start_value).toBeCloseTo(81)
    expect(result.progress).toBeCloseTo(1 / 3)
  })

  test('a metric other than weight gets no notes', () => {
    const result = progress(
      losing,
      series(60, (ago) => 80 + ago * 0.5),
      { height: 2.2, isWeight: false },
    )
    expect(result.notes).toEqual([])
  })

  test('a fast pace is noted only toward the target', () => {
    const fast = (sign: number) =>
      progress(
        losing,
        series(60, (ago) => 80 + sign * ago * 0.15),
      ).notes
    expect(fast(1)).toEqual([{ code: 'pace', level: 'warning' }])
    expect(fast(-1)).toEqual([])
  })
})

describe('plan', () => {
  const history = series(60, (ago) => 81 + ago * 0.05)

  test('a date gives the line, today on it and what is still needed', () => {
    const { plan } = progress(
      { date: shiftDayKey(today, 70), start_date: shiftDayKey(today, -70), start_value: 85, value: 78 },
      history,
    )
    expect(plan).toMatchObject({ date: shiftDayKey(today, 70) })
    expect(plan!.rate_per_week).toBeCloseTo(-0.35)
    expect(plan!.rate_pct_per_week).toBeCloseTo((0.35 / 85) * 100)
    expect(plan!.value_today).toBeCloseTo(81.5)
    expect(plan!.ahead_by).toBeCloseTo(0.5)
    expect(plan!.required_per_week).toBeCloseTo(-0.3)
    expect(plan!.required_pct_per_week).toBeCloseTo((0.3 / 81) * 100)
  })

  test('behind the plan is negative, also when gaining', () => {
    const { plan } = progress(
      { date: shiftDayKey(today, 10), start_date: shiftDayKey(today, -10), start_value: 80, value: 86 },
      history,
    )
    expect(plan!.value_today).toBeCloseTo(83)
    expect(plan!.ahead_by).toBeCloseTo(-2)
    expect(plan!.required_per_week).toBeCloseTo(3.5)
  })

  test('a rate gives the arrival day from the start value', () => {
    // 1 % of 80 kg is 0.8 kg a week, so 4 kg takes 35 days.
    expect(
      targetPlanLine({ rate_pct_per_week: 1, start_date: '2027-01-01', start_value: 80, value: 76 }),
    ).toEqual({ date: '2027-02-05', start_date: '2027-01-01', start_value: 80, value: 76 })
  })

  test('a planned day today or past needs nothing more and stays at the target', () => {
    const { plan } = progress({ ...losing, date: today }, history)
    expect(plan!.value_today).toBeCloseTo(78)
    expect(plan!.required_per_week).toBeUndefined()
    expect(plan!.required_pct_per_week).toBeUndefined()
  })

  test('no line without a start, a pace or a distance, nor one longer than a century', () => {
    expect(targetPlanLine(losing)).toBeUndefined()
    expect(targetPlanLine({ date: '2027-02-01', start_date: '2027-01-01', value: 78 })).toBeUndefined()
    expect(targetPlanLine({ ...losing, date: '2027-02-01', start_value: 78 })).toBeUndefined()
    expect(targetPlanLine({ ...losing, rate_pct_per_week: 1e-9 })).toBeUndefined()
  })
})

describe('weightNotes', () => {
  const near = { start: 85, value: 78 }

  test.each([
    [0.5, []],
    [0.51, ['info']],
    [1, ['info']],
    [1.01, ['warning']],
    [1.5, ['warning']],
    [1.51, ['strong']],
    [-1.51, ['strong']],
  ])('%d %% a week', (pct, levels) => {
    expect(weightNotes({ ...near, planPct: pct })).toEqual(
      levels.map((level) => ({ code: 'plan_rate', level })),
    )
    expect(weightNotes({ ...near, pacePct: pct })).toEqual(levels.map((level) => ({ code: 'pace', level })))
  })

  test.each([
    [100, 70, false],
    [100, 69.9, true],
    [200, 150, false],
    [200, 149.9, true],
    [60, 79, true],
  ])('from %d to %d is far: %s', (start, value, far) => {
    expect(weightNotes({ start, value }).some((n) => n.code === 'far_target')).toBe(far)
  })

  test('a target under BMI 18.5 is noted when losing with a known height', () => {
    const codes = (over: object) => weightNotes({ start: 60, value: 53, ...over }).map((n) => n.code)
    expect(codes({ height: 1.7 })).toEqual(['low_bmi'])
    expect(codes({ height: 1.69 })).toEqual([])
    expect(codes({})).toEqual([])
    expect(codes({ height: 1.7, start: 50 })).toEqual([])
  })
})

describe('lookback', () => {
  test('reaches the start date only while the start value is missing, within ten years', () => {
    expect(targetLookbackDays(losing, today)).toBe(90)
    expect(targetLookbackDays({ start_date: '2026-06-01', value: 78 }, today)).toBe(228)
    expect(lookbackDaysTo('2027-01-10', today)).toBe(90)
    expect(lookbackDaysTo('0002-01-01', today)).toBe(3650)
  })
})
