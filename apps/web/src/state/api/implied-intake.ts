import type { ImpliedIntakeQuery, ImpliedIntakeResponse, ImpliedIntakeResult } from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'

export const fetchImpliedIntake = async (windowDays: number): Promise<ImpliedIntakeResult> => {
  const { token } = auth.value
  const params: ImpliedIntakeQuery = { window_days: windowDays }
  const response = await axios.get<ImpliedIntakeResponse>(`${API_URL}/metrics/implied-intake`, {
    headers: { Authorization: `Bearer ${token}` },
    params,
  })
  return response.data.data!
}
