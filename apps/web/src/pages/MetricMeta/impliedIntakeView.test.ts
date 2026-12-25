import {
  impliedIntakeMissingSchema,
  type ImpliedIntakeResult,
  impliedIntakeUntrustedReasonSchema,
} from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import {
  IMPLIED_INTAKE_WINDOW_OPTIONS,
  impliedIntakeHeading,
  impliedIntakeRows,
  intervalText,
  isImpliedIntakeMetric,
  missingText,
  untrustedText,
  weightChangeText,
} from './impliedIntakeView'

const result: ImpliedIntakeResult = {
  date: '2026-06-28',
  energy_source: 'aurboda',
  excluded_days: 2,
  expenditure: 2500,
  interval: { high: 2300, low: 1900 },
  missing: [],
  n_calorie_days: 25,
  n_weigh_ins: 20,
  trusted: true,
  untrusted_reasons: [],
  value: 2100,
  weight_slope_kg_per_week: -0.364,
  window_days: 28,
  window_start: '2026-06-01',
}

test('the section belongs to the estimated intake alone', () => {
  expect(isImpliedIntakeMetric('implied_intake')).toBe(true)
  expect(isImpliedIntakeMetric('ffmi')).toBe(false)
})

test('the heading names the method and the windows are the allowed ends and the default', () => {
  expect(impliedIntakeHeading).toBe('Estimated intake (from weight trend, 7,700 kcal/kg)')
  expect(IMPLIED_INTAKE_WINDOW_OPTIONS).toEqual([14, 28, 42])
})

describe('texts', () => {
  test('every reason has its own sentence', () => {
    const texts = [
      ...impliedIntakeUntrustedReasonSchema.options.map(untrustedText),
      ...impliedIntakeMissingSchema.options.map(missingText),
    ]
    expect(texts.every((text) => text.endsWith('.'))).toBe(true)
    expect(new Set(texts).size).toBe(8)
  })

  test('the interval names both ends', () => {
    expect(intervalText({ high: 2300, low: 1900 })).toBe(
      `80% interval ${(1900).toLocaleString()} to ${(2300).toLocaleString()} kcal`,
    )
  })

  test('the weekly change is signed, and stable when it rounds to nothing', () => {
    expect(weightChangeText(-0.364)).toBe('−0.36 kg per week')
    expect(weightChangeText(0.5)).toBe('+0.50 kg per week')
    expect(weightChangeText(-0.004)).toBe('Stable')
  })
})

describe('impliedIntakeRows', () => {
  test('lists the figures behind the estimate', () => {
    expect(impliedIntakeRows(result)).toEqual([
      { label: 'Calories burned', value: `${(2500).toLocaleString()} kcal per day` },
      { label: 'Weight change', value: '−0.36 kg per week' },
      { label: 'Days with a weigh-in', value: '20' },
      { label: 'Days with calories burned', value: '25' },
      { label: 'Days left out', value: '2' },
    ])
  })

  test('leaves out what the window has too little data for', () => {
    const rows = impliedIntakeRows({ ...result, expenditure: null, weight_slope_kg_per_week: null })
    expect(rows.map((r) => r.label)).toEqual([
      'Days with a weigh-in',
      'Days with calories burned',
      'Days left out',
    ])
  })
})
