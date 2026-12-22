import { describe, expect, test, vi } from 'vitest'

import type { SyncState } from '../db/index.ts'
import type { DropboxSyncResult } from '../integrations/dropbox/sync.ts'

import { createDropboxService, type DropboxServiceDeps } from './dropbox.ts'

const done: DropboxSyncResult = { files_failed: 0, files_found: 0, files_imported: 0, status: 'success' }

const setup = ({
  connected = true,
  states = [] as SyncState[],
  runPass = vi.fn(async () => done) as DropboxServiceDeps['runPass'],
  email = async (): Promise<string | undefined> => 'a@example.org',
} = {}) => {
  const deps: DropboxServiceDeps = {
    client: {
      disconnect: vi.fn(async () => {}),
      getAccessToken: vi.fn(async () => 'tok'),
      getAccountEmail: vi.fn(email),
      isConnected: vi.fn(async () => connected),
    },
    getFolder: vi.fn(async () => ({ folder_path: '/Apps/WahooFitness' })),
    getVisibleSyncStates: vi.fn(async () => states),
    resetSyncState: vi.fn(async () => {}),
    runPass,
    setFolderPath: vi.fn(async () => {}),
  }
  return { deps, service: createDropboxService(deps) }
}

describe('startSync', () => {
  test('starts a pass in the background', async () => {
    const { deps, service } = setup()
    expect(await service.startSync('alice')).toBe('syncing')
    expect(deps.runPass).toHaveBeenCalledWith('alice')
  })

  test('answers not_connected without a grant', async () => {
    const { deps, service } = setup({ connected: false })
    expect(await service.startSync('alice')).toBe('not_connected')
    expect(deps.runPass).not.toHaveBeenCalled()
  })

  test('answers already_syncing while a pass of this instance runs', async () => {
    let finish: (result: DropboxSyncResult) => void = () => {}
    const runPass = vi.fn(() => new Promise<DropboxSyncResult>((resolve) => (finish = resolve)))
    const { service } = setup({ runPass })
    expect(await service.startSync('alice')).toBe('syncing')
    expect(await service.startSync('alice')).toBe('already_syncing')
    expect(await service.syncNow('alice')).toBeNull()
    finish(done)
    await Promise.resolve()
    await Promise.resolve()
    expect(await service.startSync('alice')).toBe('syncing')
  })

  test('answers already_syncing while the sync state says syncing', async () => {
    const { service } = setup({ states: [{ data_type: 'files', provider: 'dropbox', status: 'syncing' }] })
    expect(await service.startSync('alice')).toBe('already_syncing')
  })
})

describe('getFolder', () => {
  test('answers the folder, the connection and the account email', async () => {
    const { service } = setup()
    expect(await service.getFolder('alice')).toEqual({
      account_email: 'a@example.org',
      connected: true,
      folder_path: '/Apps/WahooFitness',
      success: true,
    })
  })

  test('leaves the email out when Dropbox does not answer', async () => {
    const { service } = setup({
      email: async () => {
        throw new Error('down')
      },
    })
    expect(await service.getFolder('alice')).toEqual({
      connected: true,
      folder_path: '/Apps/WahooFitness',
      success: true,
    })
  })

  test('asks Dropbox nothing when not connected', async () => {
    const { deps, service } = setup({ connected: false })
    expect((await service.getFolder('alice')).connected).toBe(false)
    expect(deps.client.getAccessToken).not.toHaveBeenCalled()
  })
})

test('setFolder stores the path and answers the folder', async () => {
  const { deps, service } = setup()
  await service.setFolder('alice', '/Rides')
  expect(deps.setFolderPath).toHaveBeenCalledWith('alice', '/Rides')
})

test('disconnect revokes and forgets the sync state', async () => {
  const { deps, service } = setup()
  await service.disconnect('alice')
  expect(deps.client.disconnect).toHaveBeenCalledWith('alice')
  expect(deps.resetSyncState).toHaveBeenCalledWith('alice')
})
