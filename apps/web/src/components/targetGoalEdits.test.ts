import { describe, expect, test } from 'vitest'

import {
  clearPace,
  isTargetGoal,
  newWeightGoal,
  paceMode,
  setStartDate,
  setStartValue,
  setTargetDate,
  setTargetRate,
  setTargetValue,
  type TargetDraft,
  validateTarget,
  withSavedStart,
} from './targetGoalEdits'

const today = '2027-01-15'
const goal = (target: TargetDraft) => ({ ...newWeightGoal('g1'), target })
const full: TargetDraft = { date: '2027-04-01', start_date: '2027-01-01', start_value: 85, value: 78 }

describe('newWeightGoal', () => {
  test('is a daily mean weight trend without a target value yet', () => {
    const fresh = newWeightGoal('g1')
    expect(fresh).toMatchObject({
      aggregation: 'mean',
      display_period: 'daily',
      half_life_days: 7,
      pattern: 'weight',
      source_type: 'metric',
      target: {},
    })
    expect(isTargetGoal(fresh)).toBe(true)
    expect(validateTarget(fresh.target, today)).toBe('A target is required')
  })
})

describe('edits', () => {
  test('the value, and an emptied one', () => {
    expect(setTargetValue(goal({}), '78.5').target).toEqual({ value: 78.5 })
    expect(setTargetValue(goal(full), '').target).not.toHaveProperty('value')
  })

  test('a date and a rate replace each other, and no pace drops both', () => {
    const byRate = setTargetRate(goal(full), '0.5')
    expect(byRate.target).toEqual({
      rate_pct_per_week: 0.5,
      start_date: '2027-01-01',
      start_value: 85,
      value: 78,
    })
    expect(setTargetDate(byRate, '2027-05-01').target).toEqual({ ...full, date: '2027-05-01' })
    expect(clearPace(byRate).target).toEqual({ start_date: '2027-01-01', start_value: 85, value: 78 })
  })

  test('another start date drops the start value', () => {
    expect(setStartDate(goal(full), '2026-12-01').target).toEqual({
      date: '2027-04-01',
      start_date: '2026-12-01',
      value: 78,
    })
  })

  test('an emptied start value is left out', () => {
    expect(setStartValue(goal(full), '84').target.start_value).toBe(84)
    expect(setStartValue(goal(full), '').target).not.toHaveProperty('start_value')
  })
})

describe('paceMode', () => {
  test('follows the target, else what was chosen', () => {
    expect(paceMode(full, 'none')).toBe('date')
    expect(paceMode({ rate_pct_per_week: 1 }, 'date')).toBe('rate')
    expect(paceMode({ value: 78 }, 'date')).toBe('date')
    expect(paceMode({ value: 78 }, 'none')).toBe('none')
  })
})

describe('validateTarget', () => {
  test.each([
    [full, null],
    [{ value: 78 }, null],
    [{ value: 0 }, 'Target must be positive'],
    [{ start_value: 0, value: 78 }, 'Start must be positive'],
    [{ rate_pct_per_week: 5, value: 78 }, null],
    [{ rate_pct_per_week: 5.1, value: 78 }, 'Weekly rate must be above 0 and at most 5%'],
    [{ rate_pct_per_week: 0, value: 78 }, 'Weekly rate must be above 0 and at most 5%'],
    [{ ...full, date: '2027-01-01' }, 'The target date must be after the start date'],
    [{ date: today, value: 78 }, 'The target date must be after the start date'],
    [{ date: '2027-01-16', value: 78 }, null],
  ])('%o: %s', (target, error) => {
    expect(validateTarget(target, today)).toBe(error)
  })
})

describe('withSavedStart', () => {
  const saved = {
    ...newWeightGoal('g1'),
    target: { start_date: '2026-12-01', start_value: 86, value: 78 },
  }

  test('an emptied start value takes the one the server read, even when it is the old one', () => {
    const local = { ...newWeightGoal('g1'), target: { start_date: '2026-12-01', value: 78 } }
    expect(withSavedStart(local, [saved]).target).toEqual(saved.target)
  })

  test('a typed start value and a goal that was not saved stay as they are', () => {
    const typed = { ...saved, target: { ...saved.target, start_value: 90 } }
    expect(withSavedStart(typed, [saved])).toBe(typed)
    const unsaved = newWeightGoal('g2')
    expect(withSavedStart(unsaved, [saved])).toBe(unsaved)
  })
})
