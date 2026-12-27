import type { Goal, TrendGoal, TrendGoalTarget } from '@aurboda/api-spec'

import { getGoals } from '../db/index.ts'
import { getCustomMetrics } from './custom-metrics.ts'
import { dayKey } from './day-keys.ts'
import { firstValueFrom, lookbackDaysTo } from './goal-target.ts'
import { round2 } from './muscle-group-measures.ts'
import { getTrend } from './trends.ts'

export type TargetGoal = TrendGoal & { target: TrendGoalTarget }

export interface TargetStartDeps {
  /** The user's today, `YYYY-MM-DD`. */
  today: string
  /** The goal's trend on the day, or its first value after it. */
  trendAt: (goal: TargetGoal, day: string) => Promise<number | undefined>
}

const isTargetGoal = (goal: Goal): goal is TargetGoal =>
  goal.goal_type === 'trend' && goal.target !== undefined

const withTargetStart = async (
  goal: TargetGoal,
  stored: Goal[],
  { today, trendAt }: TargetStartDeps,
): Promise<TargetGoal> => {
  const { target } = goal
  const same = stored.filter(isTargetGoal).find((s) => s.id === goal.id && s.pattern === goal.pattern)?.target
  const start_date = target.start_date ?? same?.start_date ?? today
  const kept = target.start_value ?? (target.start_date === undefined ? same?.start_value : undefined)
  const read = kept === undefined ? await trendAt(goal, start_date) : undefined
  const start_value = kept ?? (read === undefined ? undefined : round2(read))
  return {
    ...goal,
    target: { ...target, start_date, ...(start_value === undefined ? {} : { start_value }) },
  }
}

/** The goals with the start each target goal left out: the stored one, else today and the trend there. */
export const withTargetStarts = (goals: Goal[], stored: Goal[], deps: TargetStartDeps): Promise<Goal[]> =>
  Promise.all(goals.map((goal) => (isTargetGoal(goal) ? withTargetStart(goal, stored, deps) : goal)))

/** Why a target goal cannot be saved once its start is filled in: the schema cannot see a start left out. */
export const targetDateError = (goals: Goal[]): string | undefined =>
  goals.some(
    (goal) =>
      isTargetGoal(goal) &&
      goal.target.date !== undefined &&
      goal.target.start_date !== undefined &&
      goal.target.date <= goal.target.start_date,
  )
    ? 'The target date must be after the start date'
    : undefined

export const goalsWithTargetStarts = async (
  user: string,
  goals: Goal[],
  getTimezone: () => Promise<string>,
): Promise<Goal[]> => {
  if (!goals.some(isTargetGoal)) return goals
  const [stored, tz, custom_metrics] = await Promise.all([
    getGoals(user),
    getTimezone(),
    getCustomMetrics(user),
  ])
  const today = dayKey(new Date(), tz)
  const trendAt = async ({ target: _target, ...goal }: TargetGoal, day: string) => {
    const { history } = await getTrend(user, {
      aggregation: goal.aggregation,
      custom_metrics,
      display_period: goal.display_period,
      half_life_days: goal.half_life_days,
      lookback_days: lookbackDaysTo(day, today),
      pattern: goal.pattern,
      source_type: goal.source_type,
      tz,
    })
    return firstValueFrom(history, day)
  }
  return withTargetStarts(goals, stored, { today, trendAt })
}
