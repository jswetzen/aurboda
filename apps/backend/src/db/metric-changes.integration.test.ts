import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { query } from './connection.ts'
import { getMetricTimesChangedSince } from './metric-changes.ts'
import { deleteTimeSeriesPoint, insertTimeSeries } from './time-series.ts'

const CONTAINER_TIMEOUT = 120_000

const weight = (time: string, value: number, source: 'manual' | 'garmin' = 'manual') => ({
  metric: 'weight' as const,
  source,
  time: new Date(time),
  value,
})

describe('metric changes integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('answers what was added, changed or deleted since, and not what was sent again unchanged', async () => {
    const user = getTestUser()
    const days = ['2026-06-01', '2026-06-02', '2026-06-03'].map((day) => `${day}T06:00:00Z`)
    await insertTimeSeries(
      user,
      days.map((day) => weight(day, 80)),
    )
    await query(user, `UPDATE time_series SET updated_at = '2026-06-10T00:00:00Z'`)
    const since = new Date('2026-06-11T00:00:00Z')
    expect(await getMetricTimesChangedSince(user, 'weight', since)).toEqual([])

    await insertTimeSeries(user, [
      weight(days[0], 80),
      weight(days[1], 79),
      weight('2026-06-04T06:00:00Z', 78),
      weight('2026-06-04T06:00:00Z', 78, 'garmin'),
      { metric: 'height', source: 'manual', time: new Date(days[0]), value: 1.8 },
    ])
    await deleteTimeSeriesPoint(user, 'weight', new Date(days[2]), 'manual')

    expect(await getMetricTimesChangedSince(user, 'weight', since)).toEqual([
      new Date(days[1]),
      new Date(days[2]),
      new Date('2026-06-04T06:00:00Z'),
    ])
  })
})
