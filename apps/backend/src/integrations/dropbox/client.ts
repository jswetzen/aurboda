/**
 * Dropbox OAuth (scoped, Full Dropbox: Wahoo writes to `/Apps/WahooFitness`, which an App-folder app
 * would never see) and the three file calls a sync pass needs. See docs/dropbox.md.
 */
import type { Request, Response } from 'express'

import { addSeconds, isAfter } from 'date-fns'

import type { OAuthToken } from '../../db/types.ts'

import {
  clearSyncAuthFailures,
  deleteOAuthToken,
  getOAuthToken,
  initializeSchema,
  markOAuthTokenRefused,
  schemaInitialized,
  setDropboxAccountEmail,
  upsertOAuthToken,
} from '../../db/index.ts'
import { auditWarn } from '../../services/audit-log.ts'
import { handOverOAuthCallback, type OAuthCompletion } from '../../services/oauth-completion.ts'
import { signOAuthState, verifyOAuthState } from '../../services/signed-oauth-state.ts'
import { redactSecret } from '../garmin/client.ts'

export const DROPBOX_PROVIDER = 'dropbox'
const AUTHORIZE_URL = 'https://www.dropbox.com/oauth2/authorize'
const TOKEN_URL = 'https://api.dropboxapi.com/oauth2/token'
const API_BASE = 'https://api.dropboxapi.com/2'
const CONTENT_BASE = 'https://content.dropboxapi.com/2'
export const DROPBOX_SCOPES = ['files.metadata.read', 'files.content.read', 'account_info.read'] as const

const TOKEN_EXPIRY_BUFFER_SECONDS = 100

export interface DropboxCredentials {
  appKey: string
  appSecret: string
}

/** The admin-configured Dropbox app, or null when the server has none. */
export type DropboxCredentialGetter = () => Promise<DropboxCredentials | null>

export interface DropboxFileEntry {
  '.tag': 'file'
  id: string
  name: string
  path_display?: string
  path_lower?: string
  size: number
}

export type DropboxEntry =
  | DropboxFileEntry
  | { '.tag': 'folder' | 'deleted'; name: string; path_lower?: string }

export interface DropboxListPage {
  cursor: string
  entries: DropboxEntry[]
  has_more: boolean
}

export interface DropboxApiError extends Error {
  status: number
  /** Dropbox's `error_summary`, e.g. `path/not_found/..`, or the OAuth `error` code. */
  summary: string
  /** A 429's `Retry-After`, in seconds. */
  retry_after_seconds?: number
}

export const isDropboxApiError = (error: unknown): error is DropboxApiError =>
  error instanceof Error && error.name === 'DropboxApiError'

const dropboxApiError = (status: number, summary: string, retryAfterSeconds?: number): DropboxApiError =>
  Object.assign(new Error(`Dropbox API ${status}${summary ? ` — ${summary}` : ''}`), {
    name: 'DropboxApiError',
    status,
    summary,
    ...(retryAfterSeconds !== undefined ? { retry_after_seconds: retryAfterSeconds } : {}),
  })

/** Dropbox requires `Dropbox-API-Arg` to be JSON with every non-ASCII character escaped. */
export const dropboxApiArg = (value: unknown): string =>
  JSON.stringify(value).replaceAll(
    /[\u007f-\uffff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )

/** Dropbox names the root `""`, not `/`. */
export const dropboxListPath = (folderPath: string): string => (folderPath === '/' ? '' : folderPath)

export interface DropboxClientDeps {
  fetch: typeof fetch
  getOAuthToken: (user: string, provider: string) => Promise<OAuthToken | null>
  upsertOAuthToken: (user: string, token: OAuthToken) => Promise<void>
  deleteOAuthToken: (user: string, provider: string) => Promise<unknown>
  markOAuthTokenRefused: (user: string, provider: string, refreshToken?: string) => Promise<void>
  clearSyncAuthFailures: (user: string, providers: string[]) => Promise<void>
  ensureUserSchema: (user: string) => Promise<void>
  setAccountEmail: (user: string, email: string | null) => Promise<void>
  auditWarn: typeof auditWarn
  now: () => Date
}

const defaultDeps = (): DropboxClientDeps => ({
  auditWarn,
  clearSyncAuthFailures,
  deleteOAuthToken,
  ensureUserSchema: async (user) => {
    if (!(await schemaInitialized(user))) await initializeSchema(user)
  },
  fetch: (...args) => fetch(...args),
  getOAuthToken,
  markOAuthTokenRefused,
  now: () => new Date(),
  setAccountEmail: setDropboxAccountEmail,
  upsertOAuthToken,
})

interface TokenResponse {
  access_token: string
  expires_in: number
  refresh_token?: string
  scope?: string
}

const errorSummaryOf = async (response: globalThis.Response): Promise<string> => {
  const text = await response.text().catch(() => '')
  try {
    const body = JSON.parse(text) as { error_summary?: unknown; error?: unknown }
    if (typeof body.error_summary === 'string') return body.error_summary
    if (typeof body.error === 'string') return body.error
  } catch {
    // Not JSON: the text itself is the best summary there is.
  }
  return text.slice(0, 200)
}

const retryAfterSecondsOf = (response: globalThis.Response): number | undefined => {
  const seconds = Number(response.headers.get('Retry-After') ?? '')
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined
}

const responseError = async (response: globalThis.Response): Promise<DropboxApiError> =>
  dropboxApiError(response.status, await errorSummaryOf(response), retryAfterSecondsOf(response))

export const dropboxRedirectUri = (apiBaseUrl: string): string => `${apiBaseUrl}/auth/dropboxcb`

export const dropboxClient = (
  getCredentials: DropboxCredentialGetter,
  apiBaseUrl: string,
  overrides: Partial<DropboxClientDeps> = {},
) => {
  const deps: DropboxClientDeps = { ...defaultDeps(), ...overrides }
  const redirectUri = dropboxRedirectUri(apiBaseUrl)
  const refreshing = new Map<string, Promise<string>>()

  const tokenRequest = async (form: Record<string, string>): Promise<TokenResponse> => {
    const response = await deps.fetch(TOKEN_URL, {
      body: new URLSearchParams(form),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      method: 'POST',
    })
    if (!response.ok) throw await responseError(response)
    return (await response.json()) as TokenResponse
  }

  const storeGrant = async (user: string, token: TokenResponse): Promise<void> => {
    await deps.upsertOAuthToken(user, {
      access_token: token.access_token,
      expires_at: addSeconds(deps.now(), token.expires_in),
      provider: DROPBOX_PROVIDER,
      refresh_token: token.refresh_token,
      scopes: token.scope ? token.scope.split(' ') : undefined,
    })
  }

  const rpc = async <T>(path: string, token: string, body: unknown): Promise<T> => {
    const response = await deps.fetch(`${API_BASE}${path}`, {
      body: body === null ? undefined : JSON.stringify(body),
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === null ? {} : { 'Content-Type': 'application/json' }),
      },
      method: 'POST',
    })
    if (!response.ok) throw await responseError(response)
    return (await response.json()) as T
  }

  const refresh = async (user: string, refreshToken: string): Promise<string> => {
    const credentials = await getCredentials()
    if (!credentials) throw new Error('A Dropbox grant exists but the server has no Dropbox app configured')
    try {
      const token = await tokenRequest({
        client_id: credentials.appKey,
        client_secret: credentials.appSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      })
      await storeGrant(user, { ...token, refresh_token: token.refresh_token ?? refreshToken })
      return token.access_token
    } catch (error) {
      if (isDropboxApiError(error) && error.summary === 'invalid_grant') {
        await deps.markOAuthTokenRefused(user, DROPBOX_PROVIDER, refreshToken)
      }
      throw error
    }
  }

  const getAccountEmail = async (token: string): Promise<string | undefined> => {
    const account = await rpc<{ email?: unknown }>('/users/get_current_account', token, null)
    return typeof account.email === 'string' ? account.email : undefined
  }

  const getAccessToken = async (user: string): Promise<string> => {
    const grant = await deps.getOAuthToken(user, DROPBOX_PROVIDER)
    if (!grant || grant.access_token === '') throw new Error('Dropbox is not connected')
    const stillValid =
      grant.expires_at !== undefined &&
      isAfter(addSeconds(grant.expires_at, -TOKEN_EXPIRY_BUFFER_SECONDS), deps.now())
    if (stillValid || !grant.refresh_token) return grant.access_token
    const pending = refreshing.get(user)
    if (pending) return pending
    const run = refresh(user, grant.refresh_token).finally(() => refreshing.delete(user))
    refreshing.set(user, run)
    return run
  }

  return {
    redirectUri,

    async isConnected(user: string): Promise<boolean> {
      const grant = await deps.getOAuthToken(user, DROPBOX_PROVIDER)
      return !!grant && grant.access_token !== ''
    },

    getAccessToken,

    async getAuthorizeUrl(req: Request, res: Response) {
      const user = req.user
      if (!user) {
        res.status(401).json({ error: 'Not authenticated', success: false })
        return
      }
      const credentials = await getCredentials()
      if (!credentials) {
        res.status(400).json({
          error: 'Dropbox not configured — set the app key and secret in Admin Settings',
          success: false,
        })
        return
      }
      const location = new URL(AUTHORIZE_URL)
      location.searchParams.append('client_id', credentials.appKey)
      location.searchParams.append('redirect_uri', redirectUri)
      location.searchParams.append('response_type', 'code')
      location.searchParams.append('token_access_type', 'offline')
      location.searchParams.append('scope', DROPBOX_SCOPES.join(' '))
      location.searchParams.append(
        'state',
        signOAuthState({ provider: DROPBOX_PROVIDER, user }, credentials.appSecret, deps.now()),
      )
      res.json({ success: true, url: location.toString() })
    },

    async authCb(req: Request, res: Response) {
      const target = await handOverOAuthCallback(req.query, 'dropbox', async (state) => {
        const credentials = await getCredentials()
        if (!credentials) return 'not_configured'
        return verifyOAuthState(state, { provider: DROPBOX_PROVIDER }, credentials.appSecret, deps.now())
          ? null
          : 'invalid_state'
      })
      return res.redirect(target)
    },

    /** Links the Dropbox account to `user`, who must be the user that started the sign-in. */
    async complete(user: string, code: string, state: string): Promise<OAuthCompletion> {
      const credentials = await getCredentials()
      if (!credentials) return { ok: false, reason: 'not_configured' }
      const stateUser = verifyOAuthState(
        state,
        { provider: DROPBOX_PROVIDER },
        credentials.appSecret,
        deps.now(),
      )
      if (!stateUser) return { ok: false, reason: 'invalid_state' }
      if (stateUser !== user) {
        await deps.auditWarn(user, 'auth', 'Dropbox sign-in started by another account was refused')
        return { ok: false, reason: 'wrong_user' }
      }

      await deps.ensureUserSchema(user)
      try {
        const token = await tokenRequest({
          client_id: credentials.appKey,
          client_secret: credentials.appSecret,
          code,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
        })
        await storeGrant(user, token)
        await deps.clearSyncAuthFailures(user, [DROPBOX_PROVIDER])
        const email = await getAccountEmail(token.access_token).catch(() => undefined)
        await deps.setAccountEmail(user, email ?? null).catch(() => undefined)
        return { ok: true }
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure)
        await deps.auditWarn(user, 'auth', 'Dropbox OAuth connection failed', {
          error: [credentials.appSecret, code].reduce((acc, secret) => redactSecret(acc, secret), message),
        })
        return { ok: false, reason: 'auth_failed' }
      }
    },

    /** Revokes the grant at Dropbox (best effort) and deletes it here. Does nothing without a grant. */
    async disconnect(user: string): Promise<void> {
      const grant = await deps.getOAuthToken(user, DROPBOX_PROVIDER)
      if (!grant || grant.access_token === '') return
      try {
        await rpc('/auth/token/revoke', await getAccessToken(user), null)
      } catch (error) {
        await deps.auditWarn(user, 'auth', 'Dropbox grant could not be revoked', {
          error: error instanceof Error ? error.message : String(error),
        })
      }
      await deps.deleteOAuthToken(user, DROPBOX_PROVIDER)
      await deps.clearSyncAuthFailures(user, [DROPBOX_PROVIDER])
      await deps.setAccountEmail(user, null)
    },

    listFolder(token: string, folderPath: string): Promise<DropboxListPage> {
      return rpc('/files/list_folder', token, {
        include_deleted: false,
        path: dropboxListPath(folderPath),
        recursive: true,
      })
    },

    listFolderContinue(token: string, cursor: string): Promise<DropboxListPage> {
      return rpc('/files/list_folder/continue', token, { cursor })
    },

    async download(token: string, path: string): Promise<Uint8Array> {
      const response = await deps.fetch(`${CONTENT_BASE}/files/download`, {
        headers: { Authorization: `Bearer ${token}`, 'Dropbox-API-Arg': dropboxApiArg({ path }) },
        method: 'POST',
      })
      if (!response.ok) throw await responseError(response)
      return new Uint8Array(await response.arrayBuffer())
    },

    getAccountEmail,
  }
}

export type DropboxClient = ReturnType<typeof dropboxClient>
