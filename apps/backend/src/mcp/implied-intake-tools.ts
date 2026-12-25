import { getImpliedIntakeQuerySchema, impliedIntakeNote } from '@aurboda/api-spec'

import { defaultImpliedIntakeDeps } from '../services/implied-intake/deps.ts'
import { getImpliedIntake, type ImpliedIntakeDeps } from '../services/implied-intake/load.ts'
import { errorResponse, jsonResponse, type McpServer } from './helpers.ts'

export const registerImpliedIntakeTools = (server: McpServer, user: string, deps?: ImpliedIntakeDeps) => {
  server.tool(
    'get_implied_intake',
    `${impliedIntakeNote} Use it for "how much do I eat?" when no meals are logged; when missing is not empty there is no estimate, and when trusted is false say why (untrusted_reasons). The same value for the default window is stored daily as the metric implied_intake.`,
    { ...getImpliedIntakeQuerySchema.shape },
    async (params) => {
      const result = await getImpliedIntake(user, params, deps ?? defaultImpliedIntakeDeps())
      return result.success ? jsonResponse(result) : errorResponse(result.error)
    },
  )
}
