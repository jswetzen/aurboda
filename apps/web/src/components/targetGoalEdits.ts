import { defaultTrendHalfLifeDays, type Goal, type TrendGoal, type TrendGoalTarget } from '@aurboda/api-spec'

/** A target being typed: the value may still be missing. */
export type TargetDraft = Omit<TrendGoalTarget, 'value'> & { value?: number }

export type TargetGoalDraft = Omit<TrendGoal, 'target'> & { target: TargetDraft }

/** A goal in the form: a stored one, or a target goal without its value. */
export type GoalDraft = Goal | TargetGoalDraft

export type PaceMode = 'none' | 'date' | 'rate'

export const isTargetGoal = (goal: GoalDraft): goal is TargetGoalDraft =>
  goal.goal_type === 'trend' && goal.target !== undefined

export const newWeightGoal = (id: string): TargetGoalDraft => ({
  aggregation: 'mean',
  display_period: 'daily',
  goal_type: 'trend',
  half_life_days: defaultTrendHalfLifeDays({ pattern: 'weight', source_type: 'metric' }),
  id,
  pattern: 'weight',
  source_type: 'metric',
  target: {},
})

const parseNumber = (raw: string): number | undefined => {
  const value = parseFloat(raw)
  return Number.isNaN(value) ? undefined : value
}

/** The target with `changes`, where undefined takes a field away. */
const edited = (goal: TargetGoalDraft, changes: Partial<TargetDraft>): TargetGoalDraft => ({
  ...goal,
  target: Object.fromEntries(
    Object.entries({ ...goal.target, ...changes }).filter(([, value]) => value !== undefined),
  ),
})

export const setTargetValue = (goal: TargetGoalDraft, raw: string): TargetGoalDraft =>
  edited(goal, { value: parseNumber(raw) })

export const setTargetDate = (goal: TargetGoalDraft, raw: string): TargetGoalDraft =>
  edited(goal, { date: raw || undefined, rate_pct_per_week: undefined })

export const setTargetRate = (goal: TargetGoalDraft, raw: string): TargetGoalDraft =>
  edited(goal, { date: undefined, rate_pct_per_week: parseNumber(raw) })

export const clearPace = (goal: TargetGoalDraft): TargetGoalDraft =>
  edited(goal, { date: undefined, rate_pct_per_week: undefined })

/** The start value belongs to the old day, so the server reads it again from the trend. */
export const setStartDate = (goal: TargetGoalDraft, raw: string): TargetGoalDraft =>
  edited(goal, { start_date: raw || undefined, start_value: undefined })

export const setStartValue = (goal: TargetGoalDraft, raw: string): TargetGoalDraft =>
  edited(goal, { start_value: parseNumber(raw) })

/** The goal with the start the server filled in for it, when it was saved without one. */
export const withSavedStart = <T extends GoalDraft>(goal: T, saved: Goal[]): T => {
  if (!isTargetGoal(goal) || goal.target.start_value !== undefined) return goal
  const stored = saved.find((g) => g.id === goal.id)
  if (!stored || !isTargetGoal(stored)) return goal
  const { start_date, start_value } = stored.target
  return { ...goal, target: { ...goal.target, start_date, start_value } }
}

/** The pace the target has, or `chosen` while its field is still empty. */
export const paceMode = ({ date, rate_pct_per_week }: TargetDraft, chosen: PaceMode): PaceMode => {
  if (date !== undefined) return 'date'
  return rate_pct_per_week !== undefined ? 'rate' : chosen
}

export const validateTarget = (
  { date, rate_pct_per_week: rate, start_date, start_value, value }: TargetDraft,
  todayKey: string,
): string | null => {
  if (value === undefined) return 'A target is required'
  if (value <= 0) return 'Target must be positive'
  if (start_value !== undefined && start_value <= 0) return 'Start must be positive'
  if (rate !== undefined && (rate <= 0 || rate > 5)) return 'Weekly rate must be above 0 and at most 5%'
  if (date !== undefined && date <= (start_date ?? todayKey)) {
    return 'The target date must be after the start date'
  }
  return null
}
