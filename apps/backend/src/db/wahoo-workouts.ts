import { query } from './connection.ts'

export type WahooWorkoutOutcome = 'imported' | 'no_file' | 'failed'

export interface WahooWorkoutRecord {
  workout_id: number
  outcome: WahooWorkoutOutcome
  attempts: number
  updated_at: Date
}

/** The settled rows of the given workouts, keyed by workout id; a workout never seen has none. */
export const getWahooWorkouts = async (
  user: string,
  workoutIds: number[],
): Promise<Map<number, WahooWorkoutRecord>> => {
  if (workoutIds.length === 0) return new Map()
  const result = await query<{
    workout_id: string
    outcome: WahooWorkoutOutcome
    attempts: number
    updated_at: Date
  }>(
    user,
    `SELECT workout_id, outcome, attempts, updated_at FROM wahoo_workouts WHERE workout_id = ANY($1::bigint[])`,
    [workoutIds],
  )
  return new Map(
    result.rows.map((row) => {
      const id = Number(row.workout_id)
      return [
        id,
        { attempts: row.attempts, outcome: row.outcome, updated_at: row.updated_at, workout_id: id },
      ]
    }),
  )
}

/**
 * Records a workout's outcome; a `failed` adds one attempt, any other outcome keeps the count.
 * `updated_at` moves only when the outcome changes, so it says since when a workout has had no file.
 */
export const setWahooWorkoutOutcome = async (
  user: string,
  workoutId: number,
  outcome: WahooWorkoutOutcome,
): Promise<void> => {
  await query(
    user,
    `INSERT INTO wahoo_workouts (workout_id, outcome, attempts, updated_at)
     VALUES ($1, $2, CASE WHEN $2 = 'failed' THEN 1 ELSE 0 END, NOW())
     ON CONFLICT (workout_id) DO UPDATE SET
       outcome = EXCLUDED.outcome,
       attempts = wahoo_workouts.attempts + CASE WHEN EXCLUDED.outcome = 'failed' THEN 1 ELSE 0 END,
       updated_at = CASE WHEN wahoo_workouts.outcome = EXCLUDED.outcome THEN wahoo_workouts.updated_at
                         ELSE NOW() END`,
    [workoutId, outcome],
  )
}
