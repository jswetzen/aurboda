import { defaultTrendHalfLifeDays, halfLifePresets, measureTrendHalfLifeDays } from '@aurboda/api-spec'

export const EMA_HALF_LIFE_DEFAULT = halfLifePresets.responsive
export const MEASURE_HALF_LIFE_DEFAULT = measureTrendHalfLifeDays

/** The half-life a trend uses when none is set: a measure's decaying best is slower than an EMA. */
export const halfLifeDefault = (source: {
  measure?: string
  pattern?: string
  source_type?: string
}): number => (source.measure ? MEASURE_HALF_LIFE_DEFAULT : defaultTrendHalfLifeDays(source))
