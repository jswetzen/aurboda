import type { Goal, TrendGoalTarget } from '@aurboda/api-spec'

import { describe, expect, test, vi } from 'vitest'

import { targetDateError, withTargetStarts } from './goal-target-start.ts'

const today = '2027-01-15'
const id = '00000000-0000-4000-8000-000000000001'

const goal = (target: TrendGoalTarget, over: { id?: string; pattern?: string } = {}): Goal => ({
  aggregation: 'mean',
  display_period: 'daily',
  goal_type: 'trend',
  half_life_days: 7,
  id,
  pattern: 'weight',
  source_type: 'metric',
  target,
  ...over,
})

const fill = async (next: Goal, stored: Goal[] = [], trend: number | undefined = 84.1234) => {
  const trendAt = vi.fn(async () => trend)
  const [filled] = await withTargetStarts([next], stored, { today, trendAt })
  return { target: filled!.goal_type === 'trend' ? filled!.target : undefined, trendAt }
}

const stored = [goal({ start_date: '2026-12-01', start_value: 86, value: 78 })]

describe('withTargetStarts', () => {
  test('a new goal starts today at the trend, rounded to two decimals', async () => {
    const { target, trendAt } = await fill(goal({ value: 78 }))
    expect(target).toEqual({ start_date: today, start_value: 84.12, value: 78 })
    expect(trendAt).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id }), today)
  })

  test('a resave without a start keeps the stored one', async () => {
    const { target, trendAt } = await fill(goal({ value: 76 }), stored)
    expect(target).toEqual({ start_date: '2026-12-01', start_value: 86, value: 76 })
    expect(trendAt).not.toHaveBeenCalled()
  })

  test('a start date without a start value reads the trend again, also on the same day', async () => {
    const { target } = await fill(goal({ start_date: '2026-12-01', value: 78 }), stored)
    expect(target?.start_value).toBe(84.12)
  })

  test('another start date reads the trend there', async () => {
    const { target, trendAt } = await fill(goal({ start_date: '2026-11-01', value: 78 }), stored)
    expect(target).toEqual({ start_date: '2026-11-01', start_value: 84.12, value: 78 })
    expect(trendAt).toHaveBeenCalledWith(expect.anything(), '2026-11-01')
  })

  test.each([[{ pattern: 'body_fat' }], [{ id: '00000000-0000-4000-8000-000000000002' }]])(
    'another metric or goal does not take the stored start: %o',
    async (over) => {
      const { target } = await fill(goal({ value: 20 }, over), stored)
      expect(target).toEqual({ start_date: today, start_value: 84.12, value: 20 })
    },
  )

  test('a given start value is kept', async () => {
    const { target, trendAt } = await fill(goal({ start_value: 90, value: 78 }), stored)
    expect(target).toEqual({ start_date: '2026-12-01', start_value: 90, value: 78 })
    expect(trendAt).not.toHaveBeenCalled()
  })

  test('no trend yet leaves the start value out', async () => {
    const trendAt = async () => undefined
    const [filled] = await withTargetStarts([goal({ value: 78 })], [], { today, trendAt })
    expect(filled).toEqual(goal({ start_date: today, value: 78 }))
  })

  test('other goals pass through', async () => {
    const steps: Goal = { goal_type: 'metric', id, metric: 'steps', min: 1, window: '7d' }
    const { trendAt } = await fill(steps)
    expect(trendAt).not.toHaveBeenCalled()
  })
})

describe('targetDateError', () => {
  test('refuses a target date on or before the filled-in start date', () => {
    expect(targetDateError([goal({ date: today, start_date: today, value: 78 })])).toMatch(/after the start/)
    expect(targetDateError([goal({ date: '2027-01-16', start_date: today, value: 78 })])).toBeUndefined()
    expect(targetDateError([goal({ value: 78 })])).toBeUndefined()
  })
})
