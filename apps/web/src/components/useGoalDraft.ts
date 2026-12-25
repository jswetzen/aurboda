import { useState } from 'preact/hooks'

import type { GoalDraft } from './targetGoalEdits'

import { type GoalField, validateGoal, withFieldValue } from './goalEditing'

/** A goal being typed: its error is shown once a field was left or Enter was pressed. */
export const useGoalDraft = <T extends GoalDraft>(initial: () => T) => {
  const [goal, setGoal] = useState<T>(initial)
  const [showErrors, setShowErrors] = useState(false)
  const [showWindowHelp, setShowWindowHelp] = useState(false)
  const error = validateGoal(goal)

  return {
    error,
    fields: {
      goal,
      onBlur: () => setShowErrors(true),
      onEdit: setGoal as (edit: (goal: T) => T) => void,
      onInput: (field: GoalField, value: string) => setGoal((g) => withFieldValue(g, field, value)),
      onToggleWindowHelp: () => setShowWindowHelp((shown) => !shown),
      showErrors,
    },
    goal,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Enter') setShowErrors(true)
    },
    setGoal,
    shownError: showErrors ? error : null,
    showWindowHelp: showWindowHelp && goal.goal_type !== 'trend',
  }
}
