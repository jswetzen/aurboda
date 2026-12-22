import { expect, test } from 'vitest'

import { impliedIntakeStamp, type ImpliedIntakeStampInputs } from './stamp.ts'

const window = (start: string, end: string) => ({ end: new Date(end), start: new Date(start) })
const first = window('2026-05-01T00:00:00Z', '2026-05-03T00:00:00Z')
const second = window('2026-06-01T00:00:00Z', '2026-06-03T00:00:00Z')

const base: ImpliedIntakeStampInputs = {
  calories: { changed_at: '2026-06-01 06:00:00.123456+00', count: 1440 },
  calories_today: false,
  energy_source: 'aurboda',
  flagged: [first, second],
  timezone: 'UTC',
  today: '2026-06-10',
  weight: { changed_at: '2026-06-01 06:00:00.123456+00', count: 3, deleted: 0 },
}

test('is stable for equal inputs, whatever the order of the flagged windows', () => {
  expect(impliedIntakeStamp({ ...base, flagged: [second, first] })).toBe(impliedIntakeStamp(base))
})

test('changes with every input', () => {
  const changes: Partial<ImpliedIntakeStampInputs>[] = [
    { calories: { changed_at: '2026-06-01 06:00:00.123456+00', count: 1441 } },
    { calories: { changed_at: '2026-06-01 06:00:00.123457+00', count: 1440 } },
    { calories: null },
    { calories_today: true },
    { energy_source: 'garmin' },
    { flagged: [first] },
    { flagged: [first, window('2026-06-01T00:00:00Z', '2026-06-04T00:00:00Z')] },
    { timezone: 'Europe/Stockholm' },
    { today: '2026-06-11' },
    { weight: { ...base.weight, deleted: 1 } },
  ]
  const stamps = [base, ...changes.map((change) => ({ ...base, ...change }))].map(impliedIntakeStamp)
  expect(new Set(stamps).size).toBe(changes.length + 1)
})
