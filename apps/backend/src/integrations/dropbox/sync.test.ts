import { describe, expect, test, vi } from 'vitest'

import type { SyncState } from '../../db/index.ts'
import type { ArchiveImportDeps } from '../../services/archive-imports/index.ts'
import type { DropboxEntry, DropboxListPage } from './client.ts'

import { MAX_ACTIVITY_FILE_BYTES } from '../../services/activity-files/parse.ts'
import {
  archiveImportsForDropbox,
  type DropboxImports,
  type DropboxSyncDeps,
  importableFiles,
  syncDropboxFolder,
} from './sync.ts'

const NOW = new Date('2026-06-01T12:00:00Z')

const file = (name: string, size = 100): DropboxEntry => ({
  '.tag': 'file',
  id: `id:${name}`,
  name,
  path_display: `/Apps/WahooFitness/${name}`,
  path_lower: `/apps/wahoofitness/${name.toLowerCase()}`,
  size,
})

const page = (entries: DropboxEntry[], cursor: string, has_more = false): DropboxListPage => ({
  cursor,
  entries,
  has_more,
})

const apiError = (status: number, summary: string) =>
  Object.assign(new Error(`Dropbox API ${status}`), { name: 'DropboxApiError', status, summary })

const setup = ({
  connected = true,
  cursor = null as string | null,
  list = async (): Promise<DropboxListPage> => page([], 'c1'),
  pages = [] as (DropboxListPage | Error)[],
  download = async (_token: string, path: string) => new TextEncoder().encode(path),
  importFile = (async () => ({ ok: true, outcome: 'imported' })) as DropboxImports['importFile'],
} = {}) => {
  const order: string[] = []
  const states: SyncState[] = []
  const continued = [...pages]
  const imports: DropboxImports = {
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
  const deps: DropboxSyncDeps = {
    auditInfo: vi.fn(),
    auditWarn: vi.fn(),
    client: {
      download: vi.fn(download),
      getAccessToken: vi.fn(async () => 'tok'),
      isConnected: vi.fn(async () => connected),
      listFolder: vi.fn(list),
      listFolderContinue: vi.fn(async () => {
        const next = continued.shift()
        if (!next) throw new Error('no more pages')
        if (next instanceof Error) throw next
        return next
      }),
    },
    getFolder: vi.fn(async () => ({ cursor, folder_path: '/Apps/WahooFitness' })),
    imports,
    now: () => NOW,
    setCursor: vi.fn(async (_user, _folder, value) => {
      order.push(`cursor ${value}`)
      return true
    }),
    upsertSyncState: vi.fn(async (_user, state) => {
      states.push(state)
    }),
  }
  return { deps, imports, order, states }
}

describe('importableFiles', () => {
  test('keeps FIT, GPX and TCX files, gzipped or not, and nothing else', () => {
    const entries: DropboxEntry[] = [
      file('a.fit'),
      file('b.FIT'),
      file('c.fit.gz'),
      file('d.gpx'),
      file('e.tcx.gz'),
      file('notes.txt'),
      { '.tag': 'folder', name: 'sub.fit' },
      { '.tag': 'deleted', name: 'gone.fit' },
    ]
    expect(importableFiles(entries, () => {}).map((f) => f.name)).toEqual([
      'a.fit',
      'b.FIT',
      'c.fit.gz',
      'd.gpx',
      'e.tcx.gz',
    ])
  })

  test('leaves out a file over the size cap and reports it', () => {
    const warn = vi.fn()
    expect(importableFiles([file('big.fit', MAX_ACTIVITY_FILE_BYTES + 1)], warn)).toEqual([])
    expect(warn).toHaveBeenCalledTimes(1)
  })
})

describe('syncDropboxFolder', () => {
  test('answers not_connected without a grant and touches nothing', async () => {
    const { deps, states } = setup({ connected: false })
    expect((await syncDropboxFolder('alice', deps)).status).toBe('not_connected')
    expect(states).toEqual([])
  })

  test('a first pass lists the folder and imports every activity file in one run', async () => {
    const { deps, imports, order, states } = setup({
      list: async () => page([file('a.fit'), file('readme.txt')], 'c1', true),
      pages: [page([file('b.fit')], 'c2')],
    })
    const result = await syncDropboxFolder('alice', deps)
    expect(result).toEqual({ files_failed: 0, files_found: 2, files_imported: 2, status: 'success' })
    expect(deps.client.listFolder).toHaveBeenCalledWith('tok', '/Apps/WahooFitness')
    expect(deps.client.listFolderContinue).toHaveBeenCalledWith('tok', 'c1')
    expect(imports.start).toHaveBeenCalledTimes(1)
    expect(order).toEqual([
      'start',
      'import /Apps/WahooFitness/a.fit',
      'cursor c1',
      'import /Apps/WahooFitness/b.fit',
      'cursor c2',
      'complete',
    ])
    expect(deps.client.download).toHaveBeenCalledWith('tok', 'id:a.fit')
    expect(states.at(0)?.status).toBe('syncing')
    expect(states.at(-1)).toEqual({
      data_type: 'files',
      last_sync_time: NOW,
      provider: 'dropbox',
      status: 'idle',
    })
  })

  test('continues from the stored cursor', async () => {
    const { deps } = setup({ cursor: 'c0', pages: [page([], 'c1')] })
    await syncDropboxFolder('alice', deps)
    expect(deps.client.listFolder).not.toHaveBeenCalled()
    expect(deps.client.listFolderContinue).toHaveBeenCalledWith('tok', 'c0')
  })

  test('opens no run when nothing new arrived, and still stores the cursor', async () => {
    const { deps, imports, order } = setup({ cursor: 'c0', pages: [page([file('x.txt')], 'c1')] })
    expect((await syncDropboxFolder('alice', deps)).status).toBe('success')
    expect(imports.start).not.toHaveBeenCalled()
    expect(imports.complete).not.toHaveBeenCalled()
    expect(order).toEqual(['cursor c1'])
  })

  test('a reset cursor lists the folder from the start', async () => {
    const { deps } = setup({
      cursor: 'old',
      list: async () => page([file('a.fit')], 'fresh'),
      pages: [apiError(409, 'reset/..')],
    })
    expect((await syncDropboxFolder('alice', deps)).status).toBe('success')
    expect(deps.client.listFolder).toHaveBeenCalledWith('tok', '/Apps/WahooFitness')
    expect(deps.setCursor).toHaveBeenCalledWith('alice', '/Apps/WahooFitness', 'fresh')
  })

  test('a missing folder is an error that names it', async () => {
    const { deps, states } = setup({
      list: async () => {
        throw apiError(409, 'path/not_found/...')
      },
    })
    const result = await syncDropboxFolder('alice', deps)
    expect(result.status).toBe('error')
    expect(result.error).toBe('Folder /Apps/WahooFitness not found in Dropbox')
    expect(states.at(-1)).toEqual({
      data_type: 'files',
      error_message: 'Folder /Apps/WahooFitness not found in Dropbox',
      provider: 'dropbox',
      status: 'error',
    })
    expect(deps.setCursor).not.toHaveBeenCalled()
  })

  test('a file that fails to download is recorded as failed and the pass goes on', async () => {
    const { deps, order } = setup({
      download: async (_token, path) => {
        if (path === 'id:a.fit') throw apiError(409, 'path/not_found')
        return new Uint8Array([1])
      },
      list: async () => page([file('a.fit'), file('b.fit')], 'c1'),
    })
    const result = await syncDropboxFolder('alice', deps)
    expect(result).toEqual({ files_failed: 1, files_found: 2, files_imported: 1, status: 'success' })
    expect(order).toEqual([
      'start',
      'failed dropbox:id:a.fit',
      'import /Apps/WahooFitness/b.fit',
      'cursor c1',
      'complete',
    ])
  })

  test('a page cut short leaves its cursor unstored', async () => {
    const { deps, imports } = setup({
      download: async () => {
        throw apiError(401, 'expired_access_token')
      },
      list: async () => page([file('a.fit')], 'c1'),
    })
    expect((await syncDropboxFolder('alice', deps)).status).toBe('error')
    expect(deps.setCursor).not.toHaveBeenCalled()
    expect(imports.complete).toHaveBeenCalledWith('alice', 'run-1')
  })

  test('a run closed meanwhile stops the pass before the cursor moves', async () => {
    const { deps } = setup({
      importFile: async () => ({ error: 'This import is no longer open', ok: false, runClosed: true }),
      list: async () => page([file('a.fit')], 'c1'),
    })
    const result = await syncDropboxFolder('alice', deps)
    expect(result.status).toBe('error')
    expect(deps.setCursor).not.toHaveBeenCalled()
  })

  test('counts duplicates as found but not imported', async () => {
    const { deps } = setup({
      importFile: async () => ({ ok: true, outcome: 'duplicate' }),
      list: async () => page([file('a.fit')], 'c1'),
    })
    expect(await syncDropboxFolder('alice', deps)).toEqual({
      files_failed: 0,
      files_found: 1,
      files_imported: 0,
      status: 'success',
    })
  })
})

describe('archiveImportsForDropbox', () => {
  const RUN_ID = '2b0a3f5e-8c4d-4e1a-9b6f-0a1b2c3d4e5f'
  const run = {
    counts: {},
    created_at: NOW,
    id: RUN_ID,
    source: 'activity_files',
    status: 'open',
    updated_at: NOW,
  }

  const deps = (overrides: Partial<ArchiveImportDeps['db']> = {}) =>
    ({
      db: {
        createRun: vi.fn(async () => run),
        getRun: vi.fn(async () => run),
        setItemOutcomes: vi.fn(async () => {}),
        ...overrides,
      },
      inFlight: {
        join: vi.fn(async (_key: string, work: () => Promise<unknown>) => ({
          done: true,
          value: await work(),
        })),
      },
    }) as unknown as ArchiveImportDeps

  test('start opens an activity_files run', async () => {
    const d = deps()
    expect(await archiveImportsForDropbox(d).start('alice')).toBe(RUN_ID)
    expect(d.db.createRun).toHaveBeenCalledWith('alice', 'activity_files')
  })

  test('recordFailed stores a failed item', async () => {
    const d = deps()
    await archiveImportsForDropbox(d).recordFailed('alice', RUN_ID, 'dropbox:id:a', 'boom')
    expect(d.db.setItemOutcomes).toHaveBeenCalledWith('alice', RUN_ID, [
      { key: 'dropbox:id:a', message: 'boom', outcome: 'failed' },
    ])
  })

  test('importFile answers a closed run as runClosed', async () => {
    const d = deps({ getRun: vi.fn(async () => ({ ...run, status: 'abandoned' })) } as never)
    const result = await archiveImportsForDropbox(d).importFile(
      'alice',
      RUN_ID,
      '/a.fit',
      new Uint8Array([1]),
    )
    expect(result).toEqual({
      error: 'This import is no longer open; start a new one',
      ok: false,
      runClosed: true,
    })
  })

  test('importFile waits out a file still importing', async () => {
    const d = deps()
    const join = vi
      .fn()
      .mockResolvedValueOnce({ done: false })
      .mockResolvedValueOnce({
        done: true,
        value: { ok: true, value: { message: 'x', outcome: 'imported' } },
      })
    ;(d as unknown as { inFlight: { join: typeof join } }).inFlight.join = join
    const pause = vi.fn(async () => {})
    const result = await archiveImportsForDropbox(d, pause).importFile(
      'alice',
      RUN_ID,
      '/a.fit',
      new Uint8Array([1]),
    )
    expect(result).toEqual({ ok: true, outcome: 'imported' })
    expect(pause).toHaveBeenCalledWith(5000)
  })
})
