import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { apiErrorMessage, recalculateCalories } from '../../state/api'
import { localDateKey } from '../../utils/chart-range'
import './style.css'
import { defaultRecalculateDays, recalculateOutcome, recalculateRange } from './view'

export function RecalculateCalories() {
  const queryClient = useQueryClient()
  const [days, setDays] = useState(() => defaultRecalculateDays(new Date()))
  const mutation = useMutation({
    mutationFn: recalculateCalories,
    // Calories are shown on almost every page, from many queries.
    onSuccess: () => void queryClient.invalidateQueries(),
  })

  const now = new Date()
  const range = recalculateRange(days, now)
  const problem = 'error' in range ? range.error : undefined
  const outcome = mutation.data && recalculateOutcome(mutation.data)

  const change = (key: 'from' | 'to') => (e: Event) => {
    setDays({ ...days, [key]: (e.target as HTMLInputElement).value })
    mutation.reset()
  }

  return (
    <div class="recalculate-calories">
      <p>
        Calories burned follow your weight: add, correct or delete a weigh-in, and the days it counts for are
        recalculated within a few minutes. Recalculate days yourself after changing your height, sex, birth
        date or heart rate zones.
      </p>
      <div class="recalculate-calories-form">
        <label>
          From
          <input
            type="date"
            value={days.from}
            max={days.to}
            disabled={mutation.isPending}
            onInput={change('from')}
          />
        </label>
        <label>
          To
          <input
            type="date"
            value={days.to}
            max={localDateKey(now)}
            disabled={mutation.isPending}
            onInput={change('to')}
          />
        </label>
        <button
          type="button"
          class="btn-primary"
          disabled={problem !== undefined || mutation.isPending}
          onClick={() => {
            if (!('error' in range)) mutation.mutate(range)
          }}
        >
          {mutation.isPending ? 'Recalculating...' : 'Recalculate calories'}
        </button>
      </div>
      {problem && <p class="error">{problem}</p>}
      {mutation.isError && (
        <p class="error" role="alert">
          {apiErrorMessage(mutation.error, 'Failed to recalculate calories')}
        </p>
      )}
      {outcome && (
        <p class={outcome.ok ? undefined : 'error'} role="status">
          {outcome.text}
        </p>
      )}
    </div>
  )
}
