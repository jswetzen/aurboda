import type { Activity } from '../../db/types.ts'
import type { ArchiveImportAdapter, ArchiveImportContext, FileOutcome } from './types.ts'

import { maxOf, minOf } from '../numeric-extremes.ts'
import { attempt, settle, tallied, unchanged } from './outcomes.ts'
import { parseZeroFirestore, type ZeroFast } from './zero-export.ts'

const SOURCE = 'zero'
const NO_RECORDS = 'nothing in the file looks like a fast, so Zero may have changed its export'
const EXTENDED_AFTER_MS = 24 * 3600_000

const joined = (...parts: (string | undefined)[]): string | undefined => {
  const kept = parts.filter((part): part is string => part !== undefined)
  return kept.length > 0 ? kept.join('; ') : undefined
}

const counted = (count: number, what: string): string | undefined =>
  count > 0 ? `${count} ${what}` : undefined

const fastExternalId = (fast: ZeroFast): string => `zero-fast-${fast.id}`

const fastActivity = (fast: ZeroFast, activityType: string) =>
  ({
    activity_type: activityType,
    data: {
      kind: fast.end.getTime() - fast.start.getTime() > EXTENDED_AFTER_MS ? 'extended' : 'intermittent',
      ...(fast.goal_hours === undefined ? {} : { goal_hours: fast.goal_hours }),
    },
    end_time: fast.end,
    external_id: fastExternalId(fast),
    source: SOURCE,
    start_time: fast.start,
    title: 'Fasting',
  }) satisfies Activity

/**
 * Each ended fast as a `zero` fasting, unless Aurboda has it: under its own id (live, or deleted here), or as a
 * fasting of any source that starts and ends within a minute of it.
 */
const importFile = async (ctx: ArchiveImportContext, bytes: Uint8Array): Promise<FileOutcome> => {
  const parsed = parseZeroFirestore(new TextDecoder().decode(bytes))
  const note = joined(
    counted(parsed.ongoing, 'ongoing fasts left out'),
    counted(parsed.unreadable, 'fasts without a readable start and end left out'),
  )
  if (parsed.fasts.length === 0) {
    return { message: joined('No fasts', note ?? NO_RECORDS), outcome: 'skipped' }
  }
  const activityType = await ctx.deps.zero.landCatalogActivityType(ctx.user, 'fasting')
  if (!activityType) return { message: 'Aurboda has no fasting activity type', outcome: 'failed' }

  const states = await ctx.deps.db.findActivityStates(ctx.user, SOURCE, parsed.fasts.map(fastExternalId))
  const stored: ZeroFast[] = []
  let already = 0
  let deleted = 0
  for (const fast of parsed.fasts) {
    const state = states.get(fastExternalId(fast))
    if (state === 'deleted') {
      deleted++
      continue
    }
    const activity = fastActivity(fast, activityType)
    if (state === 'live' || (await ctx.deps.zero.findEquivalentActivity(ctx.user, activity))) {
      already++
      continue
    }
    if (await ctx.deps.zero.insertActivity(ctx.user, activity)) stored.push(fast)
    else deleted++
  }

  const start = minOf(stored.map((fast) => fast.start.getTime()))
  const end = maxOf(stored.map((fast) => fast.end.getTime()))
  if (start !== undefined && end !== undefined) {
    ctx.deps.onActivityMutated?.(ctx.user, '*', new Date(start), new Date(end))
  }
  return tallied([
    {
      already,
      label: 'fasts',
      note: joined(counted(deleted, 'deleted in Aurboda'), note),
      written: stored.length,
    },
  ])
}

export const zeroAdapter: ArchiveImportAdapter = {
  complete: async () => {},

  /** A file sent again in the same run answers its first outcome. */
  importItem: async (ctx, path, bytes) => {
    const item = await ctx.deps.db.getItem(ctx.user, ctx.run.id, path)
    if (item && item.outcome !== 'indexed' && item.outcome !== 'failed') return unchanged(item)
    return settle(ctx, path, await attempt(() => importFile(ctx, bytes)))
  },

  ingestIndex: async () => ({ message: 'The Zero export has no index', outcome: 'skipped' }),

  neededItems: async (_ctx, paths) => paths,
}
