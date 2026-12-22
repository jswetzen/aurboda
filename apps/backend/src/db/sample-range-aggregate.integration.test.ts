import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { getSampleRangeAggregate } from './sample-range-aggregate.ts'
import { deleteTimeSeriesPoint, insertTimeSeries } from './time-series.ts'

const CONTAINER_TIMEOUT = 120_000

const start = new Date('2026-06-01T00:00:00Z')
const end = new Date('2026-06-02T00:00:00Z')

const aggregate = () => getSampleRangeAggregate(getTestUser(), 'calories_total', ['aurboda'], start, end)

describe('sample range aggregate integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('is empty without samples', async () => {
    expect(await aggregate()).toEqual({ changed_at: null, count: 0 })
  })

  test('counts the samples of the metric and sources in the half-open range', async () => {
    const row = { metric: 'calories_total', source: 'aurboda', time: start, value: 1.2 } as const
    await insertTimeSeries(getTestUser(), [
      row,
      { ...row, time: new Date(end.getTime() - 60_000) },
      { ...row, time: end },
      { ...row, time: new Date(start.getTime() - 60_000) },
      { ...row, source: 'garmin', value: 2400 },
      { ...row, metric: 'calories_active' },
    ])
    expect(await aggregate()).toMatchObject({ changed_at: expect.any(String), count: 2 })
  })

  test('changes on an update and on a soft delete', async () => {
    const user = getTestUser()
    const row = { metric: 'calories_total', source: 'aurboda', time: start, value: 1.2 } as const
    await insertTimeSeries(user, [row])
    const inserted = await aggregate()

    await insertTimeSeries(user, [{ ...row, value: 1.5 }])
    const updated = await aggregate()
    expect(updated.count).toBe(1)
    expect(updated.changed_at).not.toBe(inserted.changed_at)

    await deleteTimeSeriesPoint(user, 'calories_total', start, 'aurboda')
    expect(await aggregate()).toEqual({ changed_at: null, count: 0 })
  })
})
