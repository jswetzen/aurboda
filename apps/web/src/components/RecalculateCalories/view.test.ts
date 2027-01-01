import { describe, expect, test } from 'vitest'

import {
  defaultRecalculateDays,
  offersCalorieRecalculation,
  recalculateOutcome,
  recalculateRange,
} from './view'

const now = new Date('2026-06-15T12:00:00Z')

describe('recalculateRange', () => {
  test('covers both days whole', () => {
    expect(recalculateRange({ from: '2026-06-10', to: '2026-06-12' }, now)).toEqual({
      end: '2026-06-13T00:00:00.000Z',
      start: '2026-06-10T00:00:00.000Z',
    })
  })

  test('takes the default days, which end today', () => {
    expect(defaultRecalculateDays(now)).toEqual({ from: '2026-06-09', to: '2026-06-15' })
    expect(recalculateRange(defaultRecalculateDays(now), now)).not.toHaveProperty('error')
  })

  test.each([
    [{ from: '', to: '2026-06-12' }, 'Pick both dates.'],
    [{ from: '2026-06-13', to: '2026-06-12' }, 'The first day is after the last.'],
    [{ from: '2026-06-13', to: '2026-06-16' }, 'The last day is in the future.'],
    [{ from: '2026-05-15', to: '2026-06-15' }, 'Pick at most 31 days at a time.'],
  ])('refuses %o', (days, error) => {
    expect(recalculateRange(days, now)).toEqual({ error })
  })

  test('takes 31 days', () => {
    expect(recalculateRange({ from: '2026-05-16', to: '2026-06-15' }, now)).not.toHaveProperty('error')
  })
})

describe('recalculateOutcome', () => {
  test('says when calories were recalculated', () => {
    expect(recalculateOutcome({ points_stored: 1440, success: true })).toEqual({
      ok: true,
      text: 'Calories recalculated.',
    })
  })

  test('says why nothing was', () => {
    expect(recalculateOutcome({ points_stored: 0, skipped_reason: 'sex not set', success: true })).toEqual({
      ok: false,
      text: 'Nothing was recalculated: your sex is not set in Settings.',
    })
  })

  test('says when some days were left out', () => {
    const outcome = recalculateOutcome({
      points_stored: 1440,
      skipped_reason: 'no weight data',
      success: true,
    })
    expect(outcome.ok).toBe(true)
    expect(outcome.text).toContain('except for some days')
  })
})

test('offersCalorieRecalculation', () => {
  expect(['weight', 'calories_total', 'calories_active'].every(offersCalorieRecalculation)).toBe(true)
  expect(offersCalorieRecalculation('steps')).toBe(false)
})
