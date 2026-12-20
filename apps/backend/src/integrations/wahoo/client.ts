/**
 * Wahoo Cloud API: OAuth with the three scopes a workout import needs, and the calls a sync pass
 * makes. Every API answer carries Wahoo's per-app rate limit, which the pass reads to stop in time.
 * See docs/wahoo.md.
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
  upsertOAuthToken,
} from '../../db/index.ts'
import { auditWarn } from '../../services/audit-log.ts'
import { handOverOAuthCallback, type OAuthCompletion } from '../../services/oauth-completion.ts'
import { signOAuthState, verifyOAuthState } from '../../services/signed-oauth-state.ts'
import { redactSecret } from '../garmin/client.ts'

export const WAHOO_PROVIDER = 'wahoo'
const API_BASE = 'https://api.wahooligan.com'
const AUTHORIZE_URL = `${API_BASE}/oauth/authorize`
const TOKEN_URL = `${API_BASE}/oauth/token`
export const WAHOO_SCOPES = ['user_read', 'workouts_read', 'offline_data'] as const

const TOKEN_EXPIRY_BUFFER_SECONDS = 100
/** When a 429 carries no reset header: Wahoo's shortest window is five minutes. */
const DEFAULT_RATE_LIMIT_WAIT_SECONDS = 5 * 60

export interface WahooCredentials {
  clientId: string
  clientSecret: string
}

/** The admin-configured Wahoo app, or null when the server has none. */
export type WahooCredentialGetter = () => Promise<WahooCredentials | null>

export interface WahooRateLimit {
  limit?: number
  remaining?: number
  resetAt?: Date
}

export interface WahooWorkout {
  id: number
  name?: string | null
  starts?: string | null
  workout_type_id?: number | null
  created_at?: string | null
  updated_at?: string | null
  workout_summary?: { file?: { url?: string | null } | null } | null
}

export interface WahooUser {
  id: number
}

export interface WahooWorkoutPage {
  workouts: WahooWorkout[]
  total?: number
  page?: number
  per_page?: number
}

export interface WahooAnswer<T> {
  body: T
  rateLimit: WahooRateLimit
}

export interface WahooApiError extends Error {
  status: number
  /** The OAuth `error` code or the error text Wahoo answered with. */
  summary: string
  rateLimit: WahooRateLimit
}

export const isWahooApiError = (error: unknown): error is WahooApiError =>
  error instanceof Error && error.name === 'WahooApiError'

const wahooApiError = (status: number, summary: string, rateLimit: WahooRateLimit = {}): WahooApiError =>
  Object.assign(new Error(`Wahoo API ${status}${summary ? ` — ${summary}` : ''}`), {
    name: 'WahooApiError',
    rateLimit,
    status,
    summary,
  })

const headerNumber = (headers: Headers, name: string): number | undefined => {
  const value = headers.get(name)
  if (value === null || value.trim() === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * `X-RateLimit-Reset` read either way Wahoo may send it: a large value is a Unix time in seconds,
 * a small one the seconds left in the window.
 */
export const parseWahooRateLimit = (headers: Headers, now: Date): WahooRateLimit => {
  const reset = headerNumber(headers, 'X-RateLimit-Reset')
  return {
    limit: headerNumber(headers, 'X-RateLimit-Limit'),
    remaining: headerNumber(headers, 'X-RateLimit-Remaining'),
    resetAt: reset === undefined ? undefined : reset > 1e9 ? new Date(reset * 1000) : addSeconds(now, reset),
  }
}

/** When to try again after a 429: the reset Wahoo named, else its shortest window from now. */
export const wahooRetryAt = (rateLimit: WahooRateLimit, now: Date): Date =>
  rateLimit.resetAt && isAfter(rateLimit.resetAt, now)
    ? rateLimit.resetAt
    : addSeconds(now, DEFAULT_RATE_LIMIT_WAIT_SECONDS)

export interface WahooClientDeps {
  fetch: typeof fetch
  getOAuthToken: (user: string, provider: string) => Promise<OAuthToken | null>
  upsertOAuthToken: (user: string, token: OAuthToken) => Promise<void>
  deleteOAuthToken: (user: string, provider: string) => Promise<unknown>
  markOAuthTokenRefused: (user: string, provider: string, refreshToken?: string) => Promise<void>
  clearSyncAuthFailures: (user: string, providers: string[]) => Promise<void>
  ensureUserSchema: (user: string) => Promise<void>
  /** Links the Wahoo user id to the Aurboda user, so webhook events find them; called when a connection completes. */
  onUserAuthenticated?: (wahooUserId: string, username: string) => Promise<void>
  auditWarn: typeof auditWarn
  now: () => Date
}

const defaultDeps = (): WahooClientDeps => ({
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
    const body = JSON.parse(text) as { error?: unknown; message?: unknown }
    if (typeof body.error === 'string') return body.error
    if (typeof body.message === 'string') return body.message
  } catch {
    // Not JSON: the text itself is the best summary there is.
  }
  return text.slice(0, 200)
}

export const wahooRedirectUri = (apiBaseUrl: string): string => `${apiBaseUrl}/auth/wahoocb`
export const wahooWebhookUrl = (apiBaseUrl: string): string => `${apiBaseUrl}/webhooks/wahoo`

export const wahooClient = (
  getCredentials: WahooCredentialGetter,
  apiBaseUrl: string,
  overrides: Partial<WahooClientDeps> = {},
) => {
  const deps: WahooClientDeps = { ...defaultDeps(), ...overrides }
  const redirectUri = wahooRedirectUri(apiBaseUrl)
  const refreshing = new Map<string, Promise<string>>()

  const tokenRequest = async (form: Record<string, string>): Promise<TokenResponse> => {
    const response = await deps.fetch(TOKEN_URL, {
      body: new URLSearchParams(form),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      method: 'POST',
    })
    if (!response.ok) throw wahooApiError(response.status, await errorSummaryOf(response))
    return (await response.json()) as TokenResponse
  }

  const storeGrant = async (user: string, token: TokenResponse): Promise<void> => {
    await deps.upsertOAuthToken(user, {
      access_token: token.access_token,
      expires_at: addSeconds(deps.now(), token.expires_in),
      provider: WAHOO_PROVIDER,
      refresh_token: token.refresh_token,
      scopes: token.scope ? token.scope.split(' ') : undefined,
    })
  }

  const api = async <T>(method: 'GET' | 'DELETE', path: string, token: string): Promise<WahooAnswer<T>> => {
    const response = await deps.fetch(`${API_BASE}${path}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      method,
    })
    const rateLimit = parseWahooRateLimit(response.headers, deps.now())
    if (!response.ok) throw wahooApiError(response.status, await errorSummaryOf(response), rateLimit)
    const text = await response.text()
    return { body: (text ? JSON.parse(text) : null) as T, rateLimit }
  }

  const getUser = (token: string): Promise<WahooAnswer<WahooUser>> => api('GET', '/v1/user', token)

  /** Wahoo rotates the refresh token; a token answer without one keeps the old (upsertOAuthToken does too). */
  const refresh = async (user: string, refreshToken: string): Promise<string> => {
    const credentials = await getCredentials()
    if (!credentials) throw new Error('A Wahoo grant exists but the server has no Wahoo app configured')
    try {
      const token = await tokenRequest({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      })
      await storeGrant(user, { ...token, refresh_token: token.refresh_token ?? refreshToken })
      return token.access_token
    } catch (error) {
      if (isWahooApiError(error) && error.summary === 'invalid_grant') {
        await deps.markOAuthTokenRefused(user, WAHOO_PROVIDER, refreshToken)
      }
      throw error
    }
  }

  /** Wahoo allows ten live tokens per user and app: the stored one is used until it expires. */
  const getAccessToken = async (user: string): Promise<string> => {
    const grant = await deps.getOAuthToken(user, WAHOO_PROVIDER)
    if (!grant || grant.access_token === '') throw new Error('Wahoo is not connected')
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
      const grant = await deps.getOAuthToken(user, WAHOO_PROVIDER)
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
          error: 'Wahoo not configured — set the client ID and secret in Admin Settings',
          success: false,
        })
        return
      }
      const location = new URL(AUTHORIZE_URL)
      location.searchParams.append('client_id', credentials.clientId)
      location.searchParams.append('redirect_uri', redirectUri)
      location.searchParams.append('response_type', 'code')
      location.searchParams.append('scope', WAHOO_SCOPES.join(' '))
      location.searchParams.append(
        'state',
        signOAuthState({ provider: WAHOO_PROVIDER, user }, credentials.clientSecret, deps.now()),
      )
      res.json({ success: true, url: location.toString() })
    },

    async authCb(req: Request, res: Response) {
      const target = await handOverOAuthCallback(req.query, 'wahoo', async (state) => {
        const credentials = await getCredentials()
        if (!credentials) return 'not_configured'
        return verifyOAuthState(state, { provider: WAHOO_PROVIDER }, credentials.clientSecret, deps.now())
          ? null
          : 'invalid_state'
      })
      return res.redirect(target)
    },

    /** Links the Wahoo account to `user`, who must be the user that started the sign-in. */
    async complete(user: string, code: string, state: string): Promise<OAuthCompletion> {
      const credentials = await getCredentials()
      if (!credentials) return { ok: false, reason: 'not_configured' }
      const stateUser = verifyOAuthState(
        state,
        { provider: WAHOO_PROVIDER },
        credentials.clientSecret,
        deps.now(),
      )
      if (!stateUser) return { ok: false, reason: 'invalid_state' }
      if (stateUser !== user) {
        await deps.auditWarn(user, 'auth', 'Wahoo sign-in started by another account was refused')
        return { ok: false, reason: 'wrong_user' }
      }

      await deps.ensureUserSchema(user)
      const grant: { token: string; stored: boolean } = { stored: false, token: '' }
      try {
        const token = await tokenRequest({
          client_id: credentials.clientId,
          client_secret: credentials.clientSecret,
          code,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
        })
        grant.token = token.access_token
        // Before the token is stored, so a sign-in that cannot be linked leaves no grant behind.
        const wahooUserId = deps.onUserAuthenticated
          ? String((await getUser(token.access_token)).body.id)
          : null
        await storeGrant(user, token)
        grant.stored = true
        if (deps.onUserAuthenticated && wahooUserId) await deps.onUserAuthenticated(wahooUserId, user)
        await deps.clearSyncAuthFailures(user, [WAHOO_PROVIDER])
        return { ok: true }
      } catch (failure) {
        const redact = (error: unknown) =>
          [credentials.clientSecret, code, grant.token].reduce(
            (acc, secret) => redactSecret(acc, secret),
            error instanceof Error ? error.message : String(error),
          )
        await deps.auditWarn(user, 'auth', 'Wahoo OAuth connection failed', { error: redact(failure) })
        if (grant.token) {
          try {
            await api('DELETE', '/v1/permissions', grant.token)
          } catch (revokeFailure) {
            await deps.auditWarn(
              user,
              'auth',
              'Wahoo access could not be revoked after the connection failed',
              {
                error: redact(revokeFailure),
              },
            )
          }
          if (grant.stored) await deps.deleteOAuthToken(user, WAHOO_PROVIDER)
        }
        return { ok: false, reason: 'auth_failed' }
      }
    },

    /** Revokes the app's access at Wahoo (best effort) and deletes the grant here. Does nothing without a grant. */
    async disconnect(user: string): Promise<void> {
      const grant = await deps.getOAuthToken(user, WAHOO_PROVIDER)
      if (!grant || grant.access_token === '') return
      try {
        await api('DELETE', '/v1/permissions', await getAccessToken(user))
      } catch (error) {
        await deps.auditWarn(user, 'auth', 'Wahoo access could not be revoked', {
          error: error instanceof Error ? error.message : String(error),
        })
      }
      await deps.deleteOAuthToken(user, WAHOO_PROVIDER)
      await deps.clearSyncAuthFailures(user, [WAHOO_PROVIDER])
    },

    /** The Wahoo user the token belongs to. */
    getUser,

    /** One page of the user's workouts, newest first. */
    listWorkouts(token: string, page: number, perPage: number): Promise<WahooAnswer<WahooWorkoutPage>> {
      return api(
        'GET',
        `/v1/workouts?${new URLSearchParams({ page: String(page), per_page: String(perPage) })}`,
        token,
      )
    },

    /** A workout with its summary, whose `file.url` is the FIT file once Wahoo has processed the ride. */
    getWorkout(token: string, workoutId: number): Promise<WahooAnswer<WahooWorkout>> {
      return api('GET', `/v1/workouts/${encodeURIComponent(String(workoutId))}`, token)
    },

    /** Downloads a workout file from Wahoo's CDN: no token, and not counted against the rate limit. */
    async downloadFile(url: string, maxBytes: number): Promise<Uint8Array> {
      if (new URL(url).protocol !== 'https:') throw new Error('Wahoo named a workout file that is not https')
      const response = await deps.fetch(url, { method: 'GET' })
      if (!response.ok) throw wahooApiError(response.status, await errorSummaryOf(response))
      const declared = Number(response.headers.get('Content-Length'))
      if (Number.isFinite(declared) && declared > maxBytes) {
        await response.body?.cancel().catch(() => undefined)
        throw new Error(`The workout file is ${declared} bytes, more than the ${maxBytes} an import takes`)
      }
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (bytes.byteLength > maxBytes) {
        throw new Error(
          `The workout file is ${bytes.byteLength} bytes, more than the ${maxBytes} an import takes`,
        )
      }
      return bytes
    },
  }
}

export type WahooClient = ReturnType<typeof wahooClient>
