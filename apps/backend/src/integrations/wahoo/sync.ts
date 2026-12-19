/**
 * One pass over the user's Wahoo workouts: list them newest first until a page holds nothing left to
 * do (on the first pass, the whole history), then, oldest first, fetch each workout's summary and
 * send its FIT file through an archive import of the source `activity_files`, one run per pass, so
 * it lands exactly as a manual upload. Each workout's outcome is kept in `wahoo_workouts`.
 *
 * Wahoo's rate limit is per app, shared by every user of the server. The pass stops when it runs low
 * and stores when to go on. Settling the oldest workouts first keeps the unsettled ones the newest,
 * so the next pass finds them all before it reaches a settled page.
 */
import { addDays, isAfter } from 'date-fns'

import type { SyncState, WahooWorkoutOutcome, WahooWorkoutRecord } from '../../db/index.ts'
import type { ServerSideActivityFileImports } from '../../services/archive-imports/server-side.ts'
import type { auditInfo, auditWarn } from '../../services/audit-log.ts'
import type { WahooAnswer, WahooClient, WahooRateLimit, WahooWorkout, WahooWorkoutPage } from './client.ts'

import { MAX_ACTIVITY_FILE_BYTES } from '../../services/activity-files/parse.ts'
import { isWahooApiError, WAHOO_PROVIDER, wahooRetryAt } from './client.ts'

export const WAHOO_DATA_TYPE = 'workouts'
export const WAHOO_PAGE_SIZE = 30
export const WAHOO_MAX_FAILED_ATTEMPTS = 3
/** Wahoo may still be processing a ride that has no file yet. */
export const WAHOO_NO_FILE_RETRY_DAYS = 3
/** Calls left in Wahoo's window at which a pass stops, so a manual action still gets through. */
const RATE_LIMIT_RESERVE = 2
const SYNCING_HEARTBEAT_WORKOUTS = 10

export interface WahooSyncDeps {
  client: Pick<WahooClient, 'downloadFile' | 'getAccessToken' | 'getWorkout' | 'isConnected' | 'listWorkouts'>
  getSyncState: (user: string) => Promise<SyncState | null>
  upsertSyncState: (user: string, state: SyncState) => Promise<void>
  getWorkouts: (user: string, workoutIds: number[]) => Promise<Map<number, WahooWorkoutRecord>>
  setWorkoutOutcome: (user: string, workoutId: number, outcome: WahooWorkoutOutcome) => Promise<void>
  imports: ServerSideActivityFileImports
  auditInfo: typeof auditInfo
  auditWarn: typeof auditWarn
  now: () => Date
}

export interface WahooSyncResult {
  /** rate_limited: stopped early on Wahoo's rate limit; skipped: a stored hold had not passed yet. */
  status: 'success' | 'rate_limited' | 'skipped' | 'error' | 'not_connected'
  workouts_found: number
  workouts_imported: number
  workouts_without_file: number
  workouts_failed: number
  retry_after?: Date
  error?: string
}

/** Whether a workout still needs a pass: never seen, failed fewer than three times, or recently without a file. */
export const workoutNeedsWork = (record: WahooWorkoutRecord | undefined, now: Date): boolean => {
  if (!record) return true
  if (record.outcome === 'failed') return record.attempts < WAHOO_MAX_FAILED_ATTEMPTS
  if (record.outcome === 'no_file') return isAfter(addDays(record.updated_at, WAHOO_NO_FILE_RETRY_DAYS), now)
  return false
}

/** The path a workout's file is imported under: `wahoo/<id> <name>.fit`. */
export const wahooImportPath = (workout: Pick<WahooWorkout, 'id' | 'name'>): string => {
  const name = (workout.name ?? '')
    .replaceAll(/[\u0000-\u001f\u007f/\\]/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
  return `wahoo/${workout.id}${name ? ` ${name}` : ''}.fit`
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** A workout Wahoo answers 4xx for (gone, forbidden) is a failure of that workout, not of the pass. */
const isWorkoutRefusal = (error: unknown): boolean =>
  isWahooApiError(error) &&
  error.status >= 400 &&
  error.status < 500 &&
  error.status !== 401 &&
  error.status !== 429

const syncState = (status: SyncState['status'], extra: Partial<SyncState> = {}): SyncState => ({
  data_type: WAHOO_DATA_TYPE,
  provider: WAHOO_PROVIDER,
  status,
  ...extra,
})

const RATE_LIMITED = Symbol('rate limited')

interface Pass {
  user: string
  deps: WahooSyncDeps
  token: string
  now: Date
  counts: Omit<WahooSyncResult, 'error' | 'retry_after' | 'status'>
  /** Set once Wahoo's rate limit runs low or answers 429: the pass stops and goes on after it. */
  holdUntil: Date | null
  runId: string | null
}

const watchRateLimit = (pass: Pass, rateLimit: WahooRateLimit) => {
  if (rateLimit.remaining !== undefined && rateLimit.remaining <= RATE_LIMIT_RESERVE) {
    pass.holdUntil = wahooRetryAt(rateLimit, pass.deps.now())
  }
}

const call = async <T>(
  pass: Pass,
  request: () => Promise<WahooAnswer<T>>,
): Promise<T | typeof RATE_LIMITED> => {
  try {
    const answer = await request()
    watchRateLimit(pass, answer.rateLimit)
    return answer.body
  } catch (error) {
    if (!isWahooApiError(error) || error.status !== 429) throw error
    pass.holdUntil = wahooRetryAt(error.rateLimit, pass.deps.now())
    return RATE_LIMITED
  }
}

const settle = async (pass: Pass, workoutId: number, outcome: WahooWorkoutOutcome) => {
  await pass.deps.setWorkoutOutcome(pass.user, workoutId, outcome)
  if (outcome === 'imported') pass.counts.workouts_imported++
  if (outcome === 'no_file') pass.counts.workouts_without_file++
  if (outcome === 'failed') pass.counts.workouts_failed++
}

const isLastPage = (answer: WahooWorkoutPage, page: number): boolean =>
  answer.workouts.length < WAHOO_PAGE_SIZE ||
  (answer.total !== undefined && page * WAHOO_PAGE_SIZE >= answer.total)

/**
 * The workouts that need work, newest first, or null when the rate limit cut the listing short:
 * settling the newer ones then would hide the older ones still unseen from the next pass.
 */
const listDueWorkouts = async (pass: Pass): Promise<WahooWorkout[] | null> => {
  const { deps, user } = pass
  const due: WahooWorkout[] = []
  for (let page = 1; !pass.holdUntil; page++) {
    const answer = await call(pass, () => deps.client.listWorkouts(pass.token, page, WAHOO_PAGE_SIZE))
    if (answer === RATE_LIMITED) return null
    const workouts = answer.workouts ?? []
    const settled = await deps.getWorkouts(
      user,
      workouts.map((workout) => workout.id),
    )
    const pageDue = workouts.filter((workout) => workoutNeedsWork(settled.get(workout.id), pass.now))
    due.push(...pageDue)
    if (pageDue.length === 0 || isLastPage({ ...answer, workouts }, page)) return due
    await deps.upsertSyncState(user, syncState('syncing'))
  }
  return null
}

const importFile = async (
  pass: Pass,
  workoutId: number,
  path: string,
  url: string,
): Promise<WahooWorkoutOutcome> => {
  const { deps, user } = pass
  pass.runId ??= await deps.imports.start(user)
  const runId = pass.runId
  let bytes: Uint8Array
  try {
    bytes = await deps.client.downloadFile(url, MAX_ACTIVITY_FILE_BYTES)
  } catch (error) {
    await deps.imports.recordFailed(user, runId, `wahoo:${workoutId}`, `${path}: ${errorText(error)}`)
    return 'failed'
  }
  const imported = await deps.imports.importFile(user, runId, path, bytes)
  if (imported.ok) return imported.outcome === 'failed' ? 'failed' : 'imported'
  if (imported.runClosed) throw new Error(`The import of this Wahoo sync was closed: ${imported.error}`)
  await deps.imports.recordFailed(user, runId, `wahoo:${workoutId}`, `${path}: ${imported.error}`)
  return 'failed'
}

const importWorkout = async (pass: Pass, workout: WahooWorkout): Promise<'done' | typeof RATE_LIMITED> => {
  let detail: WahooWorkout | typeof RATE_LIMITED
  try {
    detail = await call(pass, () => pass.deps.client.getWorkout(pass.token, workout.id))
  } catch (error) {
    if (!isWorkoutRefusal(error)) throw error
    await settle(pass, workout.id, 'failed')
    return 'done'
  }
  if (detail === RATE_LIMITED) return RATE_LIMITED

  const url = detail.workout_summary?.file?.url
  const path = wahooImportPath({ id: workout.id, name: detail.name ?? workout.name })
  await settle(pass, workout.id, url ? await importFile(pass, workout.id, path, url) : 'no_file')
  return 'done'
}

const importOldestFirst = async (pass: Pass, due: WahooWorkout[]): Promise<void> => {
  for (const [index, workout] of [...due].reverse().entries()) {
    if (pass.holdUntil || (await importWorkout(pass, workout)) === RATE_LIMITED) return
    if ((index + 1) % SYNCING_HEARTBEAT_WORKOUTS === 0) {
      await pass.deps.upsertSyncState(pass.user, syncState('syncing'))
    }
  }
}

const finishPass = async (pass: Pass): Promise<WahooSyncResult> => {
  const { counts, deps, user } = pass
  if (pass.runId) await deps.imports.complete(user, pass.runId)
  const retryAfter = pass.holdUntil
  await deps.upsertSyncState(
    user,
    syncState('idle', { last_sync_time: deps.now(), ...(retryAfter ? { retry_after: retryAfter } : {}) }),
  )
  if (retryAfter) {
    deps.auditInfo(user, 'sync', 'Wahoo rate limit reached; the next sync goes on from here', {
      ...counts,
      retry_after: retryAfter.toISOString(),
    })
    return { ...counts, retry_after: retryAfter, status: 'rate_limited' }
  }
  if (counts.workouts_found > 0) {
    deps.auditInfo(user, 'sync', 'Wahoo sync handled new workouts', { ...counts })
  }
  return { ...counts, status: 'success' }
}

const failPass = async (pass: Pass, error: unknown): Promise<WahooSyncResult> => {
  const { counts, deps, user } = pass
  if (pass.runId) await deps.imports.complete(user, pass.runId).catch(() => undefined)
  const message =
    isWahooApiError(error) && error.status === 401
      ? 'Wahoo refused the access token; connect again'
      : errorText(error)
  await deps.upsertSyncState(user, syncState('error', { error_message: message }))
  deps.auditWarn(user, 'sync', 'Wahoo sync failed', { error: message })
  return { ...counts, error: message, status: 'error' }
}

export const syncWahooWorkouts = async (user: string, deps: WahooSyncDeps): Promise<WahooSyncResult> => {
  const counts = { workouts_failed: 0, workouts_found: 0, workouts_imported: 0, workouts_without_file: 0 }
  if (!(await deps.client.isConnected(user))) return { ...counts, status: 'not_connected' }

  const now = deps.now()
  const held = (await deps.getSyncState(user))?.retry_after
  if (held && isAfter(held, now)) return { ...counts, retry_after: held, status: 'skipped' }

  await deps.upsertSyncState(user, syncState('syncing'))
  const pass: Pass = { counts, deps, holdUntil: null, now, runId: null, token: '', user }
  try {
    pass.token = await deps.client.getAccessToken(user)
    const due = await listDueWorkouts(pass)
    if (due) {
      counts.workouts_found = due.length
      await importOldestFirst(pass, due)
    }
    return await finishPass(pass)
  } catch (error) {
    return failPass(pass, error)
  }
}
