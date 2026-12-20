import type { WahooSyncStart } from '@aurboda/api-spec'

import type { SyncState } from '../db/index.ts'
import type { WahooClient } from '../integrations/wahoo/client.ts'
import type { WahooSyncResult } from '../integrations/wahoo/sync.ts'

import { WAHOO_PROVIDER } from '../integrations/wahoo/client.ts'
import { WAHOO_DATA_TYPE } from '../integrations/wahoo/sync.ts'

export interface WahooServiceDeps {
  client: Pick<WahooClient, 'disconnect' | 'isConnected'>
  /** One pass over the workouts (`syncWahooWorkouts` with its deps). */
  runPass: (user: string) => Promise<WahooSyncResult>
  /** `resetProviderSyncState(user, 'wahoo')`: forgets the sync state, keeps the settled workouts. */
  resetSyncState: (user: string) => Promise<void>
  /** Forgets how far the history listing got, so a reconnected account is walked from the start. */
  deleteHistory: (user: string) => Promise<void>
  /** Drops the Wahoo user mapping, so webhook events for that account no longer reach the user. */
  deleteUserMapping: (user: string) => Promise<unknown>
  /** The sync states as the status routes show them, a stale `syncing` already read as idle. */
  getVisibleSyncStates: (user: string, provider: string) => Promise<SyncState[]>
}

export const createWahooService = (deps: WahooServiceDeps) => {
  const running = new Map<string, Promise<WahooSyncResult>>()

  const isSyncing = async (user: string): Promise<boolean> =>
    running.has(user) ||
    (await deps.getVisibleSyncStates(user, WAHOO_PROVIDER)).some(
      (state) => state.data_type === WAHOO_DATA_TYPE && state.status === 'syncing',
    )

  const run = (user: string): Promise<WahooSyncResult> => {
    const pass = deps.runPass(user).finally(() => running.delete(user))
    running.set(user, pass)
    return pass
  }

  return {
    /** Starts a pass in the background unless one is running or Wahoo is not connected. */
    async startSync(user: string): Promise<WahooSyncStart> {
      if (!(await deps.client.isConnected(user))) return 'not_connected'
      if (await isSyncing(user)) return 'already_syncing'
      void run(user).catch(() => undefined)
      return 'syncing'
    },

    /** Runs a pass to its end, for the scheduler; null when one is running already. */
    async syncNow(user: string): Promise<WahooSyncResult | null> {
      if (await isSyncing(user)) return null
      return run(user)
    },

    isConnected: (user: string) => deps.client.isConnected(user),

    async disconnect(user: string): Promise<void> {
      await deps.client.disconnect(user)
      await deps.deleteUserMapping(user)
      await deps.resetSyncState(user)
      await deps.deleteHistory(user)
    },
  }
}

export type WahooService = ReturnType<typeof createWahooService>
