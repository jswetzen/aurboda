import type { EnergySource } from '@aurboda/api-spec'

import type { FlaggedWindow, MetricChangeAggregate, SampleRangeAggregate } from '../../db/index.ts'

/** Bump whenever the rule for the stored values changes, so every user is recalculated once. */
export const IMPLIED_INTAKE_METRICS_VERSION = 1

export interface ImpliedIntakeStampInputs {
  /**
   * The calories of the latest complete days only: counting every per-minute row is too slow for a check each five
   * minutes. `today` makes the metric recalculate once a day, which picks up a change to older calories.
   */
  calories: SampleRangeAggregate | null
  /** Today's first calories make yesterday's total final, which nothing in `calories` shows. */
  calories_today: boolean
  energy_source: EnergySource
  flagged: readonly Pick<FlaggedWindow, 'end' | 'start'>[]
  timezone: string
  today: string
  weight: MetricChangeAggregate
}

/** A stable string that changes when what the stored estimated intake follows from changes. */
export const impliedIntakeStamp = (inputs: ImpliedIntakeStampInputs): string =>
  JSON.stringify([
    IMPLIED_INTAKE_METRICS_VERSION,
    inputs.timezone,
    inputs.today,
    inputs.energy_source,
    [inputs.weight.count, inputs.weight.deleted, inputs.weight.changed_at],
    inputs.calories_today,
    inputs.calories && [inputs.calories.count, inputs.calories.changed_at],
    inputs.flagged.map((w) => `${w.start.toISOString()}/${w.end.toISOString()}`).toSorted(),
  ])
