import { describe, expect, test } from 'vitest'

import type { FlaggedWindow } from '../../db/index.ts'

import { shiftDayKey } from '../day-keys.ts'
import { estimateIntake, type IntakeInputs, type IntakeWindow, type Sample } from './estimate.ts'

const END = '2026-06-28'
const START = '2026-06-01'
const TODAY = '2026-06-29'

const keyOf = (offset: number): string => shiftDayKey(START, offset)
const at = (key: string, time = '07:00'): Date => new Date(`${key}T${time}:00Z`)
const offsets = (count: number, from = 0): number[] => Array.from({ length: count }, (_, i) => from + i)

const weighIns = (days: number[], kg: (day: number) => number): Sample[] =>
  days.map((day) => [at(keyOf(day)), kg(day)])
const burned = (days: number[], kcal: (day: number) => number = () => 2500): Map<string, number> =>
  new Map(days.map((day) => [keyOf(day), kcal(day)]))

const flag = (start: string, end: string): FlaggedWindow => ({
  activity_id: 'a',
  activity_type: 'gathering',
  end: new Date(end),
  start: new Date(start),
})

/** Unless given, with a first total of today, which shows that the days before it are final. */
const estimate = ({
  calories = burned(offsets(28)),
  synced = true,
  today = TODAY,
  ...overrides
}: Partial<IntakeInputs & IntakeWindow> & { synced?: boolean } = {}) =>
  estimateIntake({
    calories: synced ? new Map([[today, 100], ...calories]) : calories,
    end: END,
    flagged: [],
    today,
    tz: 'UTC',
    weights: weighIns(offsets(28), () => 80),
    window_days: 28,
    ...overrides,
  })

describe('the estimate', () => {
  test('a steady weight means eating what is burned', () => {
    const result = estimate()
    expect(result).toMatchObject({
      excluded_days: 0,
      expenditure: 2500,
      missing: [],
      n_calorie_days: 28,
      n_weigh_ins: 28,
      trusted: true,
      untrusted_reasons: [],
    })
    expect(result.value).toBeCloseTo(2500, 6)
  })

  test.each([
    { intake: 1960, slope: -540 / 7700 },
    { intake: 2900, slope: 400 / 7700 },
  ])('recovers an intake of $intake kcal from a known slope', ({ intake, slope }) => {
    const result = estimate({ weights: weighIns(offsets(28), (day) => 80 + slope * day) })
    expect(Math.abs((result.value ?? 0) - intake)).toBeLessThan(1)
    expect(result.weight_slope_kg_per_day).toBeCloseTo(slope, 9)
    expect(result.trusted).toBe(true)
  })

  test('carries the 80% interval of a hand-computed case', () => {
    // Slope 0, SSR 0.04, Sxx 70: slope SE² = 0.04 / 4 / 70, times 7700² = 8470.
    // Calories: sum of squares 80000 over 8 days: SE² = 80000 / 7 / 8 = 1428.57. t(0.90, 4) = 1.533.
    const noise = [0.1, -0.1, 0, 0, -0.1, 0.1]
    const result = estimate({
      calories: burned(offsets(8), (day) => (day % 2 === 0 ? 2400 : 2600)),
      end: keyOf(13),
      weights: weighIns([0, 2, 4, 6, 8, 10], (day) => 80 + (noise[day / 2] ?? 0)),
      window_days: 14,
    })
    expect(result.value).toBeCloseTo(2500, 6)
    expect(result.interval?.low).toBeCloseTo(2500 - 152.52, 1)
    expect(result.interval?.high).toBeCloseTo(2500 + 152.52, 1)
  })

  test('an intake of zero or less is no estimate', () => {
    const result = estimate({ weights: weighIns(offsets(28), (day) => 100 - 0.4 * day) })
    expect(result).toMatchObject({ interval: null, missing: ['implausible'], trusted: false, value: null })
    expect(result.expenditure).toBe(2500)
  })

  test('counts nothing outside the window', () => {
    const result = estimate({
      calories: burned(offsets(40, -6), (day) => (day < 0 || day > 27 ? 9000 : 2500)),
      today: '2026-07-20',
      weights: weighIns(offsets(40, -6), (day) => (day < 0 || day > 27 ? 200 : 80)),
    })
    expect(result.value).toBeCloseTo(2500, 6)
    expect(result.n_weigh_ins).toBe(28)
  })
})

describe('what counts', () => {
  test('several readings of a day are one weigh-in, their mean', () => {
    const once = weighIns([0, 3, 6, 9, 15, 20, 27], (day) => 80 + (day % 2) * 0.3)
    const twice = once.flatMap(([time, kg]): Sample[] => [
      [time, kg - 0.1],
      [new Date(time.getTime() + 60_000), kg + 0.1],
    ])
    const single = estimate({ weights: once })
    const duplicated = estimate({ weights: twice })
    expect(duplicated.n_weigh_ins).toBe(7)
    expect(duplicated.value).toBeCloseTo(single.value ?? 0, 6)
    expect(duplicated.interval?.low).toBeCloseTo(single.interval?.low ?? 0, 6)
  })

  test('leaves out unusable weights', () => {
    const result = estimate({
      weights: [
        ...weighIns(offsets(28), () => 80),
        [at(keyOf(5), '09:00'), 0],
        [at(keyOf(6), '09:00'), Number.NaN],
      ],
    })
    expect(result.value).toBeCloseTo(2500, 6)
  })

  test("today's weigh-in counts and its partial calories do not", () => {
    const result = estimate({
      calories: burned(offsets(28), (day) => (day === 27 ? 300 : 2500)),
      today: END,
    })
    expect(result).toMatchObject({
      excluded_days: 0,
      expenditure: 2500,
      n_calorie_days: 27,
      n_weigh_ins: 28,
    })
  })

  test('the latest day with a total is left out until a later day has one', () => {
    const partial = burned(offsets(28), (day) => (day === 27 ? 300 : 2500))
    expect(estimate({ calories: partial, synced: false })).toMatchObject({
      excluded_days: 1,
      expenditure: 2500,
      n_calorie_days: 27,
    })
    const later = estimate({ calories: burned(offsets(29)), synced: false, today: '2026-07-20' })
    expect(later).toMatchObject({ excluded_days: 0, n_calorie_days: 28 })
  })

  test('days without a calorie total are left out, not counted as zero', () => {
    const result = estimate({ calories: burned(offsets(25), (day) => (day === 3 ? 0 : 2500)) })
    expect(result).toMatchObject({ excluded_days: 4, expenditure: 2500, n_calorie_days: 24 })
  })

  test('a flagged window drops its weigh-ins, half open, and every calorie day it overlaps', () => {
    const inFlagged = (day: number) => day >= 10 && day <= 12
    const result = estimate({
      calories: burned(offsets(28), (day) => (inFlagged(day) ? 6000 : 2500)),
      flagged: [flag(`${keyOf(10)}T07:00:00Z`, `${keyOf(12)}T07:00:00Z`)],
      weights: weighIns(offsets(28), (day) => (day === 10 || day === 11 ? 90 : 80)),
    })
    expect(result).toMatchObject({ excluded_days: 3, n_calorie_days: 25, n_weigh_ins: 26 })
    expect(result.value).toBeCloseTo(2500, 6)
  })

  test('counts local calendar days across a daylight saving change', () => {
    const start = '2026-03-15'
    const keys = offsets(28).map((day) => shiftDayKey(start, day))
    const local = (key: string, time: string): Date =>
      new Date(
        Temporal.PlainDate.from(key).toZonedDateTime({ plainTime: time, timeZone: 'Europe/Stockholm' })
          .epochMilliseconds,
      )
    const result = estimate({
      calories: new Map(keys.map((key) => [key, 2500])),
      end: '2026-04-11',
      today: '2026-04-12',
      tz: 'Europe/Stockholm',
      weights: keys.map((key, day) => [local(key, day % 2 === 0 ? '00:15' : '23:45'), 80 - 0.05 * day]),
    })
    expect(result.n_weigh_ins).toBe(28)
    expect(result.weight_slope_kg_per_day).toBeCloseTo(-0.05, 9)
    expect(result.value).toBeCloseTo(2500 - 385, 6)
  })
})

describe('what an estimate needs', () => {
  const none = { interval: null, trusted: false, untrusted_reasons: [], value: null }

  test('weigh-ins on six days', () => {
    const five = estimate({ weights: weighIns([0, 5, 10, 15, 20], () => 80) })
    expect(five).toMatchObject({ ...none, missing: ['weigh_ins'], weight_slope_kg_per_day: null })
    expect(estimate({ weights: weighIns([0, 4, 8, 12, 16, 20], () => 80) }).missing).toEqual([])
  })

  test('spanning seven days', () => {
    const short = estimate({ weights: weighIns(offsets(7), () => 80) })
    expect(short).toMatchObject({ ...none, missing: ['weigh_in_span'] })
    expect(estimate({ weights: weighIns(offsets(8), () => 80) }).missing).toEqual([])
  })

  test('and calories on seven complete days', () => {
    const six = estimate({ calories: burned(offsets(6)) })
    expect(six).toMatchObject({ ...none, expenditure: null, missing: ['calorie_days'] })
    expect(estimate({ calories: burned(offsets(7)) }).missing).toEqual([])
  })

  test('with nothing at all it names every need', () => {
    expect(estimate({ calories: new Map(), weights: [] })).toMatchObject({
      ...none,
      excluded_days: 28,
      missing: ['weigh_ins', 'weigh_in_span', 'calorie_days'],
      n_calorie_days: 0,
      n_weigh_ins: 0,
    })
  })
})

describe('when an estimate is not trusted', () => {
  test('weigh-ins spanning less than half the window', () => {
    expect(estimate({ weights: weighIns(offsets(14), () => 80) }).untrusted_reasons).toEqual(['short_span'])
    expect(estimate({ weights: weighIns(offsets(15), () => 80) }).untrusted_reasons).toEqual([])
  })

  test('calories on fewer than half the days', () => {
    expect(estimate({ calories: burned(offsets(13)) })).toMatchObject({
      trusted: false,
      untrusted_reasons: ['few_calorie_days'],
    })
    expect(estimate({ calories: burned(offsets(14)) }).trusted).toBe(true)
  })

  test('a half-width over 500 kcal', () => {
    const result = estimate({
      weights: weighIns([0, 5, 10, 15, 20, 27], (day) => 80 + (day % 2 === 0 ? 2 : -2)),
    })
    expect(result.untrusted_reasons).toContain('wide_interval')
    expect(result.value).not.toBeNull()
  })

  const turning = (perDay: number) => (day: number) => 80 - perDay * Math.max(0, day - 14)

  test('an intake that changed inside the window', () => {
    expect(estimate({ weights: weighIns(offsets(28), turning(0.2)) }).untrusted_reasons).toContain(
      'intake_changed',
    )
  })

  test('but not a change of 500 kcal or less', () => {
    expect(estimate({ weights: weighIns(offsets(28), turning(0.05)) }).untrusted_reasons).toEqual([])
  })

  test('nor a difference within the noise of the halves', () => {
    const noisy = (day: number) => turning(0.1)(day) + (day % 2 === 0 ? 1.5 : -1.5)
    expect(estimate({ weights: weighIns(offsets(28), noisy) }).untrusted_reasons).not.toContain(
      'intake_changed',
    )
  })

  test('nor when a half has too few weigh-ins to tell', () => {
    const weights = weighIns([0, 5, 10, ...offsets(14, 14)], turning(0.2))
    expect(estimate({ weights }).untrusted_reasons).not.toContain('intake_changed')
  })
})
