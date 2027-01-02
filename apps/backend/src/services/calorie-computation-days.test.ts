import { beforeEach, describe, expect, test, vi } from 'vitest'

import * as dbIndex from '../db/index.ts'
import * as timeSeries from '../db/time-series.ts'
import { computeAndStoreCalories } from './calorie-computation.ts'
import { estimateBmrMifflinStJeor } from './calories.ts'
import { markImpulsesDirty } from './training-load/dirty.ts'

vi.mock('../db/index.ts', () => ({
  enqueueOutboundSyncInsertsIfChanged: vi.fn(),
  getUserSettings: vi.fn(),
  mutateTrainingLoadSettings: vi.fn(),
  upsertUserSettings: vi.fn(),
}))

vi.mock('../db/time-series.ts', () => ({
  deleteTimeSeriesBySource: vi.fn(),
  getMetricTimeRange: vi.fn(),
  getTimeSeries: vi.fn(),
  insertTimeSeries: vi.fn(),
}))

vi.mock('./training-load/dirty.ts', () => ({ markImpulsesDirty: vi.fn() }))

let series: Record<string, [string, number][]>

const totalsPerWrite = () =>
  vi.mocked(timeSeries.insertTimeSeries).mock.calls.map(([, points]) => {
    const total = points.filter((p) => p.metric === 'calories_total')
    return {
      first: total[0].time.toISOString(),
      kcal: total.reduce((sum, p) => sum + p.value, 0),
      minutes: total.length,
    }
  })

const age = new Date().getFullYear() - 1985
const bmr = (weight: number) => estimateBmrMifflinStJeor(weight, 180, age, 'male')

describe('computeAndStoreCalories — a range of several days', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    series = { height: [['2026-01-01T08:00:00Z', 1.8]] }
    vi.mocked(dbIndex.getUserSettings).mockResolvedValue({
      birth_date: '1985-01-01',
      device_timezone: 'Europe/Stockholm',
      sex: 'male',
    })
    vi.mocked(timeSeries.getTimeSeries).mockImplementation((_user, metric, start, end) =>
      Promise.resolve(
        (series[metric] ?? [])
          .map(([time, value]): [Date, number] => [new Date(time), value])
          .filter(([time]) => time >= start && time <= end),
      ),
    )
  })

  test('uses the weight of each day, not the latest one of the range', async () => {
    series.weight = [
      ['2026-05-18T06:00:00Z', 80],
      ['2026-05-20T06:00:00Z', 70],
    ]
    await computeAndStoreCalories('user', new Date('2026-05-18T10:00:00Z'), new Date('2026-05-20T10:00:00Z'))

    const writes = totalsPerWrite()
    expect(writes.map((w) => w.first)).toEqual([
      '2026-05-17T22:00:00.000Z',
      '2026-05-18T22:00:00.000Z',
      '2026-05-19T22:00:00.000Z',
    ])
    expect(writes[0].kcal).toBeCloseTo(bmr(80))
    expect(writes[1].kcal).toBeCloseTo(bmr(80))
    expect(writes[2].kcal).toBeCloseTo(bmr(70))
  })

  test('a weigh-in at the next midnight belongs to the next day', async () => {
    series.weight = [
      ['2026-05-18T06:00:00Z', 80],
      ['2026-05-18T22:00:00Z', 70],
    ]
    await computeAndStoreCalories('user', new Date('2026-05-17T22:00:00Z'), new Date('2026-05-18T22:00:00Z'))

    const writes = totalsPerWrite()
    expect(writes).toHaveLength(1)
    expect(writes[0].kcal).toBeCloseTo(bmr(80))
  })

  test('days before the first weigh-in take the weight of the end of the range', async () => {
    series.weight = [['2026-05-20T06:00:00Z', 70]]
    const result = await computeAndStoreCalories(
      'user',
      new Date('2026-05-19T10:00:00Z'),
      new Date('2026-05-20T10:00:00Z'),
    )

    expect(totalsPerWrite()[0].kcal).toBeCloseTo(bmr(70))
    expect(result.skipped_reason).toBeUndefined()
  })

  test('writes 23 and 25 hour days whole', async () => {
    series.weight = [
      ['2026-03-20T06:00:00Z', 80],
      ['2026-10-20T06:00:00Z', 80],
    ]
    await computeAndStoreCalories('user', new Date('2026-03-29T10:00:00Z'), new Date('2026-03-30T10:00:00Z'))
    await computeAndStoreCalories('user', new Date('2026-10-25T10:00:00Z'), new Date('2026-10-25T11:00:00Z'))

    expect(totalsPerWrite().map((w) => w.minutes)).toEqual([23 * 60, 24 * 60, 25 * 60])
  })

  test('marks the training load once, from the first day', async () => {
    series.weight = [['2026-05-18T06:00:00Z', 80]]
    await computeAndStoreCalories('user', new Date('2026-05-18T10:00:00Z'), new Date('2026-05-20T10:00:00Z'))

    expect(markImpulsesDirty).toHaveBeenCalledTimes(1)
    expect(markImpulsesDirty).toHaveBeenCalledWith('user', new Date('2026-05-17T22:00:00Z'))
  })

  test('without any weight nothing is deleted or written', async () => {
    const result = await computeAndStoreCalories(
      'user',
      new Date('2026-05-18T10:00:00Z'),
      new Date('2026-05-20T10:00:00Z'),
    )

    expect(result).toMatchObject({ points_stored: 0, skipped_reason: 'no weight data' })
    expect(timeSeries.deleteTimeSeriesBySource).not.toHaveBeenCalled()
    expect(timeSeries.insertTimeSeries).not.toHaveBeenCalled()
  })
})
