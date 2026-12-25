import type { TrendDailyValue } from '@aurboda/api-spec'

import { TrendLineChart } from './charts/TrendLineChart'

export function MiniTrendChart({
  data,
  dailyValues,
  color,
}: {
  data: { date: string; value: number }[]
  dailyValues?: TrendDailyValue[]
  color: string
}) {
  return <TrendLineChart data={data} dailyValues={dailyValues} color={color} height={180} />
}
