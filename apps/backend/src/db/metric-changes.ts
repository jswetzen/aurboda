import { query } from './connection.ts'

/** The times of a metric's measurements that were added, changed or soft-deleted at or after `since`, ascending. */
export const getMetricTimesChangedSince = async (
  user: string,
  metric: string,
  since: Date,
): Promise<Date[]> => {
  const result = await query<{ time: Date }>(
    user,
    `SELECT DISTINCT time FROM time_series
      WHERE metric = $1 AND (updated_at >= $2 OR deleted_at >= $2)
      ORDER BY time`,
    [metric, since],
  )
  return result.rows.map((row) => new Date(row.time))
}
