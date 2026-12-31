import type { TrendGoalProgress, TrendGoalTargetProgress } from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { goalFormat } from './goalFormat'
import { distanceText, formatTargetValue, noteText, planText, projectionText } from './targetGoalText'

interface TargetGoalProgressProps {
  goal: TrendGoalProgress
  target: TrendGoalTargetProgress
  compact?: boolean
  /** The goal's streak line, when it has one. */
  streak?: ComponentChildren
}

export function TargetGoalProgress({ goal, target, compact, streak }: TargetGoalProgressProps) {
  const unit = goal.display_unit
  const plan = planText(target, unit)

  return (
    <div class="goal-progress">
      <div class="goal-header">
        <span class="goal-label">{goalFormat(goal).label}</span>
        <span class="goal-value">
          {target.status === 'no_data' ? '–' : formatTargetValue(goal.current, unit)}
        </span>
      </div>

      <div class="progress-container">
        <div
          class={`progress-bar ${target.status === 'reached' ? 'met' : 'neutral'}`}
          style={{ width: `${(target.progress ?? 0) * 100}%` }}
        />
      </div>

      {!compact && (
        <div class="goal-targets">
          <span class="target-label">{distanceText(target, unit)}</span>
          {streak}
        </div>
      )}
      <div class="goal-target-line">{projectionText(target)}</div>
      {!compact && (
        <>
          {plan && <div class="goal-target-line">{plan}</div>}
          {target.notes.map((note) => (
            <div key={note.code} class={`goal-target-note ${note.level}`}>
              {noteText(note)}
            </div>
          ))}
          {(goal.pattern === 'weight' || goal.pattern === 'body_fat') && (
            <div class="goal-target-disclaimer">Trend estimate from your own data, not medical advice.</div>
          )}
        </>
      )}
    </div>
  )
}
