import type { ImpliedIntakeDeps } from './load.ts'
import type { ImpliedIntakeMetricsDeps } from './refresh.ts'

import {
  energySourcesFor,
  getDailyAggregates,
  getDerivedMetricStamp,
  getFlaggedWindows,
  getMetricChangeAggregates,
  getSampleRangeAggregate,
  getTimeSeries,
  getUserSettings,
  reconcileTimeSeries,
  setDerivedMetricStamp,
} from '../../db/index.ts'
import { getUserTimezone } from '../settings.ts'

const getDailyCalories = async (
  user: string,
  start: Date,
  end: Date,
  tz: string,
): Promise<Map<string, number>> => {
  const days = await getDailyAggregates(user, ['calories_total'], start, end, tz)
  return new Map(days.map((day) => [day.date, day.sum]))
}

export const defaultImpliedIntakeDeps = (): ImpliedIntakeDeps => ({
  getDailyCalories,
  getFlaggedWindows,
  getTimeSeries,
  getUserSettings,
  getUserTimezone,
})

export const defaultImpliedIntakeMetricsDeps = (): ImpliedIntakeMetricsDeps => ({
  ...defaultImpliedIntakeDeps(),
  energySourcesFor,
  getDerivedMetricStamp,
  getMetricChangeAggregates,
  getSampleRangeAggregate,
  reconcileTimeSeries,
  setDerivedMetricStamp,
})
