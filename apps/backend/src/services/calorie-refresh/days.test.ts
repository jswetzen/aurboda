import { describe, expect, test } from 'vitest'

import { mergeSpans, spansFollowing, takeLatestDays } from './days.ts'

const limits = { first: '2026-01-01', today: '2026-06-15' }

describe('spansFollowing', () => {
  test('runs from the changed weigh-in to the day of the next one', () => {
    expect(spansFollowing(['2026-06-02'], ['2026-05-30', '2026-06-05', '2026-06-09'], limits)).toEqual([
      { from: '2026-06-02', to: '2026-06-05' },
    ])
  })

  test('runs to today after the latest weigh-in, and no longer than a weigh-in counts', () => {
    expect(spansFollowing(['2026-06-10'], [], limits)).toEqual([{ from: '2026-06-10', to: '2026-06-15' }])
    expect(spansFollowing(['2026-02-01'], [], limits)).toEqual([{ from: '2026-02-01', to: '2026-05-02' }])
  })

  test('starts no earlier than the first day, and drops what ends before it', () => {
    const first = { ...limits, first: '2026-06-04' }
    expect(spansFollowing(['2026-06-02'], ['2026-06-05'], first)).toEqual([
      { from: '2026-06-04', to: '2026-06-05' },
    ])
    expect(spansFollowing(['2026-06-01'], ['2026-06-02'], first)).toEqual([])
  })
})

test('mergeSpans joins overlapping and adjoining spans', () => {
  expect(
    mergeSpans([
      { from: '2026-06-08', to: '2026-06-09' },
      { from: '2026-06-01', to: '2026-06-03' },
      { from: '2026-06-04', to: '2026-06-05' },
      { from: '2026-06-02', to: '2026-06-02' },
    ]),
  ).toEqual([
    { from: '2026-06-01', to: '2026-06-05' },
    { from: '2026-06-08', to: '2026-06-09' },
  ])
})

describe('takeLatestDays', () => {
  const spans = [
    { from: '2026-06-01', to: '2026-06-03' },
    { from: '2026-06-08', to: '2026-06-09' },
  ]

  test('takes the latest days and leaves the rest', () => {
    expect(takeLatestDays(spans, 3)).toEqual({
      rest: [{ from: '2026-06-01', to: '2026-06-02' }],
      taken: [
        { from: '2026-06-03', to: '2026-06-03' },
        { from: '2026-06-08', to: '2026-06-09' },
      ],
    })
  })

  test('takes all when there are fewer', () => {
    expect(takeLatestDays(spans, 31)).toEqual({ rest: [], taken: spans })
  })
})
