import { describe, expect, test } from 'vitest'

import type { Sample } from './estimate.ts'

import { shiftDayKey } from '../day-keys.ts'
import { estimateIntake } from './estimate.ts'
import { impliedIntakePoints } from './series.ts'

const START = '2026-05-01'
const now = new Date('2026-06-10T18:00:00Z')
const keys = Array.from({ length: 41 }, (_, i) => shiftDayKey(START, i))
const weights = keys.map((key, i): Sample => [new Date(`${key}T06:00:00Z`), 80 - 0.03 * i + 0.2 * (i % 3)])
const calories = new Map(keys.map((key, i) => [key, 2400 + 50 * (i % 5)]))
const inputs = { calories, flagged: [], tz: 'UTC', weights }

describe('impliedIntakePoints', () => {
  test('stores one whole-kcal point at local noon per day with an estimate, through today', () => {
    const points = impliedIntakePoints(inputs, now)
    // The eighth day is the first whose weigh-ins span seven days and with seven complete calorie days.
    expect(points[0]?.time.toISOString()).toBe('2026-05-08T12:00:00.000Z')
    expect(points.at(-1)?.time.toISOString()).toBe('2026-06-10T12:00:00.000Z')
    expect(points).toHaveLength(41 - 7)
    expect(points.every((p) => Number.isInteger(p.value))).toBe(true)
    expect(points[0]).toMatchObject({ metric: 'implied_intake', source: 'aurboda', unit: 'kcal' })
  })

  test('each value is the 28-day estimate of its day', () => {
    const points = new Map(
      impliedIntakePoints(inputs, now).map((p) => [p.time.toISOString().slice(0, 10), p.value]),
    )
    for (const key of ['2026-05-09', '2026-05-31', '2026-06-10']) {
      const { value } = estimateIntake({ ...inputs, end: key, today: '2026-06-10', window_days: 28 })
      expect(points.get(key)).toBe(Math.round(value ?? 0))
    }
  })

  test('an untrusted estimate is stored too, and a day short of data is not', () => {
    const gap = weights.filter(([time]) => time < new Date('2026-05-10T00:00:00Z'))
    const days = impliedIntakePoints({ ...inputs, weights: gap }, now).map((p) =>
      p.time.toISOString().slice(0, 10),
    )
    expect(days[0]).toBe('2026-05-08')
    // From 30 May the window has lost the weigh-ins that made up a span of seven days.
    expect(days.at(-1)).toBe('2026-05-29')
  })

  test('is empty without weigh-ins', () => {
    expect(impliedIntakePoints({ ...inputs, weights: [] }, now)).toEqual([])
  })
})
