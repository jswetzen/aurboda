import type { ProviderSyncStatus } from '@aurboda/api-spec'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'preact/hooks'

import {
  completeOAuth,
  disconnectDropbox,
  fetchDropboxFolder,
  fetchDropboxSyncStatus,
  fetchUserSettings,
  getDropboxConnectUrl,
  syncDropbox,
  updateDropboxFolder,
} from '../../state/api'
import { auth } from '../../state/auth'
import { dropboxFolderError, dropboxSyncStartText } from './dropbox'
import { callbackErrorText, useOAuthCompletion } from './oauthReturn'
import {
  type DataTypeItem,
  DataTypesList,
  LoginRequiredToFinish,
  OAuthFinishLines,
  type SaveStatus,
  SaveStatusIndicator,
  StatusBanner,
  SyncIntervalField,
  SyncStatusBar,
} from './shared'
import { invalidateSourceQueries } from './sourceQueries'
import './style.css'
import { refetchWhileSyncing } from './syncPolling'

const DATA_TYPES: DataTypeItem[] = [
  { label: 'Activities from FIT, GPX and TCX files (gzipped or not) in one folder and its subfolders' },
  { label: 'Heart rate, cadence, power, speed and elevation samples' },
  { label: 'GPS routes and locations' },
]

const completeDropbox = (code: string, state: string) => completeOAuth('dropbox', code, state)

function DropboxConnection({
  isConnected,
  isConfigured,
  accountEmail,
  onChanged,
}: {
  isConnected: boolean
  isConfigured: boolean
  accountEmail: string | undefined
  onChanged: () => Promise<void>
}) {
  const [error, setError] = useState<string | null>(() => callbackErrorText('Dropbox'))
  const [disconnecting, setDisconnecting] = useState(false)
  const finishing = useOAuthCompletion({
    complete: completeDropbox,
    onChanged,
    provider: 'dropbox',
    providerName: 'Dropbox',
    setError,
  })

  const handleConnect = useCallback(async () => {
    try {
      window.location.href = await getDropboxConnectUrl()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start the Dropbox connection')
    }
  }, [])

  const handleDisconnect = useCallback(async () => {
    setDisconnecting(true)
    try {
      await disconnectDropbox()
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
          <p class="connected-status">Connected{accountEmail ? ` as ${accountEmail}` : ''}</p>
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
            Connect Dropbox
          </button>
          <p class="field-description warning">
            Dropbox is not configured on the server. Ask your administrator to set the Dropbox app key and
            secret in server settings.
          </p>
        </>
      ) : (
        <>
          <button type="button" class="connect-button" onClick={handleConnect}>
            Connect Dropbox
          </button>
          <p class="field-description">
            You will be redirected to Dropbox to let Aurboda read your files. Aurboda only reads the folder
            you choose below, and never writes to your Dropbox.
          </p>
        </>
      )}
      <OAuthFinishLines error={error} finishing={finishing} providerName="Dropbox" />
    </section>
  )
}

function DropboxFolderField({ folderPath }: { folderPath: string }) {
  const queryClient = useQueryClient()
  const [value, setValue] = useState(folderPath)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ status: 'idle' })
  useEffect(() => setValue(folderPath), [folderPath])

  const save = useCallback(async () => {
    if (value.trim() === folderPath) return
    const invalid = dropboxFolderError(value)
    if (invalid) {
      setSaveStatus({ error: invalid, status: 'error' })
      return
    }
    setSaveStatus({ status: 'saving' })
    try {
      queryClient.setQueryData(['dropboxFolder'], await updateDropboxFolder(value))
      setSaveStatus({ status: 'saved' })
    } catch (err) {
      setSaveStatus({ error: err instanceof Error ? err.message : 'Failed to save', status: 'error' })
    }
  }, [folderPath, queryClient, value])

  return (
    <section class="settings-section">
      <div class="section-header-row">
        <h2>Folder</h2>
        <SaveStatusIndicator state={saveStatus} />
      </div>
      <div class="form-field">
        <input
          type="text"
          value={value}
          onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          onBlur={save}
          placeholder="/Apps/WahooFitness"
        />
        <p class="field-description">
          The folder whose activity files are imported, with its subfolders. Wahoo app: Settings → Connected
          apps → Dropbox; rides land in <code>/Apps/WahooFitness</code>. Saves automatically when you leave
          the field; a new folder is read from the start at the next sync.
        </p>
      </div>
    </section>
  )
}

function DropboxSyncSection({
  syncStates,
  syncStatusLoading,
}: {
  syncStates: ProviderSyncStatus[] | undefined
  syncStatusLoading: boolean
}) {
  const queryClient = useQueryClient()
  const [message, setMessage] = useState<string | null>(null)

  const handleSyncNow = useCallback(async () => {
    setMessage(null)
    const response = await syncDropbox()
    setMessage(dropboxSyncStartText(response.status))
    await queryClient.invalidateQueries({ queryKey: ['dropboxSyncStatus'] })
  }, [queryClient])

  return (
    <section class="settings-section">
      <SyncStatusBar states={syncStates} isLoading={syncStatusLoading} onSyncNow={handleSyncNow} />
      {message && <p class="garmin-sync-message">{message}</p>}
      <p class="field-description">
        Each sync that finds new files shows in the{' '}
        <a href="/data-sources/import/activity_files">activity files import history</a>.
      </p>
    </section>
  )
}

export function DropboxSource() {
  const isLoggedIn = auth.value.token
  const queryClient = useQueryClient()

  const { data: userSettings, isLoading } = useQuery({
    enabled: !!isLoggedIn,
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })
  const isConnected = userSettings?.dropbox_connected ?? false
  const isConfigured = userSettings?.dropbox_configured ?? false

  const { data: folder } = useQuery({
    enabled: !!isLoggedIn,
    queryFn: fetchDropboxFolder,
    queryKey: ['dropboxFolder'],
  })

  const { data: syncStatusData, isLoading: syncStatusLoading } = useQuery({
    enabled: !!isLoggedIn && isConnected,
    queryFn: fetchDropboxSyncStatus,
    queryKey: ['dropboxSyncStatus'],
    refetchInterval: (query) => refetchWhileSyncing(query.state.data),
  })

  const refresh = useCallback(async () => {
    await invalidateSourceQueries(queryClient)
    await queryClient.invalidateQueries({ queryKey: ['dropboxFolder'] })
    await queryClient.invalidateQueries({ queryKey: ['dropboxSyncStatus'] })
  }, [queryClient])

  if (!isLoggedIn) return <LoginRequiredToFinish provider="dropbox" providerName="Dropbox" />

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Dropbox</h1>
      </div>

      <div class="data-source-detail">
        <p class="source-description">
          Apps such as{' '}
          <a href="https://www.wahoofitness.com/" target="_blank" rel="noopener noreferrer">
            Wahoo
          </a>{' '}
          save every finished workout as a file in your{' '}
          <a href="https://www.dropbox.com/" target="_blank" rel="noopener noreferrer">
            Dropbox
          </a>
          . Aurboda checks the folder you choose in the background and imports each new file the same way as
          an activity file upload; a file it has seen before is not imported twice. The first sync imports
          everything already in the folder.
        </p>

        <DataTypesList types={DATA_TYPES} />
        <StatusBanner
          connected={isConnected}
          label={isConnected ? 'Dropbox is connected' : 'Dropbox not connected'}
        />

        <div class="links-row">
          <a
            href="https://github.com/fiddur/aurboda/blob/develop/docs/dropbox.md"
            target="_blank"
            rel="noopener noreferrer"
            class="doc-link"
          >
            Dropbox integration documentation
          </a>
        </div>

        {isConnected && (
          <DropboxSyncSection syncStates={syncStatusData?.states} syncStatusLoading={syncStatusLoading} />
        )}

        {isLoading ? (
          <div class="loading">Loading...</div>
        ) : (
          <>
            <DropboxConnection
              accountEmail={folder?.account_email}
              isConfigured={isConfigured}
              isConnected={isConnected}
              onChanged={refresh}
            />
            {folder && <DropboxFolderField folderPath={folder.folder_path} />}
            <SyncIntervalField provider="dropbox" />
          </>
        )}
      </div>
    </div>
  )
}
