import type { TrendDailyValue } from '@aurboda/api-spec'

/**
 * The padded y-axis range of a trend with its daily values. Outliers do not stretch it: a stray reading (someone else
 * on the scale) would flatten the line they were left out of.
 */
export const trendValueDomain = (
  trend: { value: number }[],
  dailyValues: TrendDailyValue[],
): [number, number] => {
  const values = [...trend, ...dailyValues.filter((d) => !d.outlier)].map((d) => d.value)
  const min = values.reduce((a, b) => Math.min(a, b), Infinity)
  const max = values.reduce((a, b) => Math.max(a, b), -Infinity)
  const padding = (max - min) * 0.1 || 1
  return [min >= 0 ? Math.max(0, min - padding) : min - padding, max + padding]
}

/** The daily values inside the plotted area; an outlier beyond the y-axis has no dot. */
export const dailyDots = (
  dailyValues: TrendDailyValue[],
  [start, end]: [Date, Date],
  [min, max]: [number, number],
): { date: Date; outlier: boolean; value: number }[] =>
  dailyValues
    .map((d) => ({ date: new Date(d.date), outlier: d.outlier === true, value: d.value }))
    .filter((d) => d.date >= start && d.date <= end && d.value >= min && d.value <= max)
