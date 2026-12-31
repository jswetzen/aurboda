import { useId, useState } from 'preact/hooks'

import { MetricPicker } from './MetricPicker'
import {
  clearPace,
  type PaceMode,
  paceMode,
  setStartDate,
  setStartValue,
  setTargetDate,
  setTargetHalfLife,
  setTargetMetric,
  setTargetRate,
  setTargetValue,
  type TargetGoalDraft,
} from './targetGoalEdits'
import { perWeekText } from './targetGoalText'
import { HalfLifeField } from './TrendGoalFields'
import { type GoalPreview, useGoalPreview } from './useGoalPreview'

interface TargetGoalFieldsProps {
  goal: TargetGoalDraft
  showErrors: boolean
  onEdit: (edit: (goal: TargetGoalDraft) => TargetGoalDraft) => void
  onBlur: () => void
}

const inputValue = (e: Event): string => (e.target as HTMLInputElement).value

/** What the typed percentage comes to, from the start value or else the trend now. */
const rateHint = ({ target }: TargetGoalDraft, preview: GoalPreview): string | undefined => {
  if (preview.status !== 'ready' || target.rate_pct_per_week === undefined) return undefined
  const start = target.start_value ?? preview.current
  return start > 0
    ? `This weekly rate is about ${perWeekText((target.rate_pct_per_week / 100) * start, preview.unit)}`
    : undefined
}

export function TargetGoalFields({ goal, showErrors, onEdit, onBlur }: TargetGoalFieldsProps) {
  const [chosenPace, setChosenPace] = useState<PaceMode>(() => paceMode(goal.target, 'none'))
  const { target } = goal
  const pace = paceMode(target, chosenPace)
  const metricId = useId()
  const preview = useGoalPreview(goal)
  const stored = preview.status === 'ready' ? preview.unit : ''
  const unit = stored === 'percent' ? '%' : stored
  const hint = rateHint(goal, preview)

  const changePace = (mode: PaceMode) => {
    setChosenPace(mode)
    onEdit(clearPace)
  }

  return (
    <>
      <div class="goal-field metric-field">
        <label for={metricId}>Metric</label>
        <MetricPicker
          id={metricId}
          value={goal.pattern}
          onChange={(name) => onEdit((g) => setTargetMetric(g, name))}
        />
      </div>
      <HalfLifeField goal={goal} onChange={(days) => onEdit((g) => setTargetHalfLife(g, days))} />

      <div class={`goal-field target-field ${showErrors && target.value === undefined ? 'field-error' : ''}`}>
        <label>Reach</label>
        <div class="input-with-unit">
          <input
            type="number"
            step="any"
            aria-label="Target"
            value={target.value ?? ''}
            onInput={(e) => onEdit((g) => setTargetValue(g, inputValue(e)))}
            onBlur={onBlur}
            placeholder="-"
          />
          <span class="unit">{unit}</span>
        </div>
      </div>

      <div class="goal-field target-field">
        <label>Pace</label>
        <select
          aria-label="Pace"
          value={pace}
          onChange={(e) => changePace((e.target as HTMLSelectElement).value as PaceMode)}
        >
          <option value="none">No date</option>
          <option value="date">By date</option>
          <option value="rate">By weekly rate</option>
        </select>
      </div>

      {pace === 'date' && (
        <div class="goal-field target-field">
          <label>Date</label>
          <input
            type="date"
            aria-label="Target date"
            value={target.date ?? ''}
            onInput={(e) => onEdit((g) => setTargetDate(g, inputValue(e)))}
            onBlur={onBlur}
          />
        </div>
      )}

      {pace === 'rate' && (
        <div class="goal-field target-field">
          <label>Weekly rate</label>
          <div class="input-with-unit">
            <input
              type="number"
              step="any"
              aria-label="Weekly rate"
              value={target.rate_pct_per_week ?? ''}
              onInput={(e) => onEdit((g) => setTargetRate(g, inputValue(e)))}
              onBlur={onBlur}
              placeholder="-"
            />
            <span class="unit">% of start</span>
          </div>
        </div>
      )}

      <div class="goal-field target-field">
        <label>Start date</label>
        <input
          type="date"
          aria-label="Start date"
          value={target.start_date ?? ''}
          onInput={(e) => onEdit((g) => setStartDate(g, inputValue(e)))}
          onBlur={onBlur}
        />
      </div>

      <div class="goal-field target-field">
        <label>{goal.pattern === 'weight' ? 'Start weight' : 'Start value'}</label>
        <div class="input-with-unit">
          <input
            type="number"
            step="any"
            aria-label={goal.pattern === 'weight' ? 'Start weight' : 'Start value'}
            value={target.start_value ?? ''}
            onInput={(e) => onEdit((g) => setStartValue(g, inputValue(e)))}
            onBlur={onBlur}
            placeholder="from trend"
          />
          <span class="unit">{unit}</span>
        </div>
      </div>
      {hint && <p class="goal-field-hint">{hint}</p>}
    </>
  )
}
