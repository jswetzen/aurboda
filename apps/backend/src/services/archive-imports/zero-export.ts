export interface ZeroFast {
  id: string
  start: Date
  end: Date
  goal_hours?: number
}

export interface ZeroFirestore {
  fasts: ZeroFast[]
  /** Fasts not ended yet. */
  ongoing: number
  /** Fasts without a readable start and end, or ending before they start. */
  unreadable: number
}

type JsonObject = Record<string, unknown>

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Meal windows share `start`, `end` and `isEnded` with fasts; only a fast has a goal or a start timezone. */
const isFast = (record: JsonObject): boolean =>
  'startTimeZone' in record || ('goal' in record && 'isEnded' in record)

const readTime = (value: unknown): Date | undefined => {
  if (typeof value !== 'string') return undefined
  const time = new Date(value)
  return Number.isNaN(time.getTime()) ? undefined : time
}

const goalHours = (goal: unknown): number | undefined => {
  const hours = isObject(goal) ? goal.hours : undefined
  return typeof hours === 'number' && Number.isFinite(hours) && hours > 0 ? hours : undefined
}

/** The ended fasts of Zero's `firestore.json`, each id once; null when the file is not a JSON array. */
export const parseZeroFirestore = (text: string): ZeroFirestore | null => {
  const records: unknown = JSON.parse(text)
  if (!Array.isArray(records)) return null
  const fasts = new Map<string, ZeroFast>()
  let ongoing = 0
  let unreadable = 0
  for (const record of records) {
    if (!isObject(record) || !isFast(record)) continue
    if (record.isEnded !== true) {
      ongoing++
      continue
    }
    const id = typeof record.id === 'string' && record.id !== '' ? record.id : undefined
    const start = readTime(record.start)
    const end = readTime(record.endWithSeconds ?? record.end)
    if (!id || !start || !end || end <= start) {
      unreadable++
      continue
    }
    if (fasts.has(id)) continue
    const goal_hours = goalHours(record.goal)
    fasts.set(id, { end, id, start, ...(goal_hours === undefined ? {} : { goal_hours }) })
  }
  return { fasts: [...fasts.values()], ongoing, unreadable }
}
