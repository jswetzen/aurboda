import { useState } from 'preact/hooks'

import { parseOutlierThreshold } from '../pages/Chart/chartMeasures'

/**
 * Commits on blur or Enter: typing towards 0.05 passes through 0, which is no threshold. Key it by metric, whose
 * change resets the threshold.
 */
export function OutlierThresholdInput({
  value,
  onCommit,
}: {
  value: number | undefined
  onCommit: (value: number | undefined) => void
}) {
  const [text, setText] = useState(value === undefined ? '' : String(value))
  const commit = () => {
    const parsed = parseOutlierThreshold(text)
    setText(parsed === undefined ? '' : String(parsed))
    if (parsed !== value) onCommit(parsed)
  }
  return (
    <input
      type="number"
      min={0}
      step="any"
      value={text}
      placeholder="Off"
      onInput={(e) => setText((e.target as HTMLInputElement).value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
      }}
    />
  )
}
