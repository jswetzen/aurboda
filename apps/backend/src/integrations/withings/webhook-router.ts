/**
 * Receives Withings data notifications. They are unsigned, so one is never trusted beyond "go look": it is
 * answered 200 at once (an unknown user and an unreadable body too, so Withings neither retries nor learns which
 * ids exist), and a mapped user gets a debounced pull with their own token. A profile notice of unlink or delete
 * only makes the grant be checked with Withings.
 */

import { type WebhookOk, type WithingsNotifyBody, withingsNotifyBodySchema } from '@aurboda/api-spec'

import { auditError, auditInfo } from '../../services/audit-log.ts'
import { type TypedRouter, typedRouter } from '../../typed-router.ts'

const DEBOUNCE_MS = 5000
const PROFILE_APPLI = 46

export interface WithingsWebhookRouterDeps {
  getUsernameByWithingsUserId: (withingsUserId: string) => Promise<string | null>
  syncWithingsForUser: (username: string, notifiedWindow?: { start: Date; end: Date }) => Promise<void>
  verifyWithingsGrant: (username: string) => Promise<void>
  auditInfo?: typeof auditInfo
  auditError?: typeof auditError
  logInfo?: (message: string) => void
  debounceMs?: number
}

export type WithingsWebhookRouter = TypedRouter & { clearPendingWebhookSyncs: () => void }

interface Pending {
  timeout: NodeJS.Timeout
  window?: { start: Date; end: Date }
}

const joinWindows = (
  a: { start: Date; end: Date } | undefined,
  b: { start: Date; end: Date } | undefined,
): { start: Date; end: Date } | undefined => {
  if (!a || !b) return a ?? b
  return {
    end: a.end > b.end ? a.end : b.end,
    start: a.start < b.start ? a.start : b.start,
  }
}

export const createWithingsWebhookRouter = (deps: WithingsWebhookRouterDeps): WithingsWebhookRouter => {
  const router = typedRouter() as WithingsWebhookRouter
  const info = deps.auditInfo ?? auditInfo
  const error = deps.auditError ?? auditError
  const logInfo = deps.logInfo ?? ((message: string) => console.info(message))
  const debounceMs = deps.debounceMs ?? DEBOUNCE_MS
  const pending = new Map<string, Pending>()

  const schedule = (
    key: string,
    run: (window?: { start: Date; end: Date }) => Promise<void>,
    window?: { start: Date; end: Date },
  ): void => {
    const existing = pending.get(key)
    if (existing) clearTimeout(existing.timeout)
    const merged = joinWindows(existing?.window, window)
    const timeout = setTimeout(() => {
      pending.delete(key)
      void run(merged)
    }, debounceMs)
    pending.set(key, { timeout, window: merged })
  }

  const scheduleSync = (username: string, window?: { start: Date; end: Date }): void =>
    schedule(
      `${username}:sync`,
      async (merged) => {
        try {
          await deps.syncWithingsForUser(username, merged)
        } catch (failure) {
          await error(username, 'sync', 'Notification-triggered Withings sync failed', {
            error: String(failure),
          })
        }
      },
      window,
    )

  const scheduleGrantCheck = (username: string): void =>
    schedule(`${username}:grant`, async () => {
      try {
        await deps.verifyWithingsGrant(username)
      } catch (failure) {
        await error(username, 'auth', 'Withings grant check failed', { error: String(failure) })
      }
    })

  router.clearPendingWebhookSyncs = (): void => {
    for (const { timeout } of pending.values()) clearTimeout(timeout)
    pending.clear()
  }

  router.get<Record<string, never>, WebhookOk>('/', (_req, res) => {
    res.status(200).end()
  })

  router.post<Record<string, never>, WebhookOk, WithingsNotifyBody>('/', async (req, res) => {
    res.json({ status: 'ok' })

    const parsed = withingsNotifyBodySchema.safeParse(req.body)
    if (!parsed.success) {
      logInfo('Withings notification with an unreadable body ignored')
      return
    }
    const { action, appli, enddate, startdate, userid } = parsed.data
    try {
      const username = await deps.getUsernameByWithingsUserId(userid)
      if (!username) {
        logInfo(`Withings notification (appli ${appli}) for an unknown user ignored`)
        return
      }
      await info(username, 'sync', `Withings notification: appli ${appli}${action ? ` ${action}` : ''}`)
      if (appli === PROFILE_APPLI) {
        if (action === 'unlink' || action === 'delete') scheduleGrantCheck(username)
        return
      }
      const window =
        startdate !== undefined && enddate !== undefined && startdate <= enddate
          ? { end: new Date(enddate * 1000), start: new Date(startdate * 1000) }
          : undefined
      scheduleSync(username, window)
    } catch (failure) {
      console.error('Withings notification could not be handled:', failure)
    }
  })

  return router
}
