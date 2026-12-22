import {
  IMPLIED_INTAKE_KCAL_PER_KG,
  IMPLIED_INTAKE_MAX_HALF_WIDTH_KCAL,
  IMPLIED_INTAKE_MINIMUMS,
  IMPLIED_INTAKE_WINDOW_DAYS,
  type ImpliedIntakeMissing,
  impliedIntakeMetrics,
  type ImpliedIntakeResult,
  type ImpliedIntakeUntrustedReason,
} from '@aurboda/api-spec'

export const isImpliedIntakeMetric = (metric: string): boolean =>
  (impliedIntakeMetrics as readonly string[]).includes(metric)

export const IMPLIED_INTAKE_WINDOW_OPTIONS = [
  IMPLIED_INTAKE_WINDOW_DAYS.min,
  IMPLIED_INTAKE_WINDOW_DAYS.default,
  IMPLIED_INTAKE_WINDOW_DAYS.max,
]

export const impliedIntakeHeading = `Estimated intake (from weight trend, ${IMPLIED_INTAKE_KCAL_PER_KG.toLocaleString('en-US')} kcal/kg)`

const UNTRUSTED_TEXT: Record<ImpliedIntakeUntrustedReason, string> = {
  few_calorie_days: 'Fewer than half of the days have calories burned.',
  intake_changed:
    'Your intake seems to have changed during this period, so the average may fit neither part of it. A shorter window can help.',
  short_span: 'Your weigh-ins cover less than half of this period.',
  wide_interval: `The estimate is uncertain by more than ${IMPLIED_INTAKE_MAX_HALF_WIDTH_KCAL} kcal either way. More weigh-ins or a longer window can narrow it.`,
}

const MISSING_TEXT: Record<ImpliedIntakeMissing, string> = {
  calorie_days: `Calories burned are needed on at least ${IMPLIED_INTAKE_MINIMUMS.calorie_days} finished days.`,
  implausible: 'The weight loss is larger than the calories burned can explain, so there is no estimate.',
  weigh_in_span: `The first and last weigh-in need to be at least ${IMPLIED_INTAKE_MINIMUMS.weigh_in_span_days} days apart.`,
  weigh_ins: `Weigh-ins are needed on at least ${IMPLIED_INTAKE_MINIMUMS.weigh_ins} days.`,
}

export const untrustedText = (reason: ImpliedIntakeUntrustedReason): string => UNTRUSTED_TEXT[reason]

export const missingText = (reason: ImpliedIntakeMissing): string => MISSING_TEXT[reason]

const kcal = (value: number): string => `${value.toLocaleString()} kcal`

export const intervalText = ({ high, low }: { high: number; low: number }): string =>
  `80% interval ${low.toLocaleString()} to ${kcal(high)}`

export const weightChangeText = (kgPerWeek: number): string => {
  const rounded = Math.round(kgPerWeek * 100) / 100
  if (rounded === 0) return 'Stable'
  return `${rounded > 0 ? '+' : '−'}${Math.abs(rounded).toFixed(2)} kg per week`
}

/** The figures behind the estimate, leaving out those the window has too little data for. */
export const impliedIntakeRows = (result: ImpliedIntakeResult): { label: string; value: string }[] => [
  ...(result.expenditure === null
    ? []
    : [{ label: 'Calories burned', value: `${kcal(result.expenditure)} per day` }]),
  ...(result.weight_slope_kg_per_week === null
    ? []
    : [{ label: 'Weight change', value: weightChangeText(result.weight_slope_kg_per_week) }]),
  { label: 'Days with a weigh-in', value: String(result.n_weigh_ins) },
  { label: 'Days with calories burned', value: String(result.n_calorie_days) },
  { label: 'Days left out', value: String(result.excluded_days) },
]
