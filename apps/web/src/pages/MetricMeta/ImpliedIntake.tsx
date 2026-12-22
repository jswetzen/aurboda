import { IMPLIED_INTAKE_WINDOW_DAYS, type ImpliedIntakeResult } from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { fetchImpliedIntake } from '../../state/api'
import { auth } from '../../state/auth'
import {
  IMPLIED_INTAKE_WINDOW_OPTIONS,
  impliedIntakeHeading,
  impliedIntakeRows,
  intervalText,
  isImpliedIntakeMetric,
  missingText,
  untrustedText,
} from './impliedIntakeView'

function Reasons({ intro, reasons }: { intro: string; reasons: string[] }) {
  if (reasons.length === 0) return null
  return (
    <div class="implied-intake-reasons">
      <p>{intro}</p>
      <ul>
        {reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
    </div>
  )
}

function Estimate({ result }: { result: ImpliedIntakeResult }) {
  return (
    <>
      {result.value !== null && (
        <div class="metric-meta-trend-value">
          <span class="metric-meta-trend-number">{result.value.toLocaleString()}</span>
          <span class="metric-meta-trend-unit">kcal per day</span>
          {result.interval && <span class="metric-meta-trend-unit">({intervalText(result.interval)})</span>}
        </div>
      )}
      <Reasons intro="There is no estimate for this period:" reasons={result.missing.map(missingText)} />
      <Reasons intro="Treat this estimate with care:" reasons={result.untrusted_reasons.map(untrustedText)} />
      {impliedIntakeRows(result).map(({ label, value }) => (
        <div key={label} class="metric-meta-field-row">
          <span class="metric-meta-field-label">{label}</span>
          <span>{value}</span>
        </div>
      ))}
    </>
  )
}

function ImpliedIntake() {
  const [windowDays, setWindowDays] = useState<number>(IMPLIED_INTAKE_WINDOW_DAYS.default)
  const { data, error, isLoading } = useQuery({
    enabled: Boolean(auth.value.token),
    queryFn: () => fetchImpliedIntake(windowDays),
    queryKey: ['implied-intake', windowDays],
    staleTime: 5 * 60 * 1000,
  })

  return (
    <section class="metric-meta-section implied-intake">
      <div class="metric-meta-section-header">
        <h2>
          {impliedIntakeHeading} <span class="metric-meta-type-badge">Estimate</span>
        </h2>
        <select
          aria-label="Days to look back"
          value={windowDays}
          onChange={(e) => setWindowDays(Number((e.target as HTMLSelectElement).value))}
        >
          {IMPLIED_INTAKE_WINDOW_OPTIONS.map((days) => (
            <option key={days} value={days}>
              {days} days
            </option>
          ))}
        </select>
      </div>
      {isLoading && <p class="loading">Loading estimate...</p>}
      {error && <p class="error">Failed to load the estimate</p>}
      {data && <Estimate result={data} />}
      <p class="ffmi-sources-hint">
        What you eat, worked out from the calories you burn and how your weight changes, without logging food.
        If the calories burned are too low or too high, the estimate is off by the same amount.
      </p>
    </section>
  )
}

/** Shown only on the estimated intake's metric page. */
export function ImpliedIntakeSection({ metric }: { metric: string }) {
  return isImpliedIntakeMetric(metric) ? <ImpliedIntake /> : null
}
