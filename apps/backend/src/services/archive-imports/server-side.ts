import type { ArchiveImportOutcome, ImportArchiveFileBody } from '@aurboda/api-spec'

import type { ArchiveImportDeps } from './types.ts'

import { completeArchiveImport, importArchiveFile, startArchiveImport } from './index.ts'

/** The activity files archive import as a server-side pass (Dropbox, Wahoo) drives it. */
export interface ServerSideActivityFileImports {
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

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A file still importing is waited for rather than answered 503, as a browser upload would retry it. */
export const serverSideActivityFileImports = (
  deps: ArchiveImportDeps,
  pause: (ms: number) => Promise<unknown> = wait,
): ServerSideActivityFileImports => ({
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
