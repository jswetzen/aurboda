/**
 * One pass over the chosen Dropbox folder: list what changed since the stored cursor (everything on
 * the first pass), download each activity file and send it through an archive import of the source
 * `activity_files`, one run per pass, so it lands exactly as a manual upload and shows in the import
 * history. The cursor is stored only once every file of its page is handled, so a pass cut short
 * lists those files again; the importer recognises a file it has seen by its content.
 */
import {
  type ArchiveImportOutcome,
  archiveImportSourceInfo,
  classifyArchivePath,
  type ImportArchiveFileBody,
} from '@aurboda/api-spec'

import type { DropboxFolder, SyncState } from '../../db/index.ts'
import type { ArchiveImportDeps } from '../../services/archive-imports/index.ts'
import type { auditInfo, auditWarn } from '../../services/audit-log.ts'
import type { DropboxClient, DropboxEntry, DropboxFileEntry, DropboxListPage } from './client.ts'

import { MAX_ACTIVITY_FILE_BYTES } from '../../services/activity-files/parse.ts'
import {
  completeArchiveImport,
  importArchiveFile,
  startArchiveImport,
} from '../../services/archive-imports/index.ts'
import { DROPBOX_PROVIDER, isDropboxApiError } from './client.ts'

export const DROPBOX_DATA_TYPE = 'files'

export interface DropboxImports {
  /** Opens the run the pass's files go into; answers its id. */
  start: (user: string) => Promise<string>
  importFile: (
    user: string,
    runId: string,
    path: string,
    bytes: Uint8Array,
  ) => Promise<{ ok: true; outcome: ArchiveImportOutcome } | { ok: false; error: string; runClosed: boolean }>
  recordFailed: (user: string, runId: string, key: string, message: string) => Promise<void>
  complete: (user: string, runId: string) => Promise<void>
}

export interface DropboxSyncDeps {
  client: Pick<
    DropboxClient,
    'download' | 'getAccessToken' | 'isConnected' | 'listFolder' | 'listFolderContinue'
  >
  getFolder: (user: string) => Promise<DropboxFolder>
  setCursor: (user: string, folderPath: string, cursor: string | null) => Promise<boolean>
  upsertSyncState: (user: string, state: SyncState) => Promise<void>
  imports: DropboxImports
  auditInfo: typeof auditInfo
  auditWarn: typeof auditWarn
  now: () => Date
}

export interface DropboxSyncResult {
  status: 'success' | 'error' | 'not_connected'
  files_found: number
  files_imported: number
  files_failed: number
  error?: string
}

const activityFiles = archiveImportSourceInfo('activity_files')

const isActivityFile = (entry: DropboxEntry): entry is DropboxFileEntry =>
  entry['.tag'] === 'file' && classifyArchivePath(activityFiles, entry.path_display ?? entry.name) === 'item'

/** The activity files of a page that are small enough to import; the rest are audited and left out. */
export const importableFiles = (
  entries: DropboxEntry[],
  warnOversized: (file: DropboxFileEntry) => void,
): DropboxFileEntry[] =>
  entries.filter(isActivityFile).filter((file) => {
    if (file.size <= MAX_ACTIVITY_FILE_BYTES) return true
    warnOversized(file)
    return false
  })

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const isPathNotFound = (error: unknown): boolean =>
  isDropboxApiError(error) && error.status === 409 && error.summary.startsWith('path/not_found')

const isCursorReset = (error: unknown): boolean =>
  isDropboxApiError(error) && error.status === 409 && error.summary.startsWith('reset')

const isAuthFailure = (error: unknown): boolean => isDropboxApiError(error) && error.status === 401

const syncState = (status: SyncState['status'], extra: Partial<SyncState> = {}): SyncState => ({
  data_type: DROPBOX_DATA_TYPE,
  provider: DROPBOX_PROVIDER,
  status,
  ...extra,
})

export const syncDropboxFolder = async (user: string, deps: DropboxSyncDeps): Promise<DropboxSyncResult> => {
  const counts = { files_failed: 0, files_found: 0, files_imported: 0 }
  if (!(await deps.client.isConnected(user))) return { ...counts, status: 'not_connected' }

  await deps.upsertSyncState(user, syncState('syncing'))
  const folder = await deps.getFolder(user)
  let runId: string | null = null

  try {
    const token = await deps.client.getAccessToken(user)
    const firstPage = async (): Promise<DropboxListPage> => {
      if (!folder.cursor) return deps.client.listFolder(token, folder.folder_path)
      try {
        return await deps.client.listFolderContinue(token, folder.cursor)
      } catch (error) {
        if (!isCursorReset(error)) throw error
        deps.auditInfo(user, 'sync', 'Dropbox reset the folder cursor; listing the folder from the start')
        return deps.client.listFolder(token, folder.folder_path)
      }
    }

    const importOne = async (run: string, file: DropboxFileEntry): Promise<void> => {
      const path = file.path_display ?? file.path_lower ?? file.name
      let bytes: Uint8Array
      try {
        bytes = await deps.client.download(token, file.id)
      } catch (error) {
        if (isAuthFailure(error)) throw error
        counts.files_failed++
        await deps.imports.recordFailed(user, run, `dropbox:${file.id}`, `${path}: ${errorText(error)}`)
        return
      }
      const imported = await deps.imports.importFile(user, run, path, bytes)
      if (!imported.ok) {
        if (imported.runClosed) {
          throw new Error(`The import of this Dropbox sync was closed: ${imported.error}`)
        }
        counts.files_failed++
        await deps.imports.recordFailed(user, run, `dropbox:${file.id}`, `${path}: ${imported.error}`)
        return
      }
      if (imported.outcome === 'failed') counts.files_failed++
      if (imported.outcome === 'imported' || imported.outcome === 'updated') counts.files_imported++
    }

    for (let page = await firstPage(); ; page = await deps.client.listFolderContinue(token, page.cursor)) {
      const files = importableFiles(page.entries, (file) =>
        deps.auditWarn(user, 'sync', 'Dropbox file too large to import, skipped', {
          path: file.path_display ?? file.name,
          size: file.size,
        }),
      )
      counts.files_found += files.length
      for (const file of files) {
        runId ??= await deps.imports.start(user)
        await importOne(runId, file)
      }
      await deps.setCursor(user, folder.folder_path, page.cursor)
      if (!page.has_more) break
      await deps.upsertSyncState(user, syncState('syncing'))
    }

    if (runId) await deps.imports.complete(user, runId)
    await deps.upsertSyncState(user, syncState('idle', { last_sync_time: deps.now() }))
    if (counts.files_found > 0) {
      deps.auditInfo(user, 'sync', 'Dropbox sync imported activity files', { ...counts })
    }
    return { ...counts, status: 'success' }
  } catch (error) {
    if (runId) await deps.imports.complete(user, runId).catch(() => undefined)
    const message = isPathNotFound(error)
      ? `Folder ${folder.folder_path} not found in Dropbox`
      : errorText(error)
    await deps.upsertSyncState(user, syncState('error', { error_message: message }))
    deps.auditWarn(user, 'sync', 'Dropbox sync failed', { error: message })
    return { ...counts, error: message, status: 'error' }
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The archive import service as a Dropbox pass uses it: a file still importing is waited for rather than answered 503. */
export const archiveImportsForDropbox = (
  deps: ArchiveImportDeps,
  pause: (ms: number) => Promise<unknown> = wait,
): DropboxImports => ({
  complete: async (user, runId) => {
    for (;;) {
      const completed = await completeArchiveImport(user, runId, deps)
      if (!completed.ok || completed.value.status !== 'open') return
    }
  },
  importFile: async (user, runId, path, bytes) => {
    const body: ImportArchiveFileBody = { content_base64: Buffer.from(bytes).toString('base64'), path }
    for (;;) {
      const result = await importArchiveFile(user, runId, body, deps)
      if (result.ok) return { ok: true, outcome: result.value.outcome }
      if (result.status !== 503) {
        return { error: result.error, ok: false, runClosed: result.status === 404 || result.status === 409 }
      }
      await pause((result.retry_after_seconds ?? 1) * 1000)
    }
  },
  recordFailed: (user, runId, key, message) =>
    deps.db.setItemOutcomes(user, runId, [{ key, message, outcome: 'failed' }]),
  start: async (user) => (await startArchiveImport(user, 'activity_files', deps)).id,
})
