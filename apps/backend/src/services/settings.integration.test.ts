import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import type * as CentralDbModule from './central-db.ts'

import { query } from '../db/connection.ts'
import {
  activityTypeExists,
  findActivityTypeForName,
  getActivityById,
  insertActivity,
  insertActivityTypeDefinition,
  insertTimeSeries,
  listSyncAuthFailures,
  upsertSyncState,
} from '../db/index.ts'
import { getUserSettings, upsertUserSettings } from '../db/settings.ts'
import { calendarRef } from '../integrations/ical/credentials.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { dayKey, shiftDayKey } from './day-keys.ts'
import { getGoalHistory } from './goal-history.ts'
import { getGoalsProgress } from './goals.ts'
import { setTagMapping, validateAndUpdateSettings } from './settings.ts'

vi.mock('./central-db.ts', async (importActual) => ({
  ...(await importActual<typeof CentralDbModule>()),
  getCentralDb: () => ({
    getLastFmApiKey: async () => null,
    getServerSetting: async () => null,
    isAdmin: async () => false,
  }),
}))

const CONTAINER_TIMEOUT = 120_000

describe('setTagMapping (integration)', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
    await query(getTestUser(), `DELETE FROM activity_type_definitions WHERE is_builtin = false`)
  })

  const givenTaggedActivity = async (tagKey: string, activityType: string) => {
    const user = getTestUser()
    if (!(await activityTypeExists(user, activityType))) {
      await insertActivityTypeDefinition(user, {
        display_category: 'other',
        display_name: activityType,
        name: activityType,
      })
    }
    const id = await insertActivity(user, {
      activity_type: activityType,
      data: { tag_key: tagKey },
      end_time: new Date('2026-03-01T21:00:00Z'),
      external_id: `oura-${tagKey}`,
      source: 'oura',
      start_time: new Date('2026-03-01T20:00:00Z'),
    })
    return { id, user }
  }

  test('a name that is not a type yet creates it and moves the activities to it', async () => {
    const { id, user } = await givenTaggedActivity('tag_generic_sauna', 'yoga')
    await query(user, `DELETE FROM activity_type_definitions WHERE name = 'sauna'`)

    const mapping = await setTagMapping(user, 'tag_generic_sauna', 'sauna', '🧖')

    expect(mapping).toEqual({ tag_generic_sauna: 'sauna' })
    expect(await activityTypeExists(user, 'sauna')).toBe(true)
    expect((await getActivityById(user, id))?.activity_type).toBe('sauna')
    const settings = await getUserSettings(user)
    expect(settings?.tag_mappings).toEqual({ tag_generic_sauna: 'sauna' })
    expect(settings?.item_icons).toEqual({ 'activity:sauna': '🧖' })
  })

  test('the icon is stored under the id key of the type the name resolves to (#2366)', async () => {
    const user = getTestUser()
    await upsertUserSettings(user, { item_icons: { Coffee: '🍵' } })

    await setTagMapping(user, 'tag_x', 'Coffee', '☕')

    expect((await getUserSettings(user))?.item_icons).toEqual({ 'activity:coffee': '☕' })
  })

  test('a display name moves the activities to its snake-cased type and keeps the name in the mapping', async () => {
    const { id, user } = await givenTaggedActivity('tag_cold_plunge', 'yoga')

    const mapping = await setTagMapping(user, 'tag_cold_plunge', 'Cold Plunge')

    expect(mapping).toEqual({ tag_cold_plunge: 'Cold Plunge' })
    expect(await activityTypeExists(user, 'cold_plunge')).toBe(true)
    expect((await getActivityById(user, id))?.activity_type).toBe('cold_plunge')
    expect((await getUserSettings(user))?.tag_mappings).toEqual({ tag_cold_plunge: 'Cold Plunge' })
  })

  test('an existing type is used as it is', async () => {
    const { id, user } = await givenTaggedActivity('tag_generic_meditation', 'yoga')
    await givenTaggedActivity('tag_unrelated', 'meditation')
    const typesBefore = (await query(user, `SELECT count(*)::int AS n FROM activity_type_definitions`))
      .rows[0].n

    await setTagMapping(user, 'tag_generic_meditation', 'meditation')

    expect((await getActivityById(user, id))?.activity_type).toBe('meditation')
    expect((await query(user, `SELECT count(*)::int AS n FROM activity_type_definitions`)).rows[0].n).toBe(
      typesBefore,
    )
  })

  test('concurrent mappings of different keys to one name all land (#2299)', async () => {
    const user = getTestUser()
    const keys = ['tag_sauna', 'tag_sauna_evening', 'tag_sauna_x', 'tag_sauna_y']

    await Promise.all(keys.map((key) => setTagMapping(user, key, 'Infrared Sauna', '🧖')))

    const settings = await getUserSettings(user)
    expect(settings?.tag_mappings).toEqual(Object.fromEntries(keys.map((key) => [key, 'Infrared Sauna'])))
    expect(settings?.item_icons).toEqual({ 'activity:infrared_sauna': '🧖' })
  })

  test('concurrent mappings to different names keep every name and icon (#2299)', async () => {
    const user = getTestUser()
    const mappings = [
      { icon: '🧖', key: 'tag_sauna', name: 'Infrared Sauna' },
      { icon: '🧊', key: 'tag_cold', name: 'Cold Plunge' },
      { icon: '☕', key: 'tag_coffee', name: 'Morning Coffee' },
      { icon: '🧘', key: 'tag_yoga', name: 'Yin Yoga' },
    ]

    await Promise.all(mappings.map(({ icon, key, name }) => setTagMapping(user, key, name, icon)))

    const settings = await getUserSettings(user)
    expect(settings?.tag_mappings).toEqual(Object.fromEntries(mappings.map(({ key, name }) => [key, name])))
    const typeIcons = await Promise.all(
      mappings.map(async ({ icon, name }) => [`activity:${await findActivityTypeForName(user, name)}`, icon]),
    )
    expect(settings?.item_icons).toEqual(Object.fromEntries(typeIcons))
  })
})

describe('validateAndUpdateSettings (integration)', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('concurrent icon updates of different items all land (#2311)', async () => {
    const user = getTestUser()
    await upsertUserSettings(user, { item_icons: { Coffee: '☕' } })
    const icons = { 'exercise:Running': '🏃', 'exercise:Yoga': '🧘', Sauna: '🧖', Tea: '🍵' }

    const results = await Promise.all(
      Object.entries(icons).map(([item, icon]) =>
        validateAndUpdateSettings(user, { item_icons: { [item]: icon } }),
      ),
    )

    expect(results.every((result) => result.success)).toBe(true)
    expect((await getUserSettings(user))?.item_icons).toEqual({ Coffee: '☕', ...icons })
  })

  test('concurrent stale-data days of different sources both land', async () => {
    const user = getTestUser()

    await Promise.all([
      validateAndUpdateSettings(user, { sync_stale_days: { oura: 5 } }),
      validateAndUpdateSettings(user, { sync_stale_days: { owntracks: 0 } }),
    ])

    expect((await getUserSettings(user))?.sync_stale_days).toEqual({ oura: 5, owntracks: 0 })
  })

  test("a unit change reads the other unit's step as the new unit's default", async () => {
    const user = getTestUser()
    await validateAndUpdateSettings(user, { strength_weight_step: 0.5 })

    const lb = await validateAndUpdateSettings(user, { strength_weight_unit: 'lb' })

    expect(lb.strength_weight_unit).toBe('lb')
    expect(lb.strength_weight_step).toBe(5)
    expect((await getUserSettings(user))?.strength_weight_step).toBe(0.5)
  })

  test('null on a source resets it to its default, and null for the field resets every source', async () => {
    const user = getTestUser()
    await validateAndUpdateSettings(user, { sync_stale_days: { oura: 5, owntracks: 0 } })

    const reset = await validateAndUpdateSettings(user, { sync_stale_days: { oura: null } })
    expect(reset.sync_stale_days.oura).toBe(3)
    expect(reset.sync_stale_days.owntracks).toBe(0)

    await validateAndUpdateSettings(user, { sync_stale_days: { owntracks: null } })
    expect((await getUserSettings(user))?.sync_stale_days).toBeUndefined()

    await validateAndUpdateSettings(user, { sync_stale_days: { garmin: 10, lastfm: 0 } })
    const all = await validateAndUpdateSettings(user, { sync_stale_days: null })
    expect(all.sync_stale_days.garmin).toBe(3)
    expect(all.sync_stale_days.lastfm).toBe(3)
    expect((await getUserSettings(user))?.sync_stale_days).toBeUndefined()
  })

  test('a calendar URL and password are stored, kept by a list sent back without them, and never returned', async () => {
    const user = getTestUser()
    const home = { name: 'Home', url: 'https://cloud.example.org/home.ics', username: 'alice' }
    await validateAndUpdateSettings(user, { calendars: [{ ...home, password: 's3cret' }] })

    const work = { name: 'Work', url: 'https://cal.example.org/work.ics' }
    const result = await validateAndUpdateSettings(user, {
      calendars: [{ name: 'Home', username: 'alice' }, work],
    })

    expect((await getUserSettings(user))?.calendars).toEqual([{ ...home, password: 's3cret' }, work])
    expect(result.calendars).toEqual([
      {
        host: 'cloud.example.org',
        name: 'Home',
        password_set: true,
        ref: calendarRef(home.url),
        username: 'alice',
      },
      { host: 'cal.example.org', name: 'Work', password_set: false, ref: calendarRef(work.url) },
    ])
  })

  test("a new source key clears that source's stored sync refusal", async () => {
    const user = getTestUser()
    const refused = new Date('2026-11-01T10:00:00Z')
    await upsertSyncState(user, {
      auth_failed_at: refused,
      data_type: 'productivity',
      provider: 'rescuetime',
      status: 'error',
    })
    await upsertSyncState(user, {
      auth_failed_at: refused,
      data_type: 'scrobbles',
      provider: 'lastfm',
      status: 'error',
    })

    const result = await validateAndUpdateSettings(user, { rescue_time_key: 'new-key' })

    expect(result.success).toBe(true)
    expect(await listSyncAuthFailures(user)).toEqual([
      { auth_failed_at: refused, data_type: 'scrobbles', provider: 'lastfm' },
    ])
  })
})

describe('a weight goal from saving to projecting (integration)', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  const DAY_MS = 86_400_000
  const id = '00000000-0000-4000-8000-000000000078'
  const goal = (target: object) => ({
    aggregation: 'mean',
    display_period: 'daily',
    goal_type: 'trend',
    half_life_days: 7,
    id,
    pattern: 'weight',
    source_type: 'metric',
    target,
  })
  const savedTarget = async (target: object) => {
    const result = await validateAndUpdateSettings(getTestUser(), { goals: [goal(target)] })
    expect(result.error).toBeUndefined()
    const [saved] = result.goals
    return saved?.goal_type === 'trend' ? saved.target : undefined
  }

  test('saving fills in the start, and the trend is projected to the target', async () => {
    const user = getTestUser()
    const now = Date.now()
    const today = dayKey(new Date(now), 'UTC')
    await insertTimeSeries(
      user,
      Array.from({ length: 61 }, (_, ago) => ({
        metric: 'weight' as const,
        source: 'aurboda' as const,
        time: new Date(now - ago * DAY_MS - 60_000),
        value: 80 + ago * 0.05,
      })),
    )

    const fresh = await savedTarget({ value: 78 })
    expect(fresh?.start_date).toBe(today)
    // The trend lags a falling weight, so it is a little above today's 80 kg.
    expect(fresh?.start_value).toBeGreaterThan(80)
    expect(fresh?.start_value).toBeLessThan(81.5)

    const start_date = shiftDayKey(today, -30)
    const backdated = await savedTarget({ rate_pct_per_week: 0.5, start_date, value: 78 })
    expect(backdated?.start_value).toBeGreaterThan(81.5)

    const resaved = await savedTarget({ value: 77 })
    expect(resaved).toEqual({ start_date, start_value: backdated?.start_value, value: 77 })

    await savedTarget({ rate_pct_per_week: 0.5, value: 78 })
    const [progress] = await getGoalsProgress(user)
    if (progress?.goal_type !== 'trend' || !progress.target) throw new Error('expected a target goal')
    expect(progress.max).toBeUndefined()
    expect(progress.target.status).toBe('projected')
    expect(progress.target.progress).toBeGreaterThan(0.2)
    expect(progress.target.pace_per_week).toBeCloseTo(-0.35, 1)
    expect(progress.target.projection!.earliest > today).toBe(true)
    expect(progress.target.plan?.rate_pct_per_week).toBeCloseTo(0.5, 1)

    const history = await getGoalHistory(user, id, { bucket: 'day', lookback_days: 30 })
    expect(history).toMatchObject({ max: 78, plan: { date: progress.target.plan!.date, start_date } })
  })

  test('a target date that is not after the start is refused and leaves the goals alone', async () => {
    const user = getTestUser()
    await savedTarget({ value: 78 })
    const result = await validateAndUpdateSettings(user, {
      goals: [{ ...goal({ date: '2020-01-01', value: 70 }), id: '00000000-0000-4000-8000-000000000079' }],
    })
    expect(result).toMatchObject({ error: 'The target date must be after the start date', success: false })
    expect((await getGoalsProgress(user)).map((p) => p.id)).toEqual([id])
  })
})
