import { describe, expect, test } from 'vitest'

import { dailyDots, trendValueDomain } from './daily-dots'

const trend = [{ value: 80 }, { value: 81 }]

describe('trendValueDomain', () => {
  test('pads the range of the trend and its daily values', () => {
    expect(trendValueDomain(trend, [])).toEqual([79.9, 81.1])
    const [min, max] = trendValueDomain(trend, [{ date: '2026-03-01', value: 85 }])
    expect(min).toBeCloseTo(79.5)
    expect(max).toBeCloseTo(85.5)
  })

  test('outliers do not stretch it', () => {
    expect(trendValueDomain(trend, [{ date: '2026-03-01', outlier: true, value: 20 }])).toEqual([79.9, 81.1])
  })

  test('a flat trend gets a unit of room, never below zero for non-negative values', () => {
    expect(trendValueDomain([{ value: 0.5 }, { value: 0.5 }], [])).toEqual([0, 1.5])
  })
})

test('dailyDots keeps the days inside the plotted area', () => {
  const dots = dailyDots(
    [
      { date: '2026-02-28', value: 80 },
      { date: '2026-03-01', value: 80 },
      { date: '2026-03-02', outlier: true, value: 82 },
      { date: '2026-03-03', outlier: true, value: 20 },
    ],
    [new Date('2026-03-01'), new Date('2026-03-04')],
    [79, 83],
  )
  expect(dots).toEqual([
    { date: new Date('2026-03-01'), outlier: false, value: 80 },
    { date: new Date('2026-03-02'), outlier: true, value: 82 },
  ])
})
