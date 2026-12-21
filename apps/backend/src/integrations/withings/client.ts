/**
 * Withings OAuth2 grant, measurements and data notifications. Every answer is HTTP 200 with a `status` code, so
 * failures are read from the body. Access tokens live 3 h; refresh tokens rotate on every refresh and the old one
 * dies 8 h later, so each refresh stores the new one at once.
 *
 * Notification subscriptions are per user: made after `complete`, re-made by `subscribePush`, and checked at most
 * daily by `ensurePush`. Their state is a sync-state row of its own (`withings_push`), which no sync writes.
 */

import type { WithingsPushStatus } from '@aurboda/api-spec'
import type { Request, Response } from 'express'

import axios, { type AxiosInstance, isAxiosError } from 'axios'
import { addSeconds, isAfter, subHours } from 'date-fns'

import type { OAuthToken, SyncState } from '../../db/types.ts'
import type {
  WithingsAnswer,
  WithingsMeasureBody,
  WithingsMeasureGroup,
  WithingsMeasureQuery,
  WithingsNotifyListBody,
  WithingsTokenBody,
} from './types.ts'

import {
  clearSyncAuthFailures,
  deleteOAuthToken,
  getOAuthToken,
  getSyncState,
  initializeSchema,
  markOAuthTokenRefused,
  resetSyncState,
  schemaInitialized,
  upsertOAuthToken,
  upsertSyncState,
} from '../../db/index.ts'
import { auditInfo, auditWarn } from '../../services/audit-log.ts'
import { getCentralDb } from '../../services/central-db.ts'
import { handOverOAuthCallback, type OAuthCompletion } from '../../services/oauth-completion.ts'
import { signOAuthState, verifyOAuthState } from '../../services/signed-oauth-state.ts'
import { redactSecret } from '../garmin/client.ts'

const NOT_CONFIGURED = 'Withings OAuth not configured — set credentials in Admin Settings'

export const WITHINGS_PROVIDER = 'withings'
export const WITHINGS_PUSH_PROVIDER = 'withings_push'
const WITHINGS_PUSH_DATA_TYPE = 'notify'

const WITHINGS_AUTH_URL = 'https://account.withings.com/oauth2_user/authorize2'
export const WITHINGS_API_BASE = 'https://wbsapi.withings.net'
const WITHINGS_TOKEN_URL = `${WITHINGS_API_BASE}/v2/oauth2`
const WITHINGS_MEASURE_URL = `${WITHINGS_API_BASE}/measure`
const WITHINGS_NOTIFY_URL = `${WITHINGS_API_BASE}/notify`

export const WITHINGS_SCOPES = ['user.metrics', 'user.info'] as const

/** Weight and body composition, temperature, blood pressure / heart rate / SpO2, and profile changes. */
export const WITHINGS_NOTIFY_APPLIS = [1, 2, 4, 46] as const

const NOTIFY_COMMENT = 'Aurboda'

/** Refresh an access token this close to expiry rather than risk a refusal mid-sync. */
const TOKEN_EXPIRY_BUFFER_SECONDS = 100

/** How often a scheduled sync checks that the subscriptions still stand. */
const PUSH_CHECK_HOURS = 24

/** Withings' own status codes for a refused token, and for too many requests. */
const AUTH_FAILURE_STATUSES = new Set([100, 101, 102, 200, 401])
export const WITHINGS_RATE_LIMIT_STATUS = 601

export interface WithingsCredentials {
  clientId: string
  clientSecret: string
}

/** Resolves the admin-configured OAuth app, or `null` when the server has none. */
export type WithingsCredentialGetter = () => Promise<WithingsCredentials | null>

export interface WithingsClientDeps {
  auditInfo: typeof auditInfo
  auditWarn: typeof auditWarn
  clearSyncAuthFailures: (user: string, providers: string[]) => Promise<void>
  deleteOAuthToken: (user: string, provider: string) => Promise<boolean>
  deleteUserMappingByUsername: (username: string) => Promise<boolean>
  ensureUserSchema: (user: string) => Promise<void>
  getOAuthToken: (user: string, provider: string) => Promise<OAuthToken | null>
  getSyncState: (user: string, provider: string, dataType: string) => Promise<SyncState | null>
  markOAuthTokenRefused: (user: string, provider: string, refreshToken?: string) => Promise<void>
  resetSyncState: (user: string, provider: string, dataType?: string) => Promise<void>
  upsertOAuthToken: (user: string, token: OAuthToken) => Promise<void>
  upsertSyncState: (user: string, state: SyncState) => Promise<void>
  upsertUserMapping: (withingsUserId: string, username: string) => Promise<void>
  http: AxiosInstance
  now: () => Date
}

/** A Withings answer whose `status` is not 0, or an HTTP failure (`status` is then the HTTP status). */
export interface WithingsApiError extends Error {
  /** The HTTP status, or the `status` of Withings' JSON answer. */
  status: number
}

export const withingsApiError = (message: string, status: number): WithingsApiError =>
  Object.assign(new Error(message), { name: 'WithingsApiError', status })

export const isWithingsApiError = (error: unknown): error is WithingsApiError =>
  error instanceof Error && error.name === 'WithingsApiError'

export const isWithingsRateLimit = (error: unknown): error is WithingsApiError =>
  isWithingsApiError(error) && (error.status === WITHINGS_RATE_LIMIT_STATUS || error.status === 429)

export const isWithingsAuthFailure = (error: unknown): error is WithingsApiError =>
  isWithingsApiError(error) && AUTH_FAILURE_STATUSES.has(error.status)

/** Withings turned the refresh token down; a misconfigured app (wrong secret) is the server's, not the user's. */
const isRefreshRefused = (error: unknown): boolean =>
  isWithingsAuthFailure(error) || (isWithingsApiError(error) && /refresh.?token/i.test(error.message))

const defaultDeps = (): WithingsClientDeps => ({
  auditInfo,
  auditWarn,
  clearSyncAuthFailures,
  deleteOAuthToken,
  deleteUserMappingByUsername: (username) => getCentralDb().deleteWithingsUserMappingByUsername(username),
  ensureUserSchema: async (user) => {
    if (!(await schemaInitialized(user))) await initializeSchema(user)
  },
  getOAuthToken,
  getSyncState,
  http: axios.create({ headers: { Accept: 'application/json' } }),
  markOAuthTokenRefused,
  now: () => new Date(),
  resetSyncState,
  upsertOAuthToken,
  upsertSyncState,
  upsertUserMapping: (withingsUserId, username) =>
    getCentralDb().upsertWithingsUserMapping(withingsUserId, username),
})

/** The OAuth callback URL — also the callback URI the admin registers with Withings. */
export const withingsRedirectUri = (apiBaseUrl: string): string => `${apiBaseUrl}/auth/withingscb`

/** Where Withings sends data notifications. */
export const withingsNotifyUrl = (apiBaseUrl: string): string => `${apiBaseUrl}/webhooks/withings`

const formOf = (fields: Record<string, string | number>): URLSearchParams =>
  new URLSearchParams(Object.entries(fields).map(([key, value]) => [key, String(value)]))

const pushStatusOf = (state: SyncState | null): WithingsPushStatus => {
  if (!state) return { checked_at: null, error: null, status: 'unknown' }
  return {
    checked_at: (state.updated_at ?? state.last_sync_time)?.toISOString() ?? null,
    error: state.status === 'error' ? (state.error_message ?? null) : null,
    status: state.status === 'error' ? 'failed' : 'subscribed',
  }
}

export const withingsClient = (
  getCredentials: WithingsCredentialGetter,
  apiBaseUrl: string,
  overrides: Partial<WithingsClientDeps> = {},
) => {
  const deps: WithingsClientDeps = { ...defaultDeps(), ...overrides }
  const redirectUri = withingsRedirectUri(apiBaseUrl)
  const notifyUrl = withingsNotifyUrl(apiBaseUrl)
  /** Refresh tokens rotate: callers on this instance share one in-flight refresh per user. */
  const refreshing = new Map<string, Promise<string>>()

  const post = async <T>(url: string, form: URLSearchParams, token?: string): Promise<T> => {
    let answer: WithingsAnswer<T>
    try {
      const response = await deps.http.post<WithingsAnswer<T>>(url, form, {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      })
      answer = response.data
    } catch (error) {
      if (isAxiosError(error) && error.response) {
        throw withingsApiError(`Withings HTTP ${error.response.status}`, error.response.status)
      }
      throw error
    }
    if (answer?.status !== 0) {
      const status = typeof answer?.status === 'number' ? answer.status : -1
      throw withingsApiError(`Withings status ${status}${answer?.error ? ` — ${answer.error}` : ''}`, status)
    }
    return answer.body as T
  }

  const tokenRequest = (fields: Record<string, string>): Promise<WithingsTokenBody> =>
    post<WithingsTokenBody>(WITHINGS_TOKEN_URL, formOf({ action: 'requesttoken', ...fields }))

  const storeGrant = async (user: string, token: WithingsTokenBody): Promise<void> => {
    await deps.upsertOAuthToken(user, {
      access_token: token.access_token,
      expires_at: addSeconds(deps.now(), token.expires_in),
      provider: WITHINGS_PROVIDER,
      refresh_token: token.refresh_token,
      scopes: token.scope ? token.scope.split(',') : undefined,
    })
  }

  const liveGrant = async (user: string): Promise<OAuthToken | null> => {
    const grant = await deps.getOAuthToken(user, WITHINGS_PROVIDER)
    return grant && grant.access_token !== '' ? grant : null
  }

  const refresh = (user: string, refreshToken: string): Promise<string> => {
    const inFlight = refreshing.get(user)
    if (inFlight) return inFlight
    const run = (async () => {
      const credentials = await getCredentials()
      if (!credentials) throw new Error('Withings grant exists but the server has no Withings credentials')
      try {
        const refreshed = await tokenRequest({
          client_id: credentials.clientId,
          client_secret: credentials.clientSecret,
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        })
        await storeGrant(user, refreshed)
        return refreshed.access_token
      } catch (error) {
        if (isRefreshRefused(error)) {
          await deps.markOAuthTokenRefused(user, WITHINGS_PROVIDER, refreshToken)
        }
        throw error
      }
    })().finally(() => refreshing.delete(user))
    refreshing.set(user, run)
    return run
  }

  const getAccessToken = async (user: string): Promise<string> => {
    const grant = await liveGrant(user)
    if (!grant) throw new Error('Withings is not connected')
    const stillValid =
      grant.expires_at !== undefined &&
      isAfter(addSeconds(grant.expires_at, -TOKEN_EXPIRY_BUFFER_SECONDS), deps.now())
    if (stillValid || !grant.refresh_token) return grant.access_token
    return refresh(user, grant.refresh_token)
  }

  const recordPush = async (user: string, failures: string[]): Promise<WithingsPushStatus> => {
    const now = deps.now()
    await deps.upsertSyncState(user, {
      data_type: WITHINGS_PUSH_DATA_TYPE,
      error_message: failures.length > 0 ? failures.join('; ') : undefined,
      last_sync_time: failures.length > 0 ? undefined : now,
      provider: WITHINGS_PUSH_PROVIDER,
      status: failures.length > 0 ? 'error' : 'idle',
    })
    return pushStatusOf(await deps.getSyncState(user, WITHINGS_PUSH_PROVIDER, WITHINGS_PUSH_DATA_TYPE))
  }

  /** Subscribes every appli; a refusal is recorded and audited, never thrown. */
  const subscribePush = async (user: string): Promise<WithingsPushStatus> => {
    const failures: string[] = []
    let token: string
    try {
      token = await getAccessToken(user)
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error))
      await deps.auditWarn(user, 'sync', 'Withings push subscription failed', { error: failures[0] })
      return recordPush(user, failures)
    }
    for (const appli of WITHINGS_NOTIFY_APPLIS) {
      try {
        await post(
          WITHINGS_NOTIFY_URL,
          formOf({ action: 'subscribe', appli, callbackurl: notifyUrl, comment: NOTIFY_COMMENT }),
          token,
        )
      } catch (error) {
        failures.push(`appli ${appli}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (failures.length > 0) {
      await deps.auditWarn(user, 'sync', 'Withings push subscription failed', {
        callback_url: notifyUrl,
        error: failures.join('; '),
      })
    } else {
      await deps.auditInfo(user, 'sync', 'Withings push subscribed', { applis: [...WITHINGS_NOTIFY_APPLIS] })
    }
    return recordPush(user, failures)
  }

  return {
    redirectUri,
    notifyUrl,

    async isConfigured(): Promise<boolean> {
      return (await getCredentials()) !== null
    },

    async isConnected(user: string): Promise<boolean> {
      return (await liveGrant(user)) !== null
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
        res.status(400).json({ error: NOT_CONFIGURED, success: false })
        return
      }
      const location = new URL(WITHINGS_AUTH_URL)
      location.searchParams.append('response_type', 'code')
      location.searchParams.append('client_id', credentials.clientId)
      location.searchParams.append('scope', WITHINGS_SCOPES.join(','))
      location.searchParams.append('redirect_uri', redirectUri)
      location.searchParams.append(
        'state',
        signOAuthState({ provider: WITHINGS_PROVIDER, user }, credentials.clientSecret, deps.now()),
      )
      res.json({ success: true, url: location.toString() })
    },

    /**
     * Withings' redirect carries no Aurboda login, so it only hands the code and state to the signed-in page,
     * which finishes through `complete`.
     */
    async authCb(req: Request, res: Response) {
      const target = await handOverOAuthCallback(req.query, 'withings', async (state) => {
        const credentials = await getCredentials()
        if (!credentials) return 'not_configured'
        return verifyOAuthState(state, { provider: WITHINGS_PROVIDER }, credentials.clientSecret, deps.now())
          ? null
          : 'invalid_state'
      })
      return res.redirect(target)
    },

    /** Links the Withings account to `user`, who must be the user that started the sign-in. */
    async complete(user: string, code: string, state: string): Promise<OAuthCompletion> {
      const credentials = await getCredentials()
      if (!credentials) return { ok: false, reason: 'not_configured' }

      const stateUser = verifyOAuthState(
        state,
        { provider: WITHINGS_PROVIDER },
        credentials.clientSecret,
        deps.now(),
      )
      if (!stateUser) return { ok: false, reason: 'invalid_state' }
      if (stateUser !== user) {
        await deps.auditWarn(user, 'auth', 'Withings sign-in started by another account was refused')
        return { ok: false, reason: 'wrong_user' }
      }

      await deps.ensureUserSchema(user)

      try {
        // The code lives 30 seconds: exchange it before anything else.
        const token = await tokenRequest({
          client_id: credentials.clientId,
          client_secret: credentials.clientSecret,
          code,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
        })
        await storeGrant(user, token)
        await deps.upsertUserMapping(String(token.userid), user)
        await deps.clearSyncAuthFailures(user, [WITHINGS_PROVIDER])
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure)
        await deps.auditWarn(user, 'auth', 'Withings OAuth connection failed', {
          error: [credentials.clientSecret, code].reduce((acc, secret) => redactSecret(acc, secret), message),
        })
        return { ok: false, reason: 'auth_failed' }
      }

      await subscribePush(user)
      return { ok: true }
    },

    /**
     * Revokes the notifications (best effort), then drops the mapping, the grant and the push state. A grant
     * Withings no longer honours must not keep the local connection alive.
     */
    async disconnect(user: string): Promise<void> {
      const grant = await deps.getOAuthToken(user, WITHINGS_PROVIDER)
      if (grant && grant.access_token !== '') {
        try {
          const token = await getAccessToken(user)
          for (const appli of WITHINGS_NOTIFY_APPLIS) {
            try {
              await post(
                WITHINGS_NOTIFY_URL,
                formOf({ action: 'revoke', appli, callbackurl: notifyUrl }),
                token,
              )
            } catch {
              // An appli never subscribed answers an error; the others must still be revoked.
            }
          }
        } catch (error) {
          console.warn(
            `Withings notification revoke failed for ${user}, disconnecting anyway:`,
            error instanceof Error ? error.message : String(error),
          )
        }
      }
      await deps.deleteUserMappingByUsername(user)
      if (grant) await deps.deleteOAuthToken(user, WITHINGS_PROVIDER)
      await deps.resetSyncState(user, WITHINGS_PUSH_PROVIDER)
      await deps.clearSyncAuthFailures(user, [WITHINGS_PROVIDER])
    },

    /**
     * Asks Withings for a new access token, which it refuses once the user unlinked Aurboda; the refusal marks
     * the grant as `getAccessToken` does. Answers whether the grant still stands.
     */
    async verifyGrant(user: string): Promise<'ok' | 'refused' | 'not_connected' | 'unavailable'> {
      const grant = await liveGrant(user)
      if (!grant?.refresh_token) return 'not_connected'
      try {
        await refresh(user, grant.refresh_token)
        return 'ok'
      } catch (error) {
        return isRefreshRefused(error) ? 'refused' : 'unavailable'
      }
    },

    /** Every measure group the query matches, following `more`/`offset` until Withings has no more. */
    async getMeasureGroups(
      token: string,
      query: WithingsMeasureQuery,
      meastypes: readonly number[],
    ): Promise<WithingsMeasureGroup[]> {
      const groups: WithingsMeasureGroup[] = []
      let offset: number | undefined
      for (;;) {
        const body = await post<WithingsMeasureBody>(
          WITHINGS_MEASURE_URL,
          formOf({
            action: 'getmeas',
            category: 1,
            meastypes: meastypes.join(','),
            ...query,
            ...(offset !== undefined ? { offset } : {}),
          }),
          token,
        )
        groups.push(...(body?.measuregrps ?? []))
        const more = body?.more === true || (typeof body?.more === 'number' && body.more > 0)
        if (!more || typeof body?.offset !== 'number' || body.offset === offset) return groups
        offset = body.offset
      }
    },

    subscribePush,

    async getPushStatus(user: string): Promise<WithingsPushStatus> {
      return pushStatusOf(await deps.getSyncState(user, WITHINGS_PUSH_PROVIDER, WITHINGS_PUSH_DATA_TYPE))
    },

    /**
     * At most once a day: asks Withings which notifications stand and subscribes again when one of ours is
     * missing. A subscription refused while the notify URL was unreachable heals this way once it is reachable.
     */
    async ensurePush(user: string): Promise<void> {
      const state = await deps.getSyncState(user, WITHINGS_PUSH_PROVIDER, WITHINGS_PUSH_DATA_TYPE)
      const checkedAt = state?.updated_at ?? state?.last_sync_time
      if (checkedAt && isAfter(checkedAt, subHours(deps.now(), PUSH_CHECK_HOURS))) return
      try {
        const token = await getAccessToken(user)
        const listed = await post<WithingsNotifyListBody>(
          WITHINGS_NOTIFY_URL,
          formOf({ action: 'list' }),
          token,
        )
        const ours = new Set(
          (listed?.profiles ?? []).filter((p) => p.callbackurl === notifyUrl).map((p) => Number(p.appli)),
        )
        if (WITHINGS_NOTIFY_APPLIS.every((appli) => ours.has(appli))) {
          await recordPush(user, [])
          return
        }
      } catch {
        // A failed list is no reason not to try subscribing, which records its own failure.
      }
      await subscribePush(user)
    },
  }
}

export type WithingsClient = ReturnType<typeof withingsClient>
