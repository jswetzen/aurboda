/**
 * Goal schemas for tracking health metrics against targets.
 *
 * Three goal types via discriminated union on `goal_type`:
 * - `metric`: windowed sum of a predefined metric (e.g., "70k steps per week")
 * - `trend`: EMA trend value against a target (e.g., "keep trend below 0.7/month"), or a metric's trend on
 *   its way to a target value (e.g., "weight to 78 kg by 1 April")
 * - `measure`: windowed max or sum of a list-item measure of an activity type (e.g. "Bench Press
 *   e1RM at least 100 kg over 30 days")
 */

import { z } from 'zod'

import { activityMeasureSchema, measureGoalTitle } from './activity-measures.ts'
import {
  chartFilterFieldSchema,
  MUSCLE_GROUP_FILTER_NEEDS_GROUP,
  MUSCLE_GROUP_FILTER_NEEDS_SUMMED_MEASURE,
  muscleGroupFilterWithoutGroup,
  muscleGroupFilterWithoutSummedMeasure,
} from './chart-data.ts'
import {
  activityTypeSchema,
  baseResponseSchema,
  dateOnlySchema,
  getMetricDisplayName,
  metricTypeSchema,
  toDisplayName,
} from './common.ts'
import {
  halfLifeDaysSchema,
  trendMeasureShape,
  trendDisplayPeriodSchema,
  trendSourceTypeSchema,
} from './trends.ts'

/**
 * Duration string for goal window (e.g., '7d', '2w', '1M').
 * Units: s=seconds, m=minutes, h=hours, d=days, w=weeks, M=months
 */
export const durationStringSchema = z
  .string()
  .regex(/^\d+[smhdwM]$/, 'Duration must be a number followed by a unit (s, m, h, d, w, M)')
  .meta({
    description: 'Duration string (e.g., "7d", "2w", "1M")',
    example: '7d',
    id: 'DurationString',
  })

/** A trend goal's sources: every trend source but the journal. */
export const goalTrendSourceTypeSchema = trendSourceTypeSchema.exclude(['journal']).meta({
  description: "Type of data source for a trend goal. 'tag' is a deprecated alias for 'activity_type'.",
  example: 'activity_type',
  id: 'GoalTrendSourceType',
})

export type GoalTrendSourceType = z.infer<typeof goalTrendSourceTypeSchema>

export type DurationUnit = 'd' | 'h' | 'M' | 'm' | 's' | 'w'

export interface ParsedDuration {
  ms: number
  unit: DurationUnit
  value: number
}

export const parseDuration = (duration: string): ParsedDuration => {
  const match = duration.match(/^(\d+)([smhdwM])$/)
  if (!match) throw new Error(`Invalid duration: ${duration}`)

  const value = parseInt(match[1], 10)
  const unit = match[2] as DurationUnit

  const multipliers: Record<string, number> = {
    M: 30 * 24 * 60 * 60 * 1000, // Approximate month
    d: 24 * 60 * 60 * 1000,
    h: 60 * 60 * 1000,
    m: 60 * 1000,
    s: 1000,
    w: 7 * 24 * 60 * 60 * 1000,
  }

  return { ms: value * multipliers[unit], unit, value }
}

/**
 * Check if a duration unit is calendar-based (days, weeks, months).
 * Calendar-based windows align to day boundaries.
 * Rolling windows (hours, minutes, seconds) use exact time offsets.
 */
export const isCalendarBasedUnit = (unit: DurationUnit): boolean =>
  unit === 'd' || unit === 'w' || unit === 'M'

/** A window further back would start in a year of fewer than four digits, which day keys cannot hold. */
const MAX_WINDOW_MS = 1000 * 365 * 86_400_000

const goalWindowSchema = durationStringSchema.refine(
  // Zod runs this also on a value that is no duration, which parseDuration throws on.
  (window) => !durationStringSchema.safeParse(window).success || parseDuration(window).ms <= MAX_WINDOW_MS,
  { message: 'The window is longer than 1000 years' },
)

const metricGoalObject = z.object({
  goal_type: z.literal('metric').default('metric').meta({ description: 'Goal type discriminant' }),
  id: z.string().uuid().meta({ description: 'Unique identifier for the goal' }),
  max: z.number().positive().optional().meta({ description: 'Maximum target value' }),
  metric: metricTypeSchema.meta({ description: 'Metric to track' }),
  min: z.number().positive().optional().meta({ description: 'Minimum target value' }),
  window: goalWindowSchema.default('7d').meta({ description: 'Rolling window duration' }),
})

export const metricGoalSchema = metricGoalObject
  .refine((data) => data.min !== undefined || data.max !== undefined, {
    message: 'At least one of min or max must be specified',
  })
  .refine((data) => data.min === undefined || data.max === undefined || data.min <= data.max, {
    message: 'Min must be less than or equal to max',
  })
  .meta({ description: 'Metric goal: windowed sum of a predefined metric', id: 'MetricGoal' })

export type MetricGoal = z.infer<typeof metricGoalSchema>

const goalDateSchema = dateOnlySchema.refine((date) => date >= '1900-01-01', {
  message: 'The date must be 1900 or later',
})

export const trendGoalTargetSchema = z
  .object({
    date: goalDateSchema.optional().meta({
      description:
        'The day to arrive (YYYY-MM-DD), after the start date; not together with rate_pct_per_week',
    }),
    rate_pct_per_week: z.number().positive().max(5).optional().meta({
      description:
        'Planned pace as percent of the start value per week, always positive (the direction comes from start and target); not together with date',
    }),
    start_date: goalDateSchema.optional().meta({
      description: "The day the goal starts (YYYY-MM-DD); the server fills in the user's today when left out",
    }),
    start_value: z.number().positive().optional().meta({
      description:
        'The value the goal starts from; when left out the server fills in the trend on start_date, or its first value after it',
    }),
    value: z.number().positive().meta({ description: "The value to reach, in the metric's storage unit" }),
  })
  .refine((data) => data.date === undefined || data.rate_pct_per_week === undefined, {
    message: 'Set a target date or a weekly rate, not both',
  })
  .refine((data) => data.date === undefined || data.start_date === undefined || data.date > data.start_date, {
    message: 'The target date must be after the start date',
    path: ['date'],
  })
  .meta({
    description: 'A value for the trend to reach, optionally by a date or at a weekly rate',
    id: 'TrendGoalTarget',
  })

export type TrendGoalTarget = z.infer<typeof trendGoalTargetSchema>

const trendGoalObject = z.object({
  aggregation: z.enum(['count', 'sum', 'mean']).optional().meta({
    description: 'How to aggregate source data. Defaults to count for activity types and mean for metrics.',
  }),
  display_period: trendDisplayPeriodSchema
    .default('monthly')
    .meta({ description: 'Display period for the trend value' }),
  goal_type: z.literal('trend').meta({ description: 'Goal type discriminant' }),
  half_life_days: halfLifeDaysSchema.default(15).meta({ description: 'EMA half-life in days' }),
  id: z.string().uuid().meta({ description: 'Unique identifier for the goal' }),
  max: z.number().optional().meta({ description: 'Maximum target value' }),
  min: z.number().optional().meta({ description: 'Minimum target value' }),
  pattern: z.string().meta({ description: 'Activity type name, metric name, or category path' }),
  source_type: goalTrendSourceTypeSchema.meta({ description: 'Type of data source for the trend' }),
  target: trendGoalTargetSchema.optional().meta({
    description:
      'A value for the trend of a metric to reach, instead of min/max. Needs source_type metric and aggregation mean (or unset).',
  }),
  ...trendMeasureShape,
})

export const trendGoalSchema = trendGoalObject
  .refine((data) => data.min !== undefined || data.max !== undefined || data.target !== undefined, {
    message: 'At least one of min, max or target must be specified',
  })
  .refine((data) => data.target === undefined || (data.min === undefined && data.max === undefined), {
    message: 'A goal with a target cannot have a min or max',
    path: ['target'],
  })
  .refine(
    (data) =>
      data.target === undefined ||
      (data.source_type === 'metric' &&
        data.measure === undefined &&
        (data.aggregation === undefined || data.aggregation === 'mean')),
    { message: 'A target needs a metric averaged with mean', path: ['target'] },
  )
  .refine((data) => data.min === undefined || data.max === undefined || data.min <= data.max, {
    message: 'Min must be less than or equal to max',
  })
  .meta({
    description:
      'Trend goal: EMA trend value, or the decaying best of a measure, against a min and/or max; or a metric trend on its way to a target value',
    id: 'TrendGoal',
  })

export type TrendGoal = z.infer<typeof trendGoalSchema>

const trendSourceTitle = ({ pattern, source_type }: Pick<TrendGoal, 'pattern' | 'source_type'>): string => {
  if (source_type === 'metric') return getMetricDisplayName(pattern)
  if (source_type === 'productivity_category') return pattern
  return toDisplayName(pattern)
}

export const trendGoalTitle = ({
  filter_value,
  measure,
  pattern_name,
  ...source
}: Pick<TrendGoal, 'filter_value' | 'measure' | 'pattern' | 'source_type'> & {
  pattern_name?: string
}): string => {
  const name = pattern_name ?? trendSourceTitle(source)
  return measure ? measureGoalTitle(measure, filter_value, name) : name
}

export const measureGoalAggregationSchema = z.enum(['max', 'sum']).meta({
  id: 'MeasureGoalAggregation',
  description: 'How the measure is combined over the window: the best session (max) or the total (sum)',
})

export type MeasureGoalAggregation = z.infer<typeof measureGoalAggregationSchema>

const measureGoalObject = z.object({
  activity_type: activityTypeSchema.meta({ description: 'Activity type whose sessions are measured' }),
  aggregation: measureGoalAggregationSchema
    .default('max')
    .meta({ description: 'max for e1rm, max_weight and max_time; sum for volume and set_count' }),
  filter_field: chartFilterFieldSchema.optional().meta({
    description:
      'Item path to filter the items by (sets.exercise), or a muscle-group path (sets.exercise.muscle_group) to sum set_count, volume or total_reps over the exercises that train the muscle group in filter_value, each weighted by its recruitment of the group, as the charts count them',
  }),
  filter_value: z.string().optional().meta({
    description:
      'The item value to keep, e.g. an exercise name, or with a muscle-group path a muscle group key such as chest',
  }),
  goal_type: z.literal('measure').meta({ description: 'Goal type discriminant' }),
  id: z.string().uuid().meta({ description: 'Unique identifier for the goal' }),
  max: z.number().positive().optional().meta({ description: 'Maximum target value' }),
  measure: activityMeasureSchema.meta({ description: 'The list-item measure the goal is on' }),
  min: z.number().positive().optional().meta({ description: 'Minimum target value' }),
  window: goalWindowSchema.default('30d').meta({ description: 'Rolling window duration' }),
})

const withMeasureFilterChecks = <
  T extends z.ZodType<Pick<z.output<typeof measureGoalObject>, 'filter_field' | 'filter_value' | 'measure'>>,
>(
  schema: T,
): T =>
  schema
    .refine((data) => (data.filter_field === undefined) === (data.filter_value === undefined), {
      message: 'filter_field and filter_value must be given together',
      path: ['filter_value'],
    })
    .refine((data) => !muscleGroupFilterWithoutGroup(data.filter_field, data.filter_value), {
      message: MUSCLE_GROUP_FILTER_NEEDS_GROUP,
      path: ['filter_value'],
    })
    .refine((data) => !muscleGroupFilterWithoutSummedMeasure(data.filter_field, data.measure), {
      message: MUSCLE_GROUP_FILTER_NEEDS_SUMMED_MEASURE,
      path: ['measure'],
    })

export const measureGoalSchema = withMeasureFilterChecks(
  measureGoalObject
    .refine((data) => data.min !== undefined || data.max !== undefined, {
      message: 'At least one of min or max must be specified',
    })
    .refine((data) => data.min === undefined || data.max === undefined || data.min <= data.max, {
      message: 'Min must be less than or equal to max',
    }),
).meta({
  description:
    'Measure goal: the best (max) or total (sum) of a list-item measure over the sessions of an activity type in a rolling window, optionally for one item value such as an exercise, or one muscle group',
  id: 'MeasureGoal',
})

export type MeasureGoal = z.infer<typeof measureGoalSchema>

export const goalSchema = z
  .discriminatedUnion('goal_type', [metricGoalSchema, trendGoalSchema, measureGoalSchema])
  .meta({
    id: 'Goal',
  })

export type Goal = z.infer<typeof goalSchema>

const idAndTargets = { id: true, max: true, min: true } as const

const metricGoalPreviewSchema = metricGoalObject
  .omit(idAndTargets)
  .meta({ description: 'A metric goal without its ID and targets', id: 'MetricGoalPreview' })

const trendGoalPreviewSchema = trendGoalObject
  .omit({ ...idAndTargets, target: true })
  .extend({
    pattern: trendGoalObject.shape.pattern.min(1),
  })
  .meta({ description: 'A trend goal without its ID and targets', id: 'TrendGoalPreview' })

const measureGoalPreviewSchema = withMeasureFilterChecks(measureGoalObject.omit(idAndTargets)).meta({
  description: 'A measure goal without its ID and targets',
  id: 'MeasureGoalPreview',
})

export const goalPreviewBodySchema = z
  .discriminatedUnion('goal_type', [
    metricGoalPreviewSchema,
    trendGoalPreviewSchema,
    measureGoalPreviewSchema,
  ])
  .meta({
    description: 'What a goal measures, without its ID and targets: the goal need not be saved',
    id: 'GoalPreviewBody',
  })

export type GoalPreviewBody = z.infer<typeof goalPreviewBodySchema>

export const goalPreviewResponseSchema = baseResponseSchema
  .extend({
    current: z.number().meta({ description: 'The value a goal with this definition would have now' }),
    title: z.string().meta({ description: "The goal's name, as the Goals page and the widget show it" }),
    unit: z.string().meta({
      description:
        "Unit of the value: the metric's storage unit, the measure's unit, or the trend's display unit such as 'per month'",
    }),
  })
  .meta({ id: 'GoalPreviewResponse' })

export type GoalPreviewResponse = z.infer<typeof goalPreviewResponseSchema>

export const goalsSchema = z.array(goalSchema).meta({
  description: 'List of goals',
  id: 'Goals',
})

export type Goals = z.infer<typeof goalsSchema>

/**
 * Default goals based on Huberman/Galpin recommendations.
 */
export const defaultGoals: Goal[] = [
  {
    goal_type: 'metric',
    id: 'a0000001-0000-4000-8000-000000000001',
    metric: 'hr_zone_2_sec',
    min: 9000, // 150 minutes in seconds
    window: '7d',
  },
  {
    goal_type: 'metric',
    id: 'a0000002-0000-4000-8000-000000000002',
    max: 600, // 10 minutes in seconds
    metric: 'hr_zone_5_sec',
    min: 300, // 5 minutes in seconds
    window: '7d',
  },
  {
    goal_type: 'metric',
    id: 'a0000003-0000-4000-8000-000000000003',
    metric: 'steps',
    min: 70000,
    window: '7d',
  },
]

export const metricGoalProgressSchema = z
  .object({
    current: z.number().meta({ description: 'Current value within the window' }),
    goal_type: z.literal('metric').default('metric').meta({ description: 'Goal type discriminant' }),
    id: z.string().uuid().meta({ description: 'Goal ID' }),
    losing_tomorrow: z
      .number()
      .meta({ description: 'Value that will drop off when oldest period exits window' }),
    max: z.number().positive().optional(),
    metric: metricTypeSchema,
    min: z.number().positive().optional(),
    unit: z.string().meta({ description: 'Storage unit for the metric' }),
    window: durationStringSchema,
  })
  .meta({ description: 'Progress for a metric goal', id: 'MetricGoalProgress' })

export type MetricGoalProgress = z.infer<typeof metricGoalProgressSchema>

export const trendGoalTargetStatusSchema = z
  .enum(['no_data', 'reached', 'not_enough_data', 'not_approaching', 'projected'])
  .meta({
    description:
      'no_data: the trend has no value; reached: at or past the target; not_enough_data: less than 14 days of trend; not_approaching: flat, moving away, or more than ten years off at the current pace; projected: see projection',
    id: 'TrendGoalTargetStatus',
  })

export type TrendGoalTargetStatus = z.infer<typeof trendGoalTargetStatusSchema>

export const trendGoalTargetNoteSchema = z
  .object({
    code: z.enum(['plan_rate', 'pace', 'far_target', 'low_bmi']).meta({
      description:
        'plan_rate / pace: the pace the plan needs, or the actual pace, is above 0.5 (info), 1 (warning) or 1.5 (strong) percent of body weight per week; far_target: the target is more than 30 percent or 50 kg from the start; low_bmi: the target is below a BMI of 18.5',
    }),
    level: z.enum(['info', 'warning', 'strong']),
  })
  .meta({ description: 'A health note on a weight target goal', id: 'TrendGoalTargetNote' })

export type TrendGoalTargetNote = z.infer<typeof trendGoalTargetNoteSchema>

export const trendGoalTargetProjectionSchema = z
  .object({
    earliest: z.string().meta({ description: 'The earliest arrival day (YYYY-MM-DD)' }),
    expected: z
      .string()
      .meta({ description: 'The arrival day at the pace of the last 28 days (YYYY-MM-DD)' }),
    latest: z.string().optional().meta({
      description: 'The latest arrival day (YYYY-MM-DD); absent when one of the paces never arrives',
    }),
  })
  .meta({
    description: 'Arrival days when the trend goes on at its pace of the last 14, 28 and 42 days',
    id: 'TrendGoalTargetProjection',
  })

export type TrendGoalTargetProjection = z.infer<typeof trendGoalTargetProjectionSchema>

export const trendGoalTargetPlanSchema = z
  .object({
    ahead_by: z.number().meta({
      description: 'How much closer to the target the trend is than planned for today; negative when behind',
    }),
    date: z.string().meta({ description: 'The planned arrival day (YYYY-MM-DD)' }),
    rate_pct_per_week: z
      .number()
      .meta({ description: 'Planned pace in percent of the start value per week, never negative' }),
    rate_per_week: z.number().meta({ description: 'Planned change per week, negative when going down' }),
    required_pct_per_week: z.number().optional().meta({
      description: 'required_per_week in percent of the current trend, never negative',
    }),
    required_per_week: z.number().optional().meta({
      description:
        'Change per week needed from today to arrive on the planned day, negative when going down; absent once reached or when that day is not ahead',
    }),
    value_today: z.number().meta({ description: "The plan's value today" }),
  })
  .meta({
    description: 'The straight line from start to target, for a goal with a date or a weekly rate',
    id: 'TrendGoalTargetPlan',
  })

export type TrendGoalTargetPlan = z.infer<typeof trendGoalTargetPlanSchema>

export const trendGoalTargetProgressSchema = z
  .object({
    date: z.string().optional().meta({ description: "The goal's target date (YYYY-MM-DD)" }),
    notes: z.array(trendGoalTargetNoteSchema).meta({ description: 'Health notes, for weight goals only' }),
    pace_pct_per_week: z
      .number()
      .optional()
      .meta({ description: 'pace_per_week in percent of the current trend, negative when going down' }),
    pace_per_week: z.number().optional().meta({
      description: "The trend's change per week over the last 28 days, negative when going down",
    }),
    plan: trendGoalTargetPlanSchema.optional(),
    progress: z
      .number()
      .min(0)
      .max(1)
      .optional()
      .meta({ description: 'Share of the way from start to target, 0 to 1' }),
    projection: trendGoalTargetProjectionSchema
      .optional()
      .meta({ description: 'Only when status is projected' }),
    rate_pct_per_week: z
      .number()
      .optional()
      .meta({ description: "The goal's planned pace in percent of the start value per week" }),
    remaining: z.number().optional().meta({ description: 'Distance left to the target, 0 when reached' }),
    start_date: z.string().optional().meta({ description: 'The day the goal starts (YYYY-MM-DD)' }),
    start_value: z.number().optional().meta({ description: 'The value the goal starts from' }),
    status: trendGoalTargetStatusSchema,
    value: z.number().meta({ description: 'The value to reach' }),
  })
  .meta({ description: "A target goal's progress and projection", id: 'TrendGoalTargetProgress' })

export type TrendGoalTargetProgress = z.infer<typeof trendGoalTargetProgressSchema>

export const trendGoalProgressSchema = z
  .object({
    current: z
      .number()
      .meta({ description: 'Current trend value: the EMA, or the decaying best of a measure' }),
    display_period: trendDisplayPeriodSchema.meta({ description: 'Display period for the value' }),
    display_unit: z.string().meta({ description: 'Human-readable unit (e.g., "per month")' }),
    goal_type: z.literal('trend').meta({ description: 'Goal type discriminant' }),
    id: z.string().uuid().meta({ description: 'Goal ID' }),
    max: z.number().optional(),
    min: z.number().optional(),
    pattern: z.string().meta({ description: 'Source pattern name' }),
    pattern_name: z.string().meta({ description: "The activity type's or metric's display name" }),
    source_type: goalTrendSourceTypeSchema,
    target: trendGoalTargetProgressSchema
      .optional()
      .meta({ description: 'Only for a goal with a target, which then has no min or max' }),
    ...trendMeasureShape,
  })
  .meta({ description: 'Progress for a trend goal', id: 'TrendGoalProgress' })

export type TrendGoalProgress = z.infer<typeof trendGoalProgressSchema>

export const measureGoalProgressSchema = z
  .object({
    activity_type: activityTypeSchema,
    activity_type_name: z.string().meta({ description: "The activity type's display name" }),
    aggregation: measureGoalAggregationSchema,
    current: z
      .number()
      .meta({ description: 'Current value within the window (0 when no session has the measure)' }),
    filter_field: z.string().optional().meta({
      description:
        "The goal's filter path: an item path, or a muscle-group path whose filter_value is a muscle group key",
    }),
    filter_value: z
      .string()
      .optional()
      .meta({ description: 'The item value the goal is on, e.g. an exercise' }),
    goal_type: z.literal('measure').meta({ description: 'Goal type discriminant' }),
    id: z.string().uuid().meta({ description: 'Goal ID' }),
    losing_tomorrow: z.number().meta({
      description:
        "What drops off when the oldest day leaves the window: the day's total for sum, or how far the best falls when it is only on that day for max",
    }),
    max: z.number().positive().optional(),
    measure: activityMeasureSchema,
    min: z.number().positive().optional(),
    unit: z.string().meta({ description: 'Unit of the measure (kg, s, or empty for a count)' }),
    window: durationStringSchema,
  })
  .meta({ description: 'Progress for a measure goal', id: 'MeasureGoalProgress' })

export type MeasureGoalProgress = z.infer<typeof measureGoalProgressSchema>

export const goalProgressSchema = z
  .discriminatedUnion('goal_type', [
    metricGoalProgressSchema,
    trendGoalProgressSchema,
    measureGoalProgressSchema,
  ])
  .meta({ id: 'GoalProgress' })

export type GoalProgress = z.infer<typeof goalProgressSchema>

export const goalsProgressResponseSchema = baseResponseSchema
  .extend({
    goals: z.array(goalProgressSchema).meta({ description: 'Progress for all goals' }),
  })
  .meta({ id: 'GoalsProgressResponse' })

export type GoalsProgressResponse = z.infer<typeof goalsProgressResponseSchema>

export const goalStreakStateSchema = z.enum(['open', 'locked', 'on_target']).meta({
  description:
    'open: on target yesterday, short today; locked: on target today and the value cannot fall before the day ends; on_target: on target today, but the day still counts only once it is over',
  id: 'GoalStreakState',
})

export type GoalStreakState = z.infer<typeof goalStreakStateSchema>

/** Flat structure — no discriminated union, so simple Kotlin data classes work. */
export const widgetGoalProgressSchema = z
  .object({
    current: z.number().meta({ description: 'Current progress value' }),
    id: z.string().uuid().meta({ description: 'Goal ID' }),
    losing_tomorrow: z.number().meta({ description: 'Value dropping off tomorrow (0 for trend goals)' }),
    max: z.number().optional(),
    min: z.number().optional(),
    projected_earliest: z.string().optional().meta({
      description: 'Target goals only: the earliest projected arrival day (YYYY-MM-DD)',
    }),
    projected_latest: z.string().optional().meta({
      description: 'Target goals only: the latest projected arrival day (YYYY-MM-DD); absent when open-ended',
    }),
    streak_days: z.number().int().min(1).optional().meta({
      description: 'The streak length to show: for open, the day today would make; absent when no streak',
    }),
    streak_needed_today: z
      .number()
      .optional()
      .meta({ description: 'open only: how much more today needs, in `unit`' }),
    streak_state: goalStreakStateSchema.optional(),
    target_progress: z.number().min(0).max(1).optional().meta({
      description: 'Target goals only: share of the way from start to target, 0 to 1',
    }),
    target_status: trendGoalTargetStatusSchema.optional().meta({
      description: 'Target goals only: whether the trend has arrived, is projected to, or has no data',
    }),
    target_value: z.number().optional().meta({ description: 'Target goals only: the value to reach' }),
    title: z.string().meta({ description: 'Display title for the goal' }),
    unit: z.string().meta({ description: 'Display unit (e.g., "min", "count", "per month")' }),
  })
  .meta({ description: 'Flat goal progress for widgets', id: 'WidgetGoalProgress' })

export type WidgetGoalProgress = z.infer<typeof widgetGoalProgressSchema>

export const widgetGoalsProgressResponseSchema = baseResponseSchema
  .extend({
    goals: z.array(widgetGoalProgressSchema).meta({ description: 'Flat progress for all goals' }),
  })
  .meta({ id: 'WidgetGoalsProgressResponse' })

export type WidgetGoalsProgressResponse = z.infer<typeof widgetGoalsProgressResponseSchema>

export const goalHistoryBucketSchema = z
  .enum(['day', 'month'])
  .meta({ description: 'History granularity: one entry per day, or per month', id: 'GoalHistoryBucket' })

export type GoalHistoryBucket = z.infer<typeof goalHistoryBucketSchema>

export const goalHistoryQuerySchema = z
  .object({
    bucket: goalHistoryBucketSchema.default('day'),
    lookback_days: z.coerce
      .number()
      .int()
      .min(1)
      .max(730)
      .default(30)
      .meta({ description: 'Completed days before today to include (today is always included as partial)' }),
  })
  .meta({ description: 'Query for a goal history', id: 'GoalHistoryQuery' })

export type GoalHistoryQuery = z.infer<typeof goalHistoryQuerySchema>

export const goalViews = ['progress', 'streaks', 'history', 'preview'] as const

export type GoalView = (typeof goalViews)[number]

export const getGoalsToolSchema = z
  .object({
    bucket: goalHistoryBucketSchema.optional().meta({
      description: 'Only for history: one entry per day (default) or per month',
    }),
    goal: goalPreviewBodySchema.optional().meta({
      description: 'Only for preview, which needs it: what the goal would measure, without ID, min and max',
    }),
    id: z.string().uuid().optional().meta({
      description: 'Only for history, which needs it: the goal ID, from the progress view',
    }),
    lookback_days: goalHistoryQuerySchema.shape.lookback_days.unwrap().optional().meta({
      description:
        'Only for history: completed days before today to include (1 to 730, default 30). Today is always included as partial',
    }),
    view: z.enum(goalViews).optional().meta({
      description:
        'progress (default): every goal now; streaks: days in a row on target; history: one goal per past day or month; preview: the current value of a goal that is not saved',
    }),
  })
  .meta({ description: 'Input for reading goals over MCP', id: 'GetGoalsToolInput' })

export const goalDayStatusSchema = z.enum(['below', 'met', 'over']).meta({
  description: 'over when above max, met when at or above min (or no min), else below',
  id: 'GoalDayStatus',
})

export type GoalDayStatus = z.infer<typeof goalDayStatusSchema>

export const goalHistoryDaySchema = z
  .object({
    contribution: z.number().optional().meta({ description: "The day's own sum (metric goals only)" }),
    date: z
      .string()
      .meta({ description: "Day in YYYY-MM-DD, in the user's device timezone (UTC when unset)" }),
    partial: z.boolean().meta({ description: 'True for today: the day is not over' }),
    status: goalDayStatusSchema,
    value: z.number().meta({ description: 'Goal value at the end of the day (rolling window sum or EMA)' }),
  })
  .meta({ description: "A goal's value and status on one day", id: 'GoalHistoryDay' })

export type GoalHistoryDay = z.infer<typeof goalHistoryDaySchema>

const dayCountsShape = {
  days_below: z.number().int().meta({ description: 'Completed days below target' }),
  days_met: z.number().int().meta({ description: 'Completed days on target' }),
  days_over: z.number().int().meta({ description: 'Completed days over target' }),
  days_total: z.number().int().meta({ description: 'Completed days counted' }),
}

export const goalHistoryMonthSchema = z
  .object({
    ...dayCountsShape,
    month: z
      .string()
      .meta({ description: "Month in YYYY-MM, in the user's device timezone (UTC when unset)" }),
    partial: z.boolean().meta({ description: 'True for the month containing today' }),
  })
  .meta({ description: 'Counts of completed days per status in one month', id: 'GoalHistoryMonth' })

export type GoalHistoryMonth = z.infer<typeof goalHistoryMonthSchema>

export const goalLongestStreakSchema = z
  .object({
    days: z.number().int().min(1).meta({ description: 'Completed days in a row on target' }),
    end_date: z.string().meta({ description: "The run's last day, YYYY-MM-DD" }),
  })
  .meta({ description: 'A run of completed on-target days', id: 'GoalLongestStreak' })

export type GoalLongestStreak = z.infer<typeof goalLongestStreakSchema>

export const goalHistorySummarySchema = z
  .object({
    ...dayCountsShape,
    longest_streak: goalLongestStreakSchema.optional().meta({
      description:
        "The longest run of completed on-target days in the range, the most recent when tied; days before the goal's first data do not count; absent when no such day was on target",
    }),
  })
  .meta({ description: 'Counts of completed days per status over the whole range', id: 'GoalHistorySummary' })

export type GoalHistorySummary = z.infer<typeof goalHistorySummarySchema>

export const goalHistoryPlanSchema = z
  .object({
    date: z.string().meta({ description: 'The planned arrival day (YYYY-MM-DD)' }),
    start_date: z.string().meta({ description: "The plan's first day (YYYY-MM-DD)" }),
    start_value: z.number(),
    value: z.number().meta({ description: 'The value to reach' }),
  })
  .meta({ description: "The straight line of a target goal's plan", id: 'GoalHistoryPlan' })

export type GoalHistoryPlan = z.infer<typeof goalHistoryPlanSchema>

export const goalHistoryResponseSchema = baseResponseSchema
  .extend({
    bucket: goalHistoryBucketSchema,
    days: z.array(goalHistoryDaySchema).optional().meta({ description: 'Per-day history (bucket=day)' }),
    goal: goalSchema,
    max: z.number().optional().meta({
      description: 'Maximum target every day is judged against; the target value when going down to it',
    }),
    min: z.number().optional().meta({
      description: 'Minimum target every day is judged against; the target value when going up to it',
    }),
    months: z
      .array(goalHistoryMonthSchema)
      .optional()
      .meta({ description: 'Per-month day counts (bucket=month)' }),
    plan: goalHistoryPlanSchema
      .optional()
      .meta({ description: 'Only for a target goal with a date or a weekly rate' }),
    summary: goalHistorySummarySchema,
    unit: z.string().meta({ description: 'Metric storage unit, or the trend display unit' }),
  })
  .meta({
    description:
      "A goal's value per past day, or per month as counts of on-target days; today is partial and not counted",
    id: 'GoalHistoryResponse',
  })

export type GoalHistoryResponse = z.infer<typeof goalHistoryResponseSchema>

export const goalStreakSchema = z
  .object({
    days: z
      .number()
      .int()
      .min(1)
      .meta({ description: 'The streak length to show: for open, the day today would make' }),
    needed_today: z.number().optional().meta({
      description:
        'open only: how much more today needs to stay on target (min minus current), for metric goals and sum measure goals with a calendar window',
    }),
    needed_tomorrow: z.number().optional().meta({
      description:
        'locked only: how far short tomorrow starts once the oldest day leaves the window, 0 when tomorrow is covered too',
    }),
    state: goalStreakStateSchema,
  })
  .meta({ description: "A goal's current streak of days on target", id: 'GoalStreak' })

export type GoalStreak = z.infer<typeof goalStreakSchema>

export const goalStreakEntrySchema = z
  .object({
    completed_days: z.number().int().min(0).meta({
      description:
        "Finished days in a row on target, ending yesterday; days before the goal's first data do not count",
    }),
    id: z.string().uuid().meta({ description: 'Goal ID' }),
    streak: goalStreakSchema.optional().meta({ description: 'Absent when the goal has no streak to show' }),
  })
  .meta({ description: "A goal's streak", id: 'GoalStreakEntry' })

export type GoalStreakEntry = z.infer<typeof goalStreakEntrySchema>

export const goalStreaksResponseSchema = baseResponseSchema
  .extend({
    streaks: z.array(goalStreakEntrySchema).meta({ description: 'Streaks for all goals, in goal order' }),
  })
  .meta({ id: 'GoalStreaksResponse' })

export type GoalStreaksResponse = z.infer<typeof goalStreaksResponseSchema>

export const goalStatus = (value: number, min?: number, max?: number): GoalDayStatus => {
  if (max !== undefined && value > max) return 'over'
  if (min === undefined || value >= min) return 'met'
  return 'below'
}

/** On the way down the target is a maximum, on the way up a minimum. */
export const targetBounds = (value: number, startValue: number): { max?: number; min?: number } =>
  startValue > value ? { max: value } : { min: value }

/**
 * What the current value is judged against. A target stays out of the progress's own `min` and `max`, since
 * a goal over its `max` raises a notification.
 */
export const goalBounds = (progress: GoalProgress): { max?: number; min?: number } =>
  progress.goal_type === 'trend' && progress.target
    ? targetBounds(progress.target.value, progress.target.start_value ?? progress.current)
    : { max: progress.max, min: progress.min }

const calendarWindow = (progress: GoalProgress): boolean =>
  progress.goal_type !== 'trend' && isCalendarBasedUnit(parseDuration(progress.window).unit)

/** Only while the target is reached: the days on the way there are no streak. */
const targetStreak = (progress: TrendGoalProgress, completedDays: number): GoalStreak | undefined => {
  const { max, min } = goalBounds(progress)
  const reached = progress.target?.status !== 'no_data' && goalStatus(progress.current, min, max) === 'met'
  return reached && completedDays > 0 ? { days: completedDays, state: 'on_target' } : undefined
}

const boundsStreak = (progress: GoalProgress, completedDays: number): GoalStreak | undefined => {
  const status = goalStatus(progress.current, progress.min, progress.max)
  if (status === 'over') return undefined
  if (status === 'met') {
    const { min } = progress
    if (
      progress.goal_type !== 'trend' &&
      min !== undefined &&
      progress.max === undefined &&
      calendarWindow(progress)
    ) {
      return {
        days: completedDays + 1,
        needed_tomorrow: Math.max(0, min - (progress.current - progress.losing_tomorrow)),
        state: 'locked',
      }
    }
    return completedDays > 0 ? { days: completedDays, state: 'on_target' } : undefined
  }
  if (completedDays === 0) return undefined
  const additive =
    progress.goal_type === 'metric' || (progress.goal_type === 'measure' && progress.aggregation === 'sum')
  return {
    days: completedDays + 1,
    ...(additive && calendarWindow(progress) && progress.min !== undefined
      ? { needed_today: progress.min - progress.current }
      : {}),
    state: 'open',
  }
}

/**
 * A goal's streak from its live progress and its finished on-target days ending yesterday. A goal
 * whose value can only grow during the day (a min, no max, a calendar window) is locked once met;
 * any other goal met today counts today only when the day is over. A target goal has a streak only while
 * its target is reached.
 */
export const goalStreak = (progress: GoalProgress, completedDays: number): GoalStreak | undefined =>
  progress.goal_type === 'trend' && progress.target
    ? targetStreak(progress, completedDays)
    : boundsStreak(progress, completedDays)
