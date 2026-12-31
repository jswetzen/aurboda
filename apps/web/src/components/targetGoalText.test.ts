import type { TrendGoalTargetProgress } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { distanceText, noteText, planText, projectionText } from './targetGoalText'

const target = (over: Partial<TrendGoalTargetProgress> = {}): TrendGoalTargetProgress => ({
  notes: [],
  remaining: 4.3,
  start_value: 85,
  status: 'projected',
  value: 78,
  ...over,
})

describe('distanceText', () => {
  test('start, target and what is left', () => {
    expect(distanceText(target(), 'kg')).toBe('Start 85.0 kg · Target 78.0 kg · 4.3 kg to go')
  })

  test('percent values, and points between them', () => {
    expect(distanceText(target({ remaining: 3.2, start_value: 24, value: 18 }), 'percent')).toBe(
      'Start 24.0% · Target 18.0% · 3.2 points to go',
    )
  })

  test('leaves out what is not known or done', () => {
    expect(
      distanceText(target({ remaining: undefined, start_value: undefined, status: 'no_data' }), 'kg'),
    ).toBe('Target 78.0 kg')
    expect(distanceText(target({ remaining: 0, status: 'reached' }), 'kg')).toBe(
      'Start 85.0 kg · Target 78.0 kg',
    )
  })
})

describe('projectionText', () => {
  const projected = (earliest: string, latest?: string) =>
    projectionText(target({ projection: { earliest, expected: earliest, latest } }))

  test('a range names the year once, or both when they differ', () => {
    expect(projected('2027-03-03', '2027-04-20')).toBe('At your current pace: 3 Mar to 20 Apr 2027')
    expect(projected('2026-12-20', '2027-01-05')).toBe('At your current pace: 20 Dec 2026 to 5 Jan 2027')
  })

  test('one day, and an open end', () => {
    expect(projected('2027-03-03', '2027-03-03')).toBe('At your current pace: around 3 Mar 2027')
    expect(projected('2027-03-03')).toBe('At your current pace: 3 Mar 2027 at the earliest')
  })

  test.each([
    ['no_data', 'No data yet'],
    ['reached', 'Target reached'],
    ['not_enough_data', 'A projection needs 14 days of data'],
    ['not_approaching', 'Your trend is not moving toward the target'],
  ] as const)('%s', (status, text) => {
    expect(projectionText(target({ status }))).toBe(text)
  })
})

describe('planText', () => {
  const plan = (ahead_by: number, rate_per_week = -0.5) =>
    target({
      plan: { ahead_by, date: '2027-04-01', rate_pct_per_week: 0.59, rate_per_week, value_today: 82.7 },
    })

  test('the pace, the day and where the trend is against it', () => {
    expect(planText(plan(0.4), 'kg')).toBe('Plan: 0.5 kg a week (0.6%) to arrive 1 Apr 2027 · 0.4 kg ahead')
    expect(planText(plan(-0.4), 'kg')).toMatch(/ · 0\.4 kg behind$/)
    expect(planText(plan(-0.04), 'kg')).toMatch(/ · on plan$/)
    expect(planText(plan(0, -0.04), 'kg')).toMatch(/^Plan: 0\.04 kg a week/)
  })

  test('percent metrics speak of points, without a second percentage', () => {
    expect(planText(plan(0.4, -0.15), 'percent')).toBe(
      'Plan: 0.15 points a week to arrive 1 Apr 2027 · 0.4 points ahead',
    )
  })

  test('nothing without a plan or once reached', () => {
    expect(planText(target(), 'kg')).toBeUndefined()
    expect(planText({ ...plan(1), status: 'reached' }, 'kg')).toBeUndefined()
  })
})

describe('noteText', () => {
  test('names the threshold that was passed', () => {
    expect(noteText({ code: 'pace', level: 'warning' })).toBe(
      'This pace is above 1% of body weight per week.',
    )
    expect(noteText({ code: 'pace', level: 'strong' })).toMatch(/1\.5%/)
    expect(noteText({ code: 'plan_rate', level: 'info' })).toBe(
      'The plan needs more than 0.5% of body weight per week.',
    )
    expect(noteText({ code: 'far_target', level: 'warning' })).toMatch(/30% or 50 kg/)
    expect(noteText({ code: 'low_bmi', level: 'warning' })).toBe(
      'This target is below a BMI of 18.5, the WHO cut-off for underweight in adults.',
    )
  })
})
