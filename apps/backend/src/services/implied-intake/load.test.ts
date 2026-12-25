import { describe, expect, test, vi } from 'vitest'

import type { Sample } from './estimate.ts'

import { shiftDayKey } from '../day-keys.ts'
import { getImpliedIntake, type ImpliedIntakeDeps } from './load.ts'

const now = new Date('2026-06-28T18:00:00Z')
const days = Array.from({ length: 28 }, (_, i) => shiftDayKey('2026-06-01', i))
const party = {
  activity_id: 'p',
  activity_type: 'gathering',
  end: new Date('2026-06-12T12:00:00Z'),
  start: new Date('2026-06-10T12:00:00Z'),
}

const fakeDeps = (overrides: Partial<ImpliedIntakeDeps> = {}): ImpliedIntakeDeps => ({
  getDailyCalories: vi.fn(async () => new Map(days.map((key) => [key, 2500]))),
  getFlaggedWindows: vi.fn(async () => []),
  getTimeSeries: vi.fn(async () =>
    days.map((key, i): Sample => [new Date(`${key}T06:00:00Z`), 80 - 0.05 * i]),
  ),
  getUserSettings: async () => null,
  getUserTimezone: async () => 'UTC',
  ...overrides,
})

describe('getImpliedIntake', () => {
  test('answers the window ending today, rounded', async () => {
    const deps = fakeDeps()
    expect(await getImpliedIntake('alice', { window_days: 28 }, deps, now)).toEqual({
      data: {
        date: '2026-06-28',
        energy_source: 'aurboda',
        excluded_days: 0,
        expenditure: 2500,
        interval: { high: 2115, low: 2115 },
        missing: [],
        n_calorie_days: 27,
        n_weigh_ins: 28,
        trusted: true,
        untrusted_reasons: [],
        value: 2115,
        weight_slope_kg_per_week: -0.35,
        window_days: 28,
        window_start: '2026-06-01',
      },
      success: true,
    })
    expect(deps.getTimeSeries).toHaveBeenCalledWith('alice', 'weight', new Date('2026-06-01T00:00:00Z'), now)
  })

  test('answers an earlier day over its own window, reading later calories to see that its last day is final', async () => {
    const deps = fakeDeps()
    const result = await getImpliedIntake('alice', { date: '2026-06-20', window_days: 14 }, deps, now)
    expect(result).toMatchObject({ data: { n_calorie_days: 14, window_start: '2026-06-07' }, success: true })
    expect(deps.getDailyCalories).toHaveBeenCalledWith(
      'alice',
      new Date('2026-06-07T00:00:00Z'),
      new Date('2026-06-27T23:59:59.999Z'),
      'UTC',
    )
  })

  test("refuses a date after the user's today", async () => {
    const deps = fakeDeps({ getUserTimezone: async () => 'Pacific/Auckland' })
    expect(await getImpliedIntake('alice', { date: '2026-06-29', window_days: 28 }, deps, now)).toMatchObject(
      { success: true },
    )
    expect(await getImpliedIntake('alice', { date: '2026-06-30', window_days: 28 }, deps, now)).toEqual({
      error: 'date 2026-06-30 is in the future (today is 2026-06-29)',
      success: false,
    })
  })

  test('leaves flagged windows out and accounts for them, unless told to keep them', async () => {
    const deps = fakeDeps({ getFlaggedWindows: vi.fn(async () => [party]) })
    expect(await getImpliedIntake('alice', { window_days: 28 }, deps, now)).toMatchObject({
      data: {
        excluded_days: 3,
        flagged_exclusion: { excluded_days: 3, excluded_points: 2, windows: [{ activity_id: 'p' }] },
        n_weigh_ins: 26,
      },
    })

    const kept = await getImpliedIntake('alice', { include_flagged: true, window_days: 28 }, deps, now)
    expect(kept).toMatchObject({ data: { excluded_days: 0, n_weigh_ins: 28 } })
    expect(kept.success && kept.data.flagged_exclusion).toBeUndefined()
  })
})
