import { shiftDayKey } from '../day-keys.ts'

/** Calendar days as `YYYY-MM-DD`, both included. */
export interface DaySpan {
  from: string
  to: string
}

/** How long a weigh-in counts in the calorie computation when no later one follows. */
const WEIGHT_LOOKBACK_DAYS = 90

const earlier = (a: string, b: string): string => (a < b ? a : b)
const later = (a: string, b: string): string => (a > b ? a : b)

/** Overlapping and adjoining spans as one, ascending. */
export const mergeSpans = (spans: readonly DaySpan[]): DaySpan[] => {
  const merged: DaySpan[] = []
  for (const span of spans.toSorted((a, b) => a.from.localeCompare(b.from))) {
    const last = merged.at(-1)
    if (last && span.from <= shiftDayKey(last.to, 1)) last.to = later(last.to, span.to)
    else merged.push({ ...span })
  }
  return merged
}

/**
 * The days whose calories follow from the weigh-ins of `changed`: each from its own day to the day of the next
 * weigh-in that is left, so a day whose only weigh-in was deleted has one to take. Within `first` to `today`.
 */
export const spansFollowing = (
  changed: readonly string[],
  weighInDays: readonly string[],
  { first, today }: { first: string; today: string },
): DaySpan[] =>
  mergeSpans(
    changed.flatMap((day) => {
      const next = weighInDays.find((d) => d > day) ?? today
      const from = later(day, first)
      const to = earlier(earlier(next, today), shiftDayKey(day, WEIGHT_LOOKBACK_DAYS))
      return from <= to ? [{ from, to }] : []
    }),
  )

/** The latest `count` days of the spans, and what is left of them. Both ascending. */
export const takeLatestDays = (
  spans: readonly DaySpan[],
  count: number,
): { rest: DaySpan[]; taken: DaySpan[] } => {
  const rest = mergeSpans(spans)
  const taken: DaySpan[] = []
  for (let left = count; left > 0 && rest.length > 0; left--) {
    const last = rest[rest.length - 1]
    taken.push({ from: last.to, to: last.to })
    if (last.from === last.to) rest.pop()
    else last.to = shiftDayKey(last.to, -1)
  }
  return { rest, taken: mergeSpans(taken) }
}
