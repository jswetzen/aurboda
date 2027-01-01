import { beforeEach, describe, expect, test, vi } from 'vitest'

import { type CalorieRefreshDeps, refreshCaloriesAfterWeightChange } from './refresh.ts'

const now = new Date('2026-06-15T12:00:00Z')

let stamp: string | null
let changed: string[]
let weighIns: string[]
let firstHeartRate: string | null

const compute = vi.fn<CalorieRefreshDeps['computeAndStoreCalories']>()
const changedSince = vi.fn<CalorieRefreshDeps['getMetricTimesChangedSince']>()

const deps: CalorieRefreshDeps = {
  computeAndStoreCalories: compute,
  getDerivedMetricStamp: async () => stamp,
  getMetricTimeRange: async () =>
    firstHeartRate === null ? null : { max: now, min: new Date(firstHeartRate) },
  getMetricTimesChangedSince: changedSince,
  getTimeSeries: async () => weighIns.map((time): [Date, number] => [new Date(time), 80]),
  getUserTimezone: async () => 'Europe/Stockholm',
  setDerivedMetricStamp: async (_user, _name, next) => {
    stamp = next
  },
}

const run = (at = now) => refreshCaloriesAfterWeightChange('user', deps, at)
const ranges = () =>
  compute.mock.calls.map(([, start, end, options]) => [
    start.toISOString(),
    end.toISOString(),
    options.skipSync,
  ])
const pending = () => JSON.parse(stamp!).pending

beforeEach(() => {
  compute.mockReset()
  changedSince.mockReset()
  changedSince.mockImplementation(async () => changed.map((time) => new Date(time)))
  stamp = JSON.stringify({ pending: [], seen: '2026-06-15T11:55:00.000Z' })
  changed = []
  weighIns = []
  firstHeartRate = '2024-01-01T08:00:00Z'
})

describe('refreshCaloriesAfterWeightChange', () => {
  test('the first run recalculates nothing', async () => {
    stamp = null
    changed = ['2026-06-10T06:00:00Z']
    await run()
    expect(compute).not.toHaveBeenCalled()
    expect(JSON.parse(stamp!)).toEqual({ pending: [], seen: now.toISOString() })
  })

  test('recalculates from a changed weigh-in to the day of the next one', async () => {
    changed = ['2026-06-10T06:00:00Z']
    weighIns = ['2026-06-12T06:00:00Z', '2026-06-14T06:00:00Z']
    expect(await run()).toEqual({ days: 3 })
    expect(ranges()).toEqual([['2026-06-09T22:00:00.000Z', '2026-06-12T22:00:00.000Z', false]])
  })

  test('looks back a little before the last run, and does nothing without a change', async () => {
    expect(await run()).toEqual({ days: 0 })
    expect(changedSince).toHaveBeenCalledWith('user', 'weight', new Date('2026-06-15T11:53:00Z'))
    expect(compute).not.toHaveBeenCalled()
  })

  test('takes a long stretch over several runs, latest first', async () => {
    changed = ['2026-04-01T06:00:00Z']
    weighIns = ['2026-05-10T06:00:00Z']
    expect(await run()).toEqual({ days: 31 })
    expect(pending()).toEqual([{ from: '2026-04-01', to: '2026-04-09' }])

    changed = []
    expect(await run()).toEqual({ days: 9 })
    expect(pending()).toEqual([])
    expect(ranges().every(([, , skipSync]) => skipSync)).toBe(true)
  })

  test('without heart rate there are no calories to recalculate', async () => {
    firstHeartRate = null
    changed = ['2026-06-10T06:00:00Z']
    expect(await run()).toEqual({ days: 0 })
  })

  test('a failed run is done again', async () => {
    const before = stamp
    changed = ['2026-06-10T06:00:00Z']
    compute.mockRejectedValueOnce(new Error('db error'))
    await expect(run()).rejects.toThrow('db error')
    expect(stamp).toBe(before)
  })
})
