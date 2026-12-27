import { query } from './connection.ts'

export interface SampleRangeAggregate {
  changed_at: string | null
  count: number
}

/**
 * The count and latest change time of the metric's live samples from `sources` in `[start, end)`. The timestamp keeps
 * its microseconds as text, so any change in the range changes the result.
 */
export const getSampleRangeAggregate = async (
  user: string,
  metric: string,
  sources: readonly string[],
  start: Date,
  end: Date,
): Promise<SampleRangeAggregate> => {
  const result = await query<SampleRangeAggregate>(
    user,
    `SELECT COUNT(*)::int AS count, MAX(updated_at)::text AS changed_at
       FROM time_series
      WHERE metric = $1 AND source = ANY($2) AND time >= $3 AND time < $4 AND deleted_at IS NULL`,
    [metric, sources, start, end],
  )
  return result.rows[0] ?? { changed_at: null, count: 0 }
}
