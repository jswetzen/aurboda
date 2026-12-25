import type { GoalPreviewResponse } from '@aurboda/api-spec'

import { useQuery } from '@tanstack/react-query'

import type { GoalDraft } from './targetGoalEdits'

import { previewGoal } from '../state/api'
import { goalDefinition } from './goalEditing'
import { useDebounced } from './useDebounced'

export type GoalPreview =
  | { status: 'incomplete' | 'loading' | 'error' }
  | ({ status: 'ready' } & Pick<GoalPreviewResponse, 'current' | 'title' | 'unit'>)

/** The current value of a goal as it is typed, whatever its target. */
export const useGoalPreview = (goal: GoalDraft): GoalPreview => {
  const definition = goalDefinition(goal)
  const typed = JSON.stringify(definition)
  const settled = useDebounced(typed, 400) === typed
  const { data, isError } = useQuery({
    enabled: definition !== undefined && settled,
    queryFn: () => previewGoal(definition!),
    queryKey: ['goalPreview', definition],
    retry: false,
    staleTime: 60_000,
  })

  if (!definition) return { status: 'incomplete' }
  if (data) return { status: 'ready', ...data }
  return { status: isError ? 'error' : 'loading' }
}
