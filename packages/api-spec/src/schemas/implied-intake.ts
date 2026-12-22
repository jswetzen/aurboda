import { z } from 'zod'

import { createDataResponseSchema, dateOnlySchema } from './common.ts'
import {
  flaggedExclusionSchema,
  flaggedWindowsNote,
  includeFlaggedBodySchema,
  includeFlaggedSchema,
} from './flagged-windows.ts'
import { energySourceSchema } from './settings.ts'

/** Energy in a kilogram of body weight gained or lost, assuming the change is mostly fat. */
export const IMPLIED_INTAKE_KCAL_PER_KG = 7700

export const IMPLIED_INTAKE_WINDOW_DAYS = { default: 28, max: 42, min: 14 } as const

/** What a window needs for an estimate at all; short of it the result says which in `missing`. */
export const IMPLIED_INTAKE_MINIMUMS = { calorie_days: 7, weigh_in_span_days: 7, weigh_ins: 6 } as const

/** Half-width of the 80% interval, in kcal, above which an estimate is not trusted. */
export const IMPLIED_INTAKE_MAX_HALF_WIDTH_KCAL = 500

export const impliedIntakeNote = `Calorie intake per day estimated without a food log: the mean of the days' calories_total plus ${IMPLIED_INTAKE_KCAL_PER_KG} kcal per kg of the weight trend's daily slope, over the window_days local days ending on date. It carries an 80% interval, and trusted says whether to rely on it. ${flaggedWindowsNote}`

export const impliedIntakeMissingSchema = z
  .enum(['weigh_ins', 'weigh_in_span', 'calorie_days', 'implausible'])
  .meta({
    description: `Why there is no estimate. weigh_ins: fewer than ${IMPLIED_INTAKE_MINIMUMS.weigh_ins} days with a weigh-in; weigh_in_span: the first and last are less than ${IMPLIED_INTAKE_MINIMUMS.weigh_in_span_days} days apart; calorie_days: fewer than ${IMPLIED_INTAKE_MINIMUMS.calorie_days} complete days with calories; implausible: the calculation gave zero or less`,
    id: 'ImpliedIntakeMissing',
  })

export type ImpliedIntakeMissing = z.infer<typeof impliedIntakeMissingSchema>

export const impliedIntakeUntrustedReasonSchema = z
  .enum(['short_span', 'few_calorie_days', 'wide_interval', 'intake_changed'])
  .meta({
    description: `Why an estimate is not trusted. short_span: the weigh-ins span less than half the window; few_calorie_days: fewer than half the window's days have calories; wide_interval: the 80% interval reaches more than ${IMPLIED_INTAKE_MAX_HALF_WIDTH_KCAL} kcal to each side; intake_changed: the older and newer half of the window give clearly different intakes`,
    id: 'ImpliedIntakeUntrustedReason',
  })

export type ImpliedIntakeUntrustedReason = z.infer<typeof impliedIntakeUntrustedReasonSchema>

const windowDaysDescription = `Local days the estimate looks back over, ${IMPLIED_INTAKE_WINDOW_DAYS.min} to ${IMPLIED_INTAKE_WINDOW_DAYS.max} (default ${IMPLIED_INTAKE_WINDOW_DAYS.default})`

const dateSchema = dateOnlySchema
  .optional()
  .meta({ description: 'Last local day of the window, YYYY-MM-DD (default today); not in the future' })

export const getImpliedIntakeQuerySchema = z
  .object({
    date: dateSchema,
    include_flagged: includeFlaggedBodySchema,
    window_days: z
      .number()
      .int()
      .min(IMPLIED_INTAKE_WINDOW_DAYS.min)
      .max(IMPLIED_INTAKE_WINDOW_DAYS.max)
      .default(IMPLIED_INTAKE_WINDOW_DAYS.default)
      .meta({ description: windowDaysDescription }),
  })
  .meta({ id: 'GetImpliedIntakeQuery' })

export type GetImpliedIntakeQuery = z.infer<typeof getImpliedIntakeQuerySchema>

export const impliedIntakeQuerySchema = z
  .object({
    date: dateSchema,
    include_flagged: includeFlaggedSchema,
    window_days: z.coerce
      .number()
      .int()
      .min(IMPLIED_INTAKE_WINDOW_DAYS.min)
      .max(IMPLIED_INTAKE_WINDOW_DAYS.max)
      .default(IMPLIED_INTAKE_WINDOW_DAYS.default)
      .meta({ description: windowDaysDescription }),
  })
  .meta({ id: 'ImpliedIntakeQuery' })

export type ImpliedIntakeQuery = z.infer<typeof impliedIntakeQuerySchema>

export const impliedIntakeResultSchema = z
  .object({
    date: dateOnlySchema.meta({ description: 'Last local day of the window' }),
    energy_source: energySourceSchema,
    excluded_days: z.number().int().meta({
      description:
        'Complete days of the window left out of the expenditure: without a calorie total, or overlapping a flagged window',
    }),
    expenditure: z.number().nullable().meta({
      description: 'Mean calories burned per day (kcal); null with fewer calorie days than an estimate needs',
    }),
    flagged_exclusion: flaggedExclusionSchema.optional(),
    interval: z
      .object({ high: z.number(), low: z.number() })
      .nullable()
      .meta({ description: '80% interval of the estimate (kcal per day); null without an estimate' }),
    missing: z
      .array(impliedIntakeMissingSchema)
      .meta({ description: 'Why there is no estimate; empty when there is one' }),
    n_calorie_days: z
      .number()
      .int()
      .meta({ description: 'Complete days whose calories count toward the expenditure' }),
    n_weigh_ins: z.number().int().meta({ description: 'Days with a weigh-in' }),
    trusted: z
      .boolean()
      .meta({ description: 'Whether there is an estimate and nothing speaks against relying on it' }),
    untrusted_reasons: z
      .array(impliedIntakeUntrustedReasonSchema)
      .meta({ description: 'What speaks against relying on the estimate' }),
    value: z
      .number()
      .nullable()
      .meta({ description: 'Estimated intake (kcal per day); null when `missing` names a reason' }),
    weight_slope_kg_per_week: z.number().nullable().meta({
      description:
        'Weight change per week of the fitted line; null with fewer weigh-ins than an estimate needs',
    }),
    window_days: z.number().int(),
    window_start: dateOnlySchema.meta({ description: 'First local day of the window' }),
  })
  .meta({ id: 'ImpliedIntakeResult' })

export type ImpliedIntakeResult = z.infer<typeof impliedIntakeResultSchema>

export const impliedIntakeResponseSchema = createDataResponseSchema(impliedIntakeResultSchema).meta({
  id: 'ImpliedIntakeResponse',
})

export type ImpliedIntakeResponse = z.infer<typeof impliedIntakeResponseSchema>
