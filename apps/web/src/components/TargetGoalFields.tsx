import { metricUnits } from '@aurboda/api-spec'
import { useState } from 'preact/hooks'

import { metricLabels } from '../utils/metricLabels'
import {
  clearPace,
  type PaceMode,
  paceMode,
  setStartDate,
  setStartValue,
  setTargetDate,
  setTargetRate,
  setTargetValue,
  type TargetGoalDraft,
} from './targetGoalEdits'

interface TargetGoalFieldsProps {
  goal: TargetGoalDraft
  /** An edit while typing; it is saved on blur. */
  onEdit: (edit: (goal: TargetGoalDraft) => TargetGoalDraft) => void
  /** An edit that is saved at once. */
  onCommit: (edit: (goal: TargetGoalDraft) => TargetGoalDraft) => void
  onBlur: () => void
}

const inputValue = (e: Event): string => (e.target as HTMLInputElement).value

export function TargetGoalFields({ goal, onEdit, onCommit, onBlur }: TargetGoalFieldsProps) {
  const [chosenPace, setChosenPace] = useState<PaceMode>(() => paceMode(goal.target, 'none'))
  const { target } = goal
  const pace = paceMode(target, chosenPace)
  const unit = metricUnits[goal.pattern as keyof typeof metricUnits] ?? ''

  const changePace = (mode: PaceMode) => {
    setChosenPace(mode)
    if (mode === 'none') onCommit(clearPace)
    else onEdit(clearPace)
  }

  return (
    <>
      <div class="goal-field metric-field">
        <label>Target</label>
        <span class="trend-label">
          {metricLabels[goal.pattern] ?? goal.pattern} ({goal.half_life_days}-day half-life)
        </span>
      </div>

      <div class={`goal-field target-field ${target.value === undefined ? 'field-error' : ''}`}>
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
            <span class="unit">%</span>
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
    </>
  )
}
