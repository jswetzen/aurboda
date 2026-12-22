import type { WithingsSyncResult } from '@aurboda/api-spec'

import { subDays } from 'date-fns'

import type { WithingsClient } from '../integrations/withings/client.ts'
import type { WithingsSyncOptions } from '../integrations/withings/sync.ts'
import type { ActivityNotifier } from './deduction-queue.ts'

import { getSyncState } from '../db/index.ts'
import {
  syncWithingsMeasurements,
  WITHINGS_DATA_TYPE,
  WITHINGS_WINDOW_DAYS,
} from '../integrations/withings/sync.ts'

export interface WithingsSyncServiceDeps {
  getSyncState: typeof getSyncState
  syncMeasurements: typeof syncWithingsMeasurements
  now: () => Date
}

const defaultDeps: WithingsSyncServiceDeps = {
  getSyncState,
  now: () => new Date(),
  syncMeasurements: (...args) => syncWithingsMeasurements(...args),
}

/**
 * The one Withings sync for REST, MCP and notifications: null when the user has not connected Withings. When it
 * wrote anything, deduction rules (and the metrics computed from body measurements) run over the span it covered.
 */
export const syncWithingsForUser = async (
  user: string,
  withings: WithingsClient,
  options: WithingsSyncOptions,
  notifier?: ActivityNotifier,
  deps: WithingsSyncServiceDeps = defaultDeps,
): Promise<WithingsSyncResult | null> => {
  if (!(await withings.isConnected(user))) return null
  const now = deps.now()
  const prior = await deps.getSyncState(user, 'withings', WITHINGS_DATA_TYPE)
  const result = await deps.syncMeasurements(user, withings, options)
  if (notifier && result.status === 'success' && result.points_written > 0) {
    const firstSync = options.fullResync || !prior?.last_sync_time
    const starts = firstSync
      ? [options.startDate ?? subDays(now, WITHINGS_WINDOW_DAYS)]
      : [prior!.last_sync_time!, ...(options.notifiedWindow ? [options.notifiedWindow.start] : [])]
    notifier(user, '*', new Date(Math.min(...starts.map(Number))), now)
  }
  return result
}
