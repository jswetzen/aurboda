import type { RecalculateCaloriesBody, RecalculateCaloriesResponse } from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'

export const recalculateCalories = async (
  range: Required<RecalculateCaloriesBody>,
): Promise<RecalculateCaloriesResponse> => {
  const { token } = auth.value
  const response = await axios.post<RecalculateCaloriesResponse>(
    `${API_URL}/metrics/recalculate-calories`,
    range,
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}
