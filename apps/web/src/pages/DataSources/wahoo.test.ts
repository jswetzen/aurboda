import type { ProviderSyncStatus } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { wahooHoldUntil, wahooSyncStartText } from './wahoo'

describe('wahooSyncStartText', () => {
  test('says nothing for a started sync', () => {
    expect(wahooSyncStartText('syncing')).toBeNull()
    expect(wahooSyncStartText(undefined)).toBeNull()
  })

  test('explains a sync that did not start', () => {
    expect(wahooSyncStartText('already_syncing')).toBe('A sync is already running.')
    expect(wahooSyncStartText('not_connected')).toBe('Wahoo is not connected.')
  })
})

describe('wahooHoldUntil', () => {
  const now = new Date('2026-06-01T12:00:00Z')
  const state = (retry_after: string | null): ProviderSyncStatus => ({
    error_message: null,
    last_sync_time: null,
    provider: 'wahoo',
    retry_after,
    status: 'idle',
  })

  test('is the rate-limit hold while it lies ahead', () => {
    expect(wahooHoldUntil([state('2026-06-01T12:30:00Z')], now)).toEqual(new Date('2026-06-01T12:30:00Z'))
  })

  test('is null without a hold, or once it has passed', () => {
    expect(wahooHoldUntil(undefined, now)).toBeNull()
    expect(wahooHoldUntil([state(null)], now)).toBeNull()
    expect(wahooHoldUntil([state('2026-06-01T11:00:00Z')], now)).toBeNull()
  })
})
