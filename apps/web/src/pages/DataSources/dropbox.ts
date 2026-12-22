import type { DropboxSyncStart } from '@aurboda/api-spec'

/** Why a folder path the user typed would be refused, or null when the server takes it. */
export const dropboxFolderError = (input: string): string | null =>
  input.trim().startsWith('/') ? null : 'A Dropbox folder starts with /, e.g. /Apps/WahooFitness'

/** The line shown after "Sync now", or null while the pass runs and the status bar says so. */
export const dropboxSyncStartText = (status: DropboxSyncStart | undefined): string | null => {
  if (status === 'already_syncing') return 'A sync is already running.'
  if (status === 'not_connected') return 'Dropbox is not connected.'
  return null
}
