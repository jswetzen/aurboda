import { describe, expect, test, vi } from 'vitest'

import type { SyncState, WahooWorkoutOutcome, WahooWorkoutRecord } from '../../db/index.ts'
import type { ServerSideActivityFileImports } from '../../services/archive-imports/server-side.ts'
import type { WahooAnswer, WahooRateLimit, WahooWorkout, WahooWorkoutPage } from './client.ts'

import {
  syncWahooWorkouts,
  WAHOO_PAGE_SIZE,
  wahooImportPath,
  type WahooSyncDeps,
  workoutNeedsWork,
} from './sync.ts'

const NOW = new Date('2026-06-01T12:00:00Z')
const plenty: WahooRateLimit = { limit: 200, remaining: 150, resetAt: new Date(NOW.getTime() + 60_000) }

const apiError = (status: number, rateLimit: WahooRateLimit = {}) =>
  Object.assign(new Error(`Wahoo API ${status}`), { name: 'WahooApiError', rateLimit, status, summary: '' })

/** Workouts with ids from `first` down, newest first as Wahoo lists them. */
const workouts = (first: number, count: number): WahooWorkout[] =>
  Array.from({ length: count }, (_, i) => ({ id: first - i, name: `Ride ${first - i}` }))

const record = (
  outcome: WahooWorkoutOutcome,
  extra: Partial<WahooWorkoutRecord> = {},
): WahooWorkoutRecord => ({
  attempts: 0,
  outcome,
  updated_at: NOW,
  workout_id: 0,
  ...extra,
})

const setup = ({
  connected = true,
  pages = [] as (WahooWorkout[] | Error)[],
  total = undefined as number | undefined,
  listLimits = [] as WahooRateLimit[],
  detail = (id: number): WahooAnswer<WahooWorkout> | Error => ({
    body: { id, name: `Ride ${id}`, workout_summary: { file: { url: `https://cdn.example/${id}.fit` } } },
    rateLimit: plenty,
  }),
  rows = new Map<number, WahooWorkoutRecord>(),
  state = null as SyncState | null,
  importFile = (async () => ({
    ok: true,
    outcome: 'imported',
  })) as ServerSideActivityFileImports['importFile'],
  downloadFile = async (url: string) => new TextEncoder().encode(url),
} = {}) => {
  const order: string[] = []
  const states: SyncState[] = []
  const queue = [...pages]
  const limits = [...listLimits]
  const imports: ServerSideActivityFileImports = {
    complete: vi.fn(async () => {
      order.push('complete')
    }),
    importFile: vi.fn(async (user, runId, path, bytes) => {
      order.push(`import ${path}`)
      return importFile(user, runId, path, bytes)
    }),
    recordFailed: vi.fn(async (_user, _run, key) => {
      order.push(`failed ${key}`)
    }),
    start: vi.fn(async () => {
      order.push('start')
      return 'run-1'
    }),
  }
  const deps: WahooSyncDeps = {
    auditInfo: vi.fn(),
    auditWarn: vi.fn(),
    client: {
      downloadFile: vi.fn(downloadFile),
      getAccessToken: vi.fn(async () => 'tok'),
      getWorkout: vi.fn(async (_token: string, id: number) => {
        order.push(`detail ${id}`)
        const answer = detail(id)
        if (answer instanceof Error) throw answer
        return answer
      }),
      isConnected: vi.fn(async () => connected),
      listWorkouts: vi.fn(async (_token: string, page: number): Promise<WahooAnswer<WahooWorkoutPage>> => {
        order.push(`list ${page}`)
        const next = queue.shift() ?? []
        if (next instanceof Error) throw next
        return {
          body: { page, per_page: WAHOO_PAGE_SIZE, total, workouts: next },
          rateLimit: limits.shift() ?? plenty,
        }
      }),
    },
    getSyncState: vi.fn(async () => state),
    getWorkouts: vi.fn(
      async (_user: string, ids: number[]) =>
        new Map(
          ids.flatMap((id): [number, WahooWorkoutRecord][] => (rows.has(id) ? [[id, rows.get(id)!]] : [])),
        ),
    ),
    imports,
    now: () => NOW,
    setWorkoutOutcome: vi.fn(async (_user, id, outcome) => {
      order.push(`settle ${id} ${outcome}`)
    }),
    upsertSyncState: vi.fn(async (_user, s) => {
      states.push(s)
    }),
  }
  return { deps, imports, order, states }
}

describe('workoutNeedsWork', () => {
  test('a workout never seen, failed under three times, or without a file for under three days', () => {
    expect(workoutNeedsWork(undefined, NOW)).toBe(true)
    expect(workoutNeedsWork(record('imported'), NOW)).toBe(false)
    expect(workoutNeedsWork(record('failed', { attempts: 2 }), NOW)).toBe(true)
    expect(workoutNeedsWork(record('failed', { attempts: 3 }), NOW)).toBe(false)
    expect(workoutNeedsWork(record('no_file', { updated_at: new Date('2026-05-30T12:00:00Z') }), NOW)).toBe(
      true,
    )
    expect(workoutNeedsWork(record('no_file', { updated_at: new Date('2026-05-29T11:00:00Z') }), NOW)).toBe(
      false,
    )
  })
})

describe('wahooImportPath', () => {
  test('names the file by id and a cleaned name', () => {
    expect(wahooImportPath({ id: 12, name: 'Morning / ride\n' })).toBe('wahoo/12 Morning ride.fit')
    expect(wahooImportPath({ id: 12, name: null })).toBe('wahoo/12.fit')
  })
})

describe('syncWahooWorkouts', () => {
  test('answers not_connected without a grant and touches nothing', async () => {
    const { deps, states } = setup({ connected: false })
    expect((await syncWahooWorkouts('alice', deps)).status).toBe('not_connected')
    expect(states).toEqual([])
  })

  test('a first sync walks every page and imports oldest first in one run', async () => {
    const { deps, imports, order, states } = setup({
      pages: [workouts(32, WAHOO_PAGE_SIZE), workouts(2, 2)],
      total: 32,
    })
    const result = await syncWahooWorkouts('alice', deps)
    expect(result).toEqual({
      status: 'success',
      workouts_failed: 0,
      workouts_found: 32,
      workouts_imported: 32,
      workouts_without_file: 0,
    })
    expect(imports.start).toHaveBeenCalledTimes(1)
    expect(order.slice(0, 6)).toEqual([
      'list 1',
      'list 2',
      'detail 1',
      'start',
      'import wahoo/1 Ride 1.fit',
      'settle 1 imported',
    ])
    expect(order.at(-1)).toBe('complete')
    expect(deps.client.downloadFile).toHaveBeenCalledWith('https://cdn.example/1.fit', expect.any(Number))
    expect(states.at(0)?.status).toBe('syncing')
    expect(states.at(-1)).toEqual({
      data_type: 'workouts',
      last_sync_time: NOW,
      provider: 'wahoo',
      status: 'idle',
    })
  })

  test('stops listing at the first page where every workout is settled', async () => {
    const rows = new Map(workouts(99, 2 * WAHOO_PAGE_SIZE - 1).map((w) => [w.id, record('imported')]))
    const { deps, order } = setup({
      pages: [workouts(100, WAHOO_PAGE_SIZE), workouts(70, WAHOO_PAGE_SIZE), workouts(40, WAHOO_PAGE_SIZE)],
      rows,
    })
    const result = await syncWahooWorkouts('alice', deps)
    expect(result.workouts_found).toBe(1)
    expect(order).toEqual([
      'list 1',
      'list 2',
      'detail 100',
      'start',
      'import wahoo/100 Ride 100.fit',
      'settle 100 imported',
      'complete',
    ])
  })

  test('opens no run when nothing is new', async () => {
    const rows = new Map([[5, record('imported')]])
    const { deps, imports } = setup({ pages: [[{ id: 5 }]], rows })
    expect((await syncWahooWorkouts('alice', deps)).status).toBe('success')
    expect(imports.start).not.toHaveBeenCalled()
    expect(deps.client.getWorkout).not.toHaveBeenCalled()
  })

  test('a workout without a file yet is settled as no_file without a run, and imported once it has one', async () => {
    const first = setup({
      detail: (id) => ({ body: { id, workout_summary: null }, rateLimit: plenty }),
      pages: [[{ id: 9 }]],
    })
    const result = await syncWahooWorkouts('alice', first.deps)
    expect(result.workouts_without_file).toBe(1)
    expect(first.order).toEqual(['list 1', 'detail 9', 'settle 9 no_file'])
    expect(first.imports.start).not.toHaveBeenCalled()

    const later = setup({
      pages: [[{ id: 9 }]],
      rows: new Map([[9, record('no_file', { updated_at: new Date('2026-05-31T12:00:00Z') })]]),
    })
    await syncWahooWorkouts('alice', later.deps)
    expect(later.order).toContain('settle 9 imported')
  })

  test('a failed workout is tried again until its third failure', async () => {
    const failing = setup({
      importFile: async () => ({ ok: true, outcome: 'failed' }),
      pages: [[{ id: 4 }, { id: 3 }]],
      rows: new Map([
        [4, record('failed', { attempts: 2 })],
        [3, record('failed', { attempts: 3 })],
      ]),
    })
    const result = await syncWahooWorkouts('alice', failing.deps)
    expect(result.workouts_failed).toBe(1)
    expect(failing.deps.client.getWorkout).toHaveBeenCalledTimes(1)
    expect(failing.order).toContain('settle 4 failed')
  })

  test('a download that fails records the workout as failed in the run and goes on', async () => {
    const { deps, order } = setup({
      downloadFile: async (url) => {
        if (url.endsWith('/2.fit')) throw new Error('CDN 404')
        return new Uint8Array([1])
      },
      pages: [[{ id: 2 }, { id: 1 }]],
    })
    const result = await syncWahooWorkouts('alice', deps)
    expect(result).toMatchObject({ status: 'success', workouts_failed: 1, workouts_imported: 1 })
    expect(order).toContain('failed wahoo:2')
    expect(order).toContain('settle 2 failed')
  })

  test('a workout Wahoo refuses is failed, an unauthorised pass is an error', async () => {
    const refused = setup({ detail: () => apiError(404), pages: [[{ id: 1 }]] })
    expect(await syncWahooWorkouts('alice', refused.deps)).toMatchObject({
      status: 'success',
      workouts_failed: 1,
    })

    const unauthorised = setup({ detail: () => apiError(401), pages: [[{ id: 1 }]] })
    const result = await syncWahooWorkouts('alice', unauthorised.deps)
    expect(result.status).toBe('error')
    expect(unauthorised.states.at(-1)).toMatchObject({ status: 'error' })
    expect(unauthorised.deps.setWorkoutOutcome).not.toHaveBeenCalled()
  })

  test('stops when the rate limit runs low and stores when to go on', async () => {
    const resetAt = new Date(NOW.getTime() + 240_000)
    let calls = 0
    const { deps, order, states } = setup({
      detail: (id) => {
        calls++
        return {
          body: { id, workout_summary: { file: { url: `https://cdn.example/${id}.fit` } } },
          rateLimit: { remaining: calls === 1 ? 5 : 2, resetAt },
        }
      },
      pages: [[{ id: 3 }, { id: 2 }, { id: 1 }]],
    })
    const result = await syncWahooWorkouts('alice', deps)
    expect(result).toMatchObject({ retry_after: resetAt, status: 'rate_limited', workouts_imported: 2 })
    expect(order).not.toContain('detail 3')
    expect(order.at(-1)).toBe('complete')
    expect(states.at(-1)).toEqual({
      data_type: 'workouts',
      last_sync_time: NOW,
      provider: 'wahoo',
      retry_after: resetAt,
      status: 'idle',
    })
    expect(deps.auditInfo).toHaveBeenCalled()
  })

  test('a 429 while listing stops before settling anything, so older workouts are not hidden', async () => {
    const resetAt = new Date(NOW.getTime() + 60_000)
    const { deps, states } = setup({
      pages: [workouts(40, WAHOO_PAGE_SIZE), apiError(429, { remaining: 0, resetAt })],
    })
    const result = await syncWahooWorkouts('alice', deps)
    expect(result).toMatchObject({ retry_after: resetAt, status: 'rate_limited', workouts_found: 0 })
    expect(deps.client.getWorkout).not.toHaveBeenCalled()
    expect(states.at(-1)?.retry_after).toEqual(resetAt)
  })

  test('a stored hold that has not passed skips the pass without touching the state', async () => {
    const retry_after = new Date(NOW.getTime() + 60_000)
    const { deps, states } = setup({
      state: { data_type: 'workouts', provider: 'wahoo', retry_after, status: 'idle' },
    })
    expect(await syncWahooWorkouts('alice', deps)).toMatchObject({ retry_after, status: 'skipped' })
    expect(deps.client.listWorkouts).not.toHaveBeenCalled()
    expect(states).toEqual([])
  })

  test('a passed hold lets the pass run', async () => {
    const { deps } = setup({
      state: {
        data_type: 'workouts',
        provider: 'wahoo',
        retry_after: new Date(NOW.getTime() - 1),
        status: 'idle',
      },
    })
    expect((await syncWahooWorkouts('alice', deps)).status).toBe('success')
  })

  test('a refused token is an error the pass reports', async () => {
    const { deps, states } = setup()
    vi.mocked(deps.client.getAccessToken).mockRejectedValue(
      Object.assign(new Error('Wahoo API 400 — invalid_grant'), {
        name: 'WahooApiError',
        rateLimit: {},
        status: 400,
        summary: 'invalid_grant',
      }),
    )
    const result = await syncWahooWorkouts('alice', deps)
    expect(result).toMatchObject({ error: 'Wahoo API 400 — invalid_grant', status: 'error' })
    expect(states.at(-1)).toEqual({
      data_type: 'workouts',
      error_message: 'Wahoo API 400 — invalid_grant',
      provider: 'wahoo',
      status: 'error',
    })
  })

  test('a run closed meanwhile ends the pass with an error and closes nothing twice', async () => {
    const { deps, imports } = setup({
      importFile: async () => ({ error: 'This import is no longer open', ok: false, runClosed: true }),
      pages: [[{ id: 1 }]],
    })
    expect((await syncWahooWorkouts('alice', deps)).status).toBe('error')
    expect(deps.setWorkoutOutcome).not.toHaveBeenCalled()
    expect(imports.complete).toHaveBeenCalledTimes(1)
  })

  test('a duplicate counts as imported', async () => {
    const { deps } = setup({
      importFile: async () => ({ ok: true, outcome: 'duplicate' }),
      pages: [[{ id: 1 }]],
    })
    expect(await syncWahooWorkouts('alice', deps)).toMatchObject({ workouts_imported: 1 })
    expect(deps.setWorkoutOutcome).toHaveBeenCalledWith('alice', 1, 'imported')
  })
})
