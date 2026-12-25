import { impliedIntakeMetrics } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import type { TimeSeriesPoint } from '../../db/index.ts'
import type { Sample } from './estimate.ts'

import { shiftDayKey } from '../day-keys.ts'
import {
  IMPLIED_INTAKE_STATE_NAME,
  type ImpliedIntakeMetricsDeps,
  refreshImpliedIntakeMetric,
} from './refresh.ts'

const now = new Date('2026-06-10T18:00:00Z')
const days = Array.from({ length: 10 }, (_, i) => shiftDayKey('2026-06-01', i))
const weights = days.map((key): Sample => [new Date(`${key}T06:00:00Z`), 80])
const calories = new Map(days.map((key) => [key, 2500]))

const fakeDeps = (overrides: Partial<ImpliedIntakeMetricsDeps> = {}) => {
  const calls = {
    aggregates: [] as { end: Date; sources: readonly string[]; start: Date }[],
    dailyCalories: [] as { end: Date; start: Date }[],
    reconciled: [] as { metrics: readonly string[]; points: TimeSeriesPoint[]; source: string }[],
    stamps: [] as { name: string; stamp: string }[],
  }
  let stored: string | null = null
  const deps: ImpliedIntakeMetricsDeps = {
    energySourcesFor: async () => ['garmin'],
    getDailyCalories: async (_user, start, end) => {
      calls.dailyCalories.push({ end, start })
      return calories
    },
    getDerivedMetricStamp: async () => stored,
    getFlaggedWindows: async () => [],
    getMetricChangeAggregates: async () => ({ weight: { changed_at: 'a', count: 10, deleted: 0 } }),
    getSampleRangeAggregate: async (_user, _metric, sources, start, end) => {
      calls.aggregates.push({ end, sources, start })
      return { changed_at: 'a', count: 10 }
    },
    getTimeSeries: async () => weights,
    getUserSettings: async () => ({ energy_source: 'garmin' }),
    getUserTimezone: async () => 'Europe/Stockholm',
    reconcileTimeSeries: async (_user, source, metrics, points) => {
      calls.reconciled.push({ metrics, points, source })
      return { removed: 0, written: points.length }
    },
    setDerivedMetricStamp: async (_user, name, stamp) => {
      calls.stamps.push({ name, stamp })
      stored = stamp
    },
    ...overrides,
  }
  return { calls, deps }
}

describe('refreshImpliedIntakeMetric', () => {
  test('stores the series and the stamp, then skips while nothing changed', async () => {
    const { calls, deps } = fakeDeps()

    expect(await refreshImpliedIntakeMetric('alice', deps, now)).toEqual({
      removed: 0,
      skipped: false,
      written: 3,
    })
    expect(calls.reconciled[0]).toMatchObject({ metrics: impliedIntakeMetrics, source: 'aurboda' })
    expect(calls.reconciled[0]?.points.map((p) => [p.time.toISOString(), p.value])).toEqual([
      ['2026-06-08T10:00:00.000Z', 2500],
      ['2026-06-09T10:00:00.000Z', 2500],
      ['2026-06-10T10:00:00.000Z', 2500],
    ])
    expect(calls.stamps.map((s) => s.name)).toEqual([IMPLIED_INTAKE_STATE_NAME])

    expect(await refreshImpliedIntakeMetric('alice', deps, now)).toEqual({ skipped: true })
    expect(calls.dailyCalories).toHaveLength(1)
    expect(calls.reconciled).toHaveLength(1)
  })

  test("checks the calories of the last 60 complete days, and of today, of the user's energy sources", async () => {
    const { calls, deps } = fakeDeps()
    await refreshImpliedIntakeMetric('alice', deps, now)
    expect(calls.aggregates).toEqual([
      {
        end: new Date('2026-06-09T22:00:00Z'),
        sources: ['garmin'],
        start: new Date('2026-04-10T22:00:00Z'),
      },
      { end: now, sources: ['garmin'], start: new Date('2026-06-09T22:00:00Z') },
    ])
  })

  test("reads the calories from the start of the first weigh-in's window", async () => {
    const { calls, deps } = fakeDeps()
    await refreshImpliedIntakeMetric('alice', deps, now)
    expect(calls.dailyCalories).toEqual([{ end: now, start: new Date('2026-05-04T22:00:00Z') }])
  })

  test('recalculates on a new day and when an input changes', async () => {
    const { calls, deps } = fakeDeps()
    await refreshImpliedIntakeMetric('alice', deps, now)
    await refreshImpliedIntakeMetric('alice', deps, new Date('2026-06-11T18:00:00Z'))
    deps.getSampleRangeAggregate = async () => ({ changed_at: 'b', count: 10 })
    await refreshImpliedIntakeMetric('alice', deps, new Date('2026-06-11T18:00:00Z'))
    deps.getFlaggedWindows = async () => [
      {
        activity_id: 'a',
        activity_type: 'gathering',
        end: new Date('2026-06-03T00:00:00Z'),
        start: new Date('2026-06-02T00:00:00Z'),
      },
    ]
    await refreshImpliedIntakeMetric('alice', deps, new Date('2026-06-11T18:00:00Z'))
    expect(new Set(calls.stamps.map((s) => s.stamp)).size).toBe(4)
  })

  test("recalculates when today's first calories arrive, and not for the ones after", async () => {
    let today = 0
    const { calls, deps } = fakeDeps({
      getSampleRangeAggregate: async (_user, _metric, _sources, _start, end) =>
        end === now ? { changed_at: String(today), count: today } : { changed_at: 'a', count: 10 },
    })
    await refreshImpliedIntakeMetric('alice', deps, now)
    today = 1
    expect(await refreshImpliedIntakeMetric('alice', deps, now)).toMatchObject({ skipped: false })
    today = 2
    expect(await refreshImpliedIntakeMetric('alice', deps, now)).toEqual({ skipped: true })
    expect(calls.stamps).toHaveLength(2)
  })

  test('without a weigh-in it stores nothing and never reads the calories', async () => {
    const { calls, deps } = fakeDeps({
      getMetricChangeAggregates: async () => ({ weight: { changed_at: null, count: 0, deleted: 0 } }),
    })
    await refreshImpliedIntakeMetric('alice', deps, now)
    expect(calls.reconciled[0]?.points).toEqual([])
    expect(calls.aggregates).toEqual([])
    expect(calls.dailyCalories).toEqual([])
    expect(await refreshImpliedIntakeMetric('alice', deps, now)).toEqual({ skipped: true })
  })
})
