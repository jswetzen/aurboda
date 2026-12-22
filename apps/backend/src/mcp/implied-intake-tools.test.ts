import { expect, test } from 'vitest'

import type { ImpliedIntakeDeps } from '../services/implied-intake/load.ts'
import type { McpServer } from './helpers.ts'

import { registerImpliedIntakeTools } from './implied-intake-tools.ts'

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const deps: ImpliedIntakeDeps = {
  getDailyCalories: async () => new Map(),
  getFlaggedWindows: async () => [],
  getTimeSeries: async () => [],
  getUserSettings: async () => ({ energy_source: 'garmin' }),
  getUserTimezone: async () => 'UTC',
}

const buildTool = (): ToolHandler => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _description: string, _shape: unknown, handler: ToolHandler) => {
      tools.set(name, handler)
    },
  } as unknown as McpServer
  registerImpliedIntakeTools(server, 'tester', deps)
  return tools.get('get_implied_intake')!
}

test('get_implied_intake answers the estimate, or what it lacks', async () => {
  const result = await buildTool()({ date: '2026-06-28', window_days: 28 })
  expect(JSON.parse(result.content[0]?.text ?? '')).toMatchObject({
    data: {
      energy_source: 'garmin',
      missing: ['weigh_ins', 'weigh_in_span', 'calorie_days'],
      value: null,
      window_start: '2026-06-01',
    },
    success: true,
  })
})

test('get_implied_intake refuses a future date', async () => {
  const result = await buildTool()({ date: '2999-01-01', window_days: 28 })
  expect(result.isError).toBe(true)
})
