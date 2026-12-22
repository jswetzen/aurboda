import { IMPLIED_INTAKE_WINDOW_DAYS } from '@aurboda/api-spec'

import type { TimeSeriesPoint } from '../../db/types.ts'

import { dayKey } from '../day-keys.ts'
import { scoreDays } from '../strength-score-metrics/series.ts'
import { estimateFromDays, intakeDays, type IntakeInputs } from './estimate.ts'

/** One `implied_intake` point per local day, from the first weigh-in through today, that has an estimate. */
export const impliedIntakePoints = (inputs: Omit<IntakeInputs, 'today'>, now: Date): TimeSeriesPoint[] => {
  const first = inputs.weights.reduce((min, [time]) => Math.min(min, time.getTime()), Infinity)
  if (first === Infinity) return []
  const days = intakeDays({ ...inputs, today: dayKey(now, inputs.tz) })
  return scoreDays(new Date(first), now, inputs.tz).flatMap(({ key, time }) => {
    const { value } = estimateFromDays(days, { end: key, window_days: IMPLIED_INTAKE_WINDOW_DAYS.default })
    if (value === null) return []
    return [{ metric: 'implied_intake', source: 'aurboda', time, unit: 'kcal', value: Math.round(value) }]
  })
}
