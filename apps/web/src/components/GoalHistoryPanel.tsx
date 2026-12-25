import type { GoalHistoryResponse } from '@aurboda/api-spec'

import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'preact/hooks'

import { fetchGoalHistory, type Goal } from '../state/api'
import { localDateKey } from '../utils/chart-range'
import { GoalHistoryChart, type GoalHistoryChartMode } from './charts/GoalHistoryChart'
import {
  type GoalHistoryRange,
  goalHistoryRangeLabels,
  goalHistoryRanges,
  rangeToQuery,
  summaryText,
} from './goal-history-range'
import { goalValueFormat } from './goalFormat'
import { streakSummaryText } from './goalStreak'
import { goalBestQuery } from './GoalStreakBar'
import { useGoalStreaks } from './useGoalStreaks'

interface GoalHistoryPanelProps {
  goal: Goal
  range: GoalHistoryRange
  onRangeChange: (range: GoalHistoryRange) => void
}

const chartMode = (data: GoalHistoryResponse): GoalHistoryChartMode => {
  if (data.bucket === 'month') return 'months'
  return data.goal.goal_type === 'trend' ? 'line' : 'bars'
}

const useStreakSummary = (goalId: string): string | null => {
  const { data: streaks } = useGoalStreaks()
  const { data: bestData } = useQuery(goalBestQuery(goalId))
  const entry = streaks?.find((s) => s.id === goalId)
  if (!entry && !bestData) return null
  const current = entry?.streak?.state === 'locked' ? entry.streak.days : (entry?.completed_days ?? 0)
  return streakSummaryText(current, bestData?.summary.longest_streak, localDateKey(new Date()))
}

/** The day counts and the streak; a target goal has none to tell until a day is at the target. */
function HistorySummary({ data, isTarget }: { data: GoalHistoryResponse; isTarget: boolean }) {
  const streakText = useStreakSummary(data.goal.id)
  const today = data.days?.find((d) => d.partial)
  if (isTarget && today?.status !== 'met' && data.summary.days_met === 0) return null
  return (
    <>
      <p class="goal-history-summary">{summaryText(data.summary, data.bucket, today?.status, isTarget)}</p>
      {streakText && <p class="goal-history-streak">{streakText}</p>}
    </>
  )
}

const footnote = (data: GoalHistoryResponse, isTarget: boolean): string => {
  if (isTarget) {
    return `Each point is the trend at the end of that day in your device timezone (UTC when unset). The green dashed line is the target${data.plan ? ', the grey one your plan' : ''}.`
  }
  const lead =
    data.bucket === 'month'
      ? 'Bars show the days on target each month, out of the days counted.'
      : 'Each day shows the goal value at the end of that day in your device timezone (UTC when unset).'
  return `${lead} Today is not counted yet. Every day is judged against the current target.`
}

export function GoalHistoryPanel({ goal, range, onRangeChange }: GoalHistoryPanelProps) {
  const isTarget = goal.goal_type === 'trend' && goal.target !== undefined
  const { data, isError, isLoading } = useQuery({
    queryFn: () => fetchGoalHistory(goal.id, rangeToQuery(range, isTarget)),
    queryKey: ['goalHistory', goal.id, range],
    staleTime: 5 * 60_000,
  })

  const unit = data?.unit
  const format = useMemo(() => goalValueFormat(goal, unit), [goal, unit])

  return (
    <div class="goal-history-panel">
      <div class="range-toggle" role="group" aria-label="History range">
        {goalHistoryRanges.map((r) => (
          <button key={r} type="button" aria-pressed={r === range} onClick={() => onRangeChange(r)}>
            {goalHistoryRangeLabels[r]}
          </button>
        ))}
      </div>

      {isLoading && <p class="goal-history-status">Loading history…</p>}
      {isError && <p class="goal-history-status error">Could not load history.</p>}

      {data && (
        <>
          <HistorySummary data={data} isTarget={isTarget} />
          <GoalHistoryChart
            days={data.days}
            months={data.months}
            min={data.min}
            max={data.max}
            mode={chartMode(data)}
            isTarget={isTarget}
            plan={data.plan}
            formatValue={format}
          />
          <p class="goal-history-footnote">{footnote(data, isTarget)}</p>
        </>
      )}
    </div>
  )
}
