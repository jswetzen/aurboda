import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'

import { query } from '../../db/connection.ts'
import { upsertUserSettings } from '../../db/index.ts'
import { deleteTimeSeriesPoint, insertTimeSeries } from '../../db/time-series.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import { computeAndStoreCalories } from '../calorie-computation.ts'
import { defaultCalorieRefreshDeps } from './deps.ts'
import { refreshCaloriesAfterWeightChange } from './refresh.ts'

beforeAll(async () => {
  await startTestDb()
}, 120_000)

afterAll(async () => {
  await stopTestDb()
})

beforeEach(async () => {
  await cleanTestDb()
})

const dailyTotals = async (user: string): Promise<number[]> => {
  const result = await query<{ kcal: number }>(
    user,
    `SELECT round(sum(value))::int AS kcal FROM time_series
      WHERE metric = 'calories_total' GROUP BY time::date ORDER BY time::date`,
  )
  return result.rows.map((row) => row.kcal)
}

test('a deleted weigh-in gives its days the calories of the weight before it', async () => {
  const user = getTestUser()
  const deps = defaultCalorieRefreshDeps()
  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)
  const daysAgo = (days: number, hour = 6) => new Date(today.getTime() - days * 86_400_000 + hour * 3_600_000)
  await upsertUserSettings(user, { birth_date: '1985-01-01', device_timezone: 'UTC', sex: 'male' })
  await insertTimeSeries(user, [
    { metric: 'height', source: 'manual', time: daysAgo(6), value: 1.8 },
    { metric: 'heart_rate', source: 'manual', time: daysAgo(6), value: 50 },
    { metric: 'weight', source: 'manual', time: daysAgo(5), value: 80 },
    { metric: 'weight', source: 'manual', time: daysAgo(3), value: 63 },
    { metric: 'weight', source: 'manual', time: daysAgo(1), value: 79 },
  ])
  await computeAndStoreCalories(user, daysAgo(5), daysAgo(1, 12))
  const [first, , wrong, alsoWrong, last] = await dailyTotals(user)
  expect(wrong).toBeLessThan(first - 100)
  expect(alsoWrong).toBe(wrong)

  await refreshCaloriesAfterWeightChange(user, deps)
  expect(await dailyTotals(user)).toEqual([first, first, wrong, wrong, last])

  await query(user, `UPDATE time_series SET updated_at = NOW() - interval '1 hour'`)
  await deleteTimeSeriesPoint(user, 'weight', daysAgo(3), 'manual')
  expect(await refreshCaloriesAfterWeightChange(user, deps)).toEqual({ days: 3 })
  expect(await dailyTotals(user)).toEqual([first, first, first, first, last])
})
