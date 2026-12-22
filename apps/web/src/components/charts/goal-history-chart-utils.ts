import type { GoalDayStatus, GoalHistoryDay, GoalHistoryMonth, GoalHistoryPlan } from '@aurboda/api-spec'

import { CHART_PRIMARY, GOAL_STATUS_COLORS, GOAL_TARGET_BAND_COLOR } from '../../theme'

export const statusColor = GOAL_STATUS_COLORS

export const trendLineColor = CHART_PRIMARY
export const targetBandColor = GOAL_TARGET_BAND_COLOR

const statusLabels: Record<GoalDayStatus, string> = {
  below: 'below target',
  met: 'on target',
  over: 'over target',
}

/** A target goal's day: before the target it is on its way, neither below nor over. */
export const targetStatusLabel = (status: GoalDayStatus): string =>
  status === 'met' ? 'at target' : 'not at target yet'

/** A day's point; a target goal's days on the way are neutral. */
export const dayColor = (status: GoalDayStatus, isTarget: boolean): string =>
  isTarget && status !== 'met' ? trendLineColor : statusColor[status]

export const statusLabel = (status: GoalDayStatus): string => statusLabels[status]

const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const monthName = (yyyyMm: string): string => monthNames[Number(yyyyMm.slice(5, 7)) - 1]

export const dayLabel = (date: string): string => `${monthName(date)} ${Number(date.slice(8, 10))}`

export const monthLabel = (month: string): string => `${monthName(month)} '${month.slice(2, 4)}`

export const yDomainTop = (dataMax: number, min?: number, max?: number): number =>
  Math.max(dataMax, max ?? min ?? 0) * 1.1 || 1

const DAY_MS = 86_400_000

const dayMs = (date: string): number => Date.parse(`${date}T00:00:00Z`)

export interface PlanPoint {
  date: string
  value: number
}

/** The part of the plan's line between two days, or undefined when less than a day of it is. */
export const clipPlan = (
  { date, start_date, start_value, value }: GoalHistoryPlan,
  firstDay: string,
  lastDay: string,
): [PlanPoint, PlanPoint] | undefined => {
  const from = start_date > firstDay ? start_date : firstDay
  const to = date < lastDay ? date : lastDay
  if (from >= to) return undefined
  const days = (dayMs(date) - dayMs(start_date)) / DAY_MS
  const at = (day: string): PlanPoint => ({
    date: day,
    value: start_value + ((value - start_value) * (dayMs(day) - dayMs(start_date))) / DAY_MS / days,
  })
  return [at(from), at(to)]
}

/** A y axis around `values` with a tenth of their spread on each side, not going below 0. */
export const yDomainAround = (values: number[]): [number, number] => {
  const low = Math.min(...values)
  const high = Math.max(...values)
  const pad = (high - low) * 0.1 || 1
  return [Math.max(low - pad, 0), high + pad]
}

export const dayTooltip = (
  day: GoalHistoryDay,
  formatValue: (v: number) => string,
  isTarget = false,
): string => {
  const label = day.partial ? `${dayLabel(day.date)} (today so far)` : dayLabel(day.date)
  const contribution = day.contribution === undefined ? '' : ` (day: ${formatValue(day.contribution)})`
  return `${label}: ${formatValue(day.value)}${contribution} · ${(isTarget ? targetStatusLabel : statusLabel)(day.status)}`
}

export const monthTooltip = (month: GoalHistoryMonth): string => {
  const label = `${monthName(month.month)} ${month.month.slice(0, 4)}${month.partial ? ' (so far)' : ''}`
  const over = month.days_over > 0 ? ` · ${month.days_over} over` : ''
  return `${label}: ${month.days_met} of ${month.days_total} day${month.days_total === 1 ? '' : 's'} on target${over}`
}
