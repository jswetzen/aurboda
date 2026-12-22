import type { TrendGoalTargetNote, TrendGoalTargetProgress } from '@aurboda/api-spec'

export const formatTargetValue = (value: number, unit: string): string => `${value.toFixed(1)} ${unit}`.trim()

const shortDate = (key: string, withYear = true): string =>
  new Date(`${key}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
    ...(withYear ? { year: 'numeric' } : {}),
  })

/** `3 Mar to 20 Apr 2027`, with both years when they differ. */
const dateRange = (from: string, to: string): string =>
  `${shortDate(from, from.slice(0, 4) !== to.slice(0, 4))} to ${shortDate(to)}`

/** `Start 85.0 kg · Target 78.0 kg · 4.3 kg to go`; what is not known is left out. */
export const distanceText = (target: TrendGoalTargetProgress, unit: string): string =>
  [
    ...(target.start_value !== undefined ? [`Start ${formatTargetValue(target.start_value, unit)}`] : []),
    `Target ${formatTargetValue(target.value, unit)}`,
    ...(target.remaining !== undefined && target.status !== 'reached'
      ? [`${formatTargetValue(target.remaining, unit)} to go`]
      : []),
  ].join(' · ')

const arrivalText = ({ earliest, latest }: { earliest: string; latest?: string }): string => {
  if (latest === undefined) return `${shortDate(earliest)} at the earliest`
  return earliest === latest ? `around ${shortDate(earliest)}` : dateRange(earliest, latest)
}

export const projectionText = ({ projection, status }: TrendGoalTargetProgress): string => {
  if (projection) return `At your current pace: ${arrivalText(projection)}`
  switch (status) {
    case 'no_data':
      return 'No data yet'
    case 'reached':
      return 'Target reached'
    case 'not_enough_data':
      return 'A projection needs 14 days of data'
    default:
      return 'Your trend is not moving toward the target'
  }
}

const aheadText = (aheadBy: number, unit: string): string => {
  const amount = Math.abs(aheadBy).toFixed(1)
  if (Number(amount) === 0) return 'on plan'
  return `${amount} ${unit}`.trim() + (aheadBy > 0 ? ' ahead' : ' behind')
}

/** `Plan: 0.5 kg a week (0.6%) to arrive 1 Apr 2027 · 0.4 kg ahead`; nothing once reached. */
export const planText = ({ plan, status }: TrendGoalTargetProgress, unit: string): string | undefined => {
  if (!plan || status === 'reached') return undefined
  const rate = Math.abs(plan.rate_per_week)
  const perWeek = `${rate.toFixed(rate < 0.1 ? 2 : 1)} ${unit}`.trim()
  return `Plan: ${perWeek} a week (${plan.rate_pct_per_week.toFixed(1)}%) to arrive ${shortDate(plan.date)} · ${aheadText(plan.ahead_by, unit)}`
}

const levelPct: Record<TrendGoalTargetNote['level'], string> = { info: '0.5%', strong: '1.5%', warning: '1%' }

export const noteText = ({ code, level }: TrendGoalTargetNote): string => {
  switch (code) {
    case 'pace':
      return `This pace is above ${levelPct[level]} of body weight per week.`
    case 'plan_rate':
      return `The plan needs more than ${levelPct[level]} of body weight per week.`
    case 'far_target':
      return 'This target is more than 30% or 50 kg away from the start weight.'
    case 'low_bmi':
      return 'This target is below a BMI of 18.5, the WHO cut-off for underweight in adults.'
  }
}
