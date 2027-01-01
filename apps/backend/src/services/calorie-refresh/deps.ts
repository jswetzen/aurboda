import type { CalorieRefreshDeps } from './refresh.ts'

import {
  getDerivedMetricStamp,
  getMetricTimesChangedSince,
  getTimeSeries,
  setDerivedMetricStamp,
} from '../../db/index.ts'
import { getMetricTimeRange } from '../../db/time-series.ts'
import { computeAndStoreCalories } from '../calorie-computation.ts'
import { getUserTimezone } from '../settings.ts'

export const defaultCalorieRefreshDeps = (): CalorieRefreshDeps => ({
  computeAndStoreCalories,
  getDerivedMetricStamp,
  getMetricTimeRange,
  getMetricTimesChangedSince,
  getTimeSeries,
  getUserTimezone,
  setDerivedMetricStamp,
})
