import type { ProviderSyncStatus, UserSettingsResponse, WithingsPushStatus } from '@aurboda/api-spec'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'preact/hooks'

import {
  completeOAuth,
  disconnectWithings,
  fetchUserSettings,
  fetchWithingsSyncStatus,
  getWithingsConnectUrl,
  subscribeWithingsPush,
  syncWithings,
} from '../../state/api'
import { auth } from '../../state/auth'
import { callbackErrorText, useOAuthCompletion } from './oauthReturn'
import {
  type DataTypeItem,
  DataTypesList,
  LoginRequiredToFinish,
  OAuthFinishLines,
  StaleAlertField,
  StatusBanner,
  SyncIntervalField,
  SyncStatusBar,
} from './shared'
import { invalidateSourceQueries } from './sourceQueries'
import './style.css'

const DATA_TYPES: DataTypeItem[] = [
  { label: 'Weight', href: '/metric/weight' },
  { label: 'Body fat, lean mass, water and bone mass', href: '/metric/body_fat' },
  { label: 'Height', href: '/metric/height' },
  { label: 'Blood pressure', href: '/metric/blood_pressure_systolic' },
  { label: 'Heart rate (spot measurements)', href: '/metric/heart_rate' },
  { label: 'SpO2', href: '/metric/spo2' },
  { label: 'Body temperature', href: '/metric/body_temperature' },
  { label: 'VO2 max', href: '/metric/vo2_max' },
]

const WITHINGS_DEFAULT_INTERVAL_MINUTES = 60

const completeWithings = (code: string, state: string) => completeOAuth('withings', code, state)

const DISCONNECT_CONFIRMATION =
  'Disconnect Withings? Aurboda cancels its notifications, forgets the authorization and stops syncing; you will need to connect again to resume. Data already synced is kept.'

const pushText = (push: WithingsPushStatus | undefined): string => {
  if (!push || push.status === 'unknown') return 'Push notifications: not set up yet'
  if (push.status === 'subscribed') return 'Push notifications: subscribed'
  return `Push notifications: failed${push.error ? ` (${push.error})` : ''}`
}

function WithingsPush({ push }: { push: WithingsPushStatus | undefined }) {
  const queryClient = useQueryClient()
  const [retrying, setRetrying] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleRetry = useCallback(async () => {
    setRetrying(true)
    setError(null)
    try {
      await subscribeWithingsPush()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Subscription failed')
    } finally {
      setRetrying(false)
      await queryClient.invalidateQueries({ queryKey: ['withingsSyncStatus'] })
    }
  }, [queryClient])

  return (
    <section class="settings-section">
      <h2>Push notifications</h2>
      <p class={`field-description${push?.status === 'failed' ? ' warning' : ''}`}>{pushText(push)}</p>
      {push?.status !== 'subscribed' && (
        <>
          <button type="button" class="connect-button" disabled={retrying} onClick={handleRetry}>
            {retrying ? 'Subscribing...' : 'Retry push subscription'}
          </button>
          <p class="field-description">
            Withings checks the notification address when Aurboda subscribes, so it must be reachable from the
            internet. Without push, new measurements still arrive with the regular sync.
          </p>
        </>
      )}
      {error && <p class="field-description warning">{error}</p>}
    </section>
  )
}

function WithingsConnection({
  userSettings,
  syncStates,
  syncStatusLoading,
  push,
}: {
  userSettings: UserSettingsResponse
  syncStates: ProviderSyncStatus[] | undefined
  syncStatusLoading: boolean
  push: WithingsPushStatus | undefined
}) {
  const queryClient = useQueryClient()
  const isConnected = userSettings.withings_connected ?? false

  const [syncStatus, setSyncStatus] = useState<'idle' | 'syncing' | 'done' | 'error'>('idle')
  const [syncMessage, setSyncMessage] = useState<string>('')
  const [disconnecting, setDisconnecting] = useState(false)
  const [connectError, setConnectError] = useState<string | null>(() => callbackErrorText('Withings'))

  const refreshConnection = useCallback(async () => {
    await invalidateSourceQueries(queryClient)
    await queryClient.invalidateQueries({ queryKey: ['withingsSyncStatus'] })
  }, [queryClient])

  const finishing = useOAuthCompletion({
    complete: completeWithings,
    onChanged: refreshConnection,
    provider: 'withings',
    providerName: 'Withings',
    setError: setConnectError,
  })

  const handleConnect = useCallback(async () => {
    try {
      window.location.href = await getWithingsConnectUrl()
    } catch (err) {
      setSyncStatus('error')
      setSyncMessage(err instanceof Error ? err.message : 'Failed to start Withings connection')
    }
  }, [])

  const handleSyncNow = useCallback(async () => {
    await syncWithings(false)
    await queryClient.invalidateQueries({ queryKey: ['withingsSyncStatus'] })
  }, [queryClient])

  const handleFullResync = useCallback(async () => {
    setSyncStatus('syncing')
    setSyncMessage('')
    try {
      const response = await syncWithings(true)
      if (response.result?.status === 'success') {
        setSyncStatus('done')
        setSyncMessage(
          `Wrote ${response.result.points_written} measurements; older years follow in the background`,
        )
      } else {
        setSyncStatus('error')
        setSyncMessage(response.result?.error ?? response.error ?? 'Sync failed')
      }
      await queryClient.invalidateQueries()
    } catch (err) {
      setSyncStatus('error')
      setSyncMessage(err instanceof Error ? err.message : 'Sync failed')
    }
  }, [queryClient])

  const handleDisconnect = useCallback(async () => {
    if (!confirm(DISCONNECT_CONFIRMATION)) return
    setDisconnecting(true)
    try {
      await disconnectWithings()
      await refreshConnection()
    } catch (err) {
      setSyncStatus('error')
      setSyncMessage(err instanceof Error ? err.message : 'Disconnect failed')
    } finally {
      setDisconnecting(false)
    }
  }, [refreshConnection])

  return (
    <>
      <StatusBanner
        connected={isConnected}
        label={isConnected ? 'Withings is connected' : 'Withings not connected'}
      />

      {isConnected && (
        <SyncStatusBar states={syncStates} isLoading={syncStatusLoading} onSyncNow={handleSyncNow} />
      )}

      <section class="settings-section">
        <h2>Connection</h2>

        {isConnected ? (
          <div class="oura-connected-row">
            <p class="connected-status">Connected</p>
            <button
              type="button"
              class="connect-button oura-resync-button"
              disabled={syncStatus === 'syncing'}
              onClick={handleFullResync}
            >
              {syncStatus === 'syncing' ? 'Syncing...' : 'Full Re-sync'}
            </button>
            <button
              type="button"
              class="connect-button disconnect-button"
              disabled={disconnecting}
              onClick={handleDisconnect}
            >
              {disconnecting ? 'Disconnecting...' : 'Disconnect'}
            </button>
            {syncMessage && <span class={`oura-sync-message ${syncStatus}`}>{syncMessage}</span>}
          </div>
        ) : userSettings.withings_configured === false ? (
          <>
            <button type="button" class="connect-button" disabled>
              Connect Withings
            </button>
            <p class="field-description warning">
              Withings OAuth is not configured on the server. Ask your administrator to set the Withings
              Client ID and Client Secret in Admin Settings.
            </p>
          </>
        ) : (
          <>
            <button type="button" class="connect-button" onClick={handleConnect}>
              Connect Withings
            </button>
            <p class="field-description">
              Click to authorize Aurboda to read your Withings measurements. You will be redirected to
              Withings to grant permission.
            </p>
            {syncStatus === 'error' && syncMessage && <p class="field-description warning">{syncMessage}</p>}
          </>
        )}
        <OAuthFinishLines error={connectError} finishing={finishing} providerName="Withings" />
      </section>
      {isConnected && <WithingsPush push={push} />}
      <SyncIntervalField provider="withings" defaultMinutes={WITHINGS_DEFAULT_INTERVAL_MINUTES} />
      <StaleAlertField sourceId="withings" />
    </>
  )
}

export function WithingsSource() {
  const isLoggedIn = auth.value.token

  const { data: userSettings, isLoading } = useQuery({
    enabled: !!isLoggedIn,
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })

  const isConnected = userSettings?.withings_connected ?? false

  const { data: syncStatusData, isLoading: syncStatusLoading } = useQuery({
    enabled: !!isLoggedIn && isConnected,
    queryFn: fetchWithingsSyncStatus,
    queryKey: ['withingsSyncStatus'],
  })

  if (!isLoggedIn) return <LoginRequiredToFinish provider="withings" providerName="Withings" />

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Withings</h1>
      </div>

      <div class="data-source-detail">
        <p class="source-description">
          <a href="https://www.withings.com/" target="_blank" rel="noopener noreferrer">
            Withings
          </a>{' '}
          scales, blood pressure monitors and thermometers. Aurboda reads your measurements through the
          Withings API, and Withings notifies Aurboda when a new one arrives.
        </p>

        <DataTypesList types={DATA_TYPES} />

        <div class="links-row">
          <a
            href="https://github.com/fiddur/aurboda/blob/develop/docs/withings.md"
            target="_blank"
            rel="noopener noreferrer"
            class="doc-link"
          >
            Withings integration documentation
          </a>
        </div>

        {isLoading ? (
          <div class="loading">Loading...</div>
        ) : userSettings ? (
          <WithingsConnection
            userSettings={userSettings}
            syncStates={syncStatusData?.states}
            syncStatusLoading={syncStatusLoading}
            push={syncStatusData?.push}
          />
        ) : null}

        <section class="settings-section">
          <h2>Import your export</h2>
          <p class="field-description">
            <a href="/data-sources/import/withings">Import your Withings data export</a>: works without
            connecting, and skips data already synced.
          </p>
        </section>
      </div>
    </div>
  )
}
