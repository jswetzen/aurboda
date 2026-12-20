import type { WahooSyncStatusResponse } from '@aurboda/api-spec'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'preact/hooks'

import {
  completeOAuth,
  disconnectWahoo,
  fetchUserSettings,
  fetchWahooSyncStatus,
  getWahooConnectUrl,
  syncWahoo,
} from '../../state/api'
import { auth } from '../../state/auth'
import { callbackErrorText, useOAuthCompletion } from './oauthReturn'
import {
  type DataTypeItem,
  DataTypesList,
  LoginRequiredToFinish,
  OAuthFinishLines,
  StatusBanner,
  SyncIntervalField,
  SyncStatusBar,
} from './shared'
import { invalidateSourceQueries } from './sourceQueries'
import './style.css'
import { refetchWhileSyncing } from './syncPolling'
import { wahooHistoryText, wahooHoldUntil, wahooSyncStartText } from './wahoo'

const DATA_TYPES: DataTypeItem[] = [
  { label: 'Workouts recorded with Wahoo devices and apps, from their FIT files' },
  { label: 'Heart rate, cadence, power, speed and elevation samples' },
  { label: 'GPS routes and locations' },
]

const completeWahoo = (code: string, state: string) => completeOAuth('wahoo', code, state)

function WahooConnection({
  isConnected,
  isConfigured,
  onChanged,
}: {
  isConnected: boolean
  isConfigured: boolean
  onChanged: () => Promise<void>
}) {
  const [error, setError] = useState<string | null>(() => callbackErrorText('Wahoo'))
  const [disconnecting, setDisconnecting] = useState(false)
  const finishing = useOAuthCompletion({
    complete: completeWahoo,
    onChanged,
    provider: 'wahoo',
    providerName: 'Wahoo',
    setError,
  })

  const handleConnect = useCallback(async () => {
    try {
      window.location.href = await getWahooConnectUrl()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start the Wahoo connection')
    }
  }, [])

  const handleDisconnect = useCallback(async () => {
    setDisconnecting(true)
    try {
      await disconnectWahoo()
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect')
    } finally {
      setDisconnecting(false)
    }
  }, [onChanged])

  return (
    <section class="settings-section">
      <h2>Connection</h2>
      {isConnected ? (
        <div class="garmin-connected-actions">
          <p class="connected-status">Connected</p>
          <button
            type="button"
            class="connect-button disconnect-button"
            disabled={disconnecting}
            onClick={handleDisconnect}
          >
            {disconnecting ? 'Disconnecting...' : 'Disconnect'}
          </button>
        </div>
      ) : !isConfigured ? (
        <>
          <button type="button" class="connect-button" disabled>
            Connect Wahoo
          </button>
          <p class="field-description warning">
            Wahoo is not configured on the server. Ask your administrator to set the Wahoo client ID and
            secret in server settings.
          </p>
        </>
      ) : (
        <>
          <button type="button" class="connect-button" onClick={handleConnect}>
            Connect Wahoo
          </button>
          <p class="field-description">
            You will be redirected to Wahoo to let Aurboda read your profile and workouts. Aurboda never
            writes to your Wahoo account.
          </p>
        </>
      )}
      <OAuthFinishLines error={error} finishing={finishing} providerName="Wahoo" />
    </section>
  )
}

function WahooSyncSection({
  syncStatus,
  syncStatusLoading,
}: {
  syncStatus: WahooSyncStatusResponse | undefined
  syncStatusLoading: boolean
}) {
  const queryClient = useQueryClient()
  const [message, setMessage] = useState<string | null>(null)
  const syncStates = syncStatus?.states
  const holdUntil = wahooHoldUntil(syncStates, new Date())
  const historyText = wahooHistoryText(syncStatus?.history_complete, syncStatus?.history_next_page)

  const handleSyncNow = useCallback(async () => {
    setMessage(null)
    const response = await syncWahoo()
    setMessage(wahooSyncStartText(response.status))
    await queryClient.invalidateQueries({ queryKey: ['wahooSyncStatus'] })
  }, [queryClient])

  return (
    <section class="settings-section">
      <SyncStatusBar states={syncStates} isLoading={syncStatusLoading} onSyncNow={handleSyncNow} />
      {message && <p class="garmin-sync-message">{message}</p>}
      {historyText && <p class="field-description">{historyText}</p>}
      {holdUntil && (
        <p class="field-description">
          Wahoo's rate limit was reached; the next sync goes on after {holdUntil.toLocaleTimeString()}.
        </p>
      )}
      <p class="field-description">
        Each sync that finds new workouts shows in the{' '}
        <a href="/data-sources/import/activity_files">activity files import history</a>. Wahoo limits how
        often a server may ask for workouts, so a long history fills in over several syncs.
      </p>
    </section>
  )
}

export function WahooSource() {
  const isLoggedIn = auth.value.token
  const queryClient = useQueryClient()

  const { data: userSettings, isLoading } = useQuery({
    enabled: !!isLoggedIn,
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })
  const isConnected = userSettings?.wahoo_connected ?? false
  const isConfigured = userSettings?.wahoo_configured ?? false

  const { data: syncStatusData, isLoading: syncStatusLoading } = useQuery({
    enabled: !!isLoggedIn && isConnected,
    queryFn: fetchWahooSyncStatus,
    queryKey: ['wahooSyncStatus'],
    refetchInterval: (query) => refetchWhileSyncing(query.state.data),
  })

  const refresh = useCallback(async () => {
    await invalidateSourceQueries(queryClient)
    await queryClient.invalidateQueries({ queryKey: ['wahooSyncStatus'] })
  }, [queryClient])

  if (!isLoggedIn) return <LoginRequiredToFinish provider="wahoo" providerName="Wahoo" />

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Wahoo</h1>
      </div>

      <div class="data-source-detail">
        <p class="source-description">
          Rides and other workouts recorded with{' '}
          <a href="https://www.wahoofitness.com/" target="_blank" rel="noopener noreferrer">
            Wahoo
          </a>{' '}
          devices and apps are kept in your Wahoo account. Aurboda checks it in the background and imports
          each new workout's FIT file the same way as an activity file upload; a file it has seen before is
          not imported twice. The first sync imports your whole Wahoo history.
        </p>

        <DataTypesList types={DATA_TYPES} />
        <StatusBanner
          connected={isConnected}
          label={isConnected ? 'Wahoo is connected' : 'Wahoo not connected'}
        />

        <div class="links-row">
          <a
            href="https://github.com/fiddur/aurboda/blob/develop/docs/wahoo.md"
            target="_blank"
            rel="noopener noreferrer"
            class="doc-link"
          >
            Wahoo integration documentation
          </a>
        </div>

        {isConnected && (
          <WahooSyncSection syncStatus={syncStatusData} syncStatusLoading={syncStatusLoading} />
        )}

        {isLoading ? (
          <div class="loading">Loading...</div>
        ) : (
          <>
            <WahooConnection isConfigured={isConfigured} isConnected={isConnected} onChanged={refresh} />
            <SyncIntervalField provider="wahoo" />
          </>
        )}
      </div>
    </div>
  )
}
