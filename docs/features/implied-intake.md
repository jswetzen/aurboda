# Estimated intake

How much you eat, worked out without logging food: if you know what you burn and how your weight
changes, what you ate is what makes the two agree. Aurboda estimates it from your weigh-ins and your
[calories burned](calories.md) and stores it as a built-in metric:

| Metric           | Value                                        | Unit           |
| ---------------- | -------------------------------------------- | -------------- |
| `implied_intake` | Estimated calorie intake, averaged over days | `kcal` per day |

It is a level (averaged, never summed), with no better direction, and source `aurboda`. It works
wherever a built-in metric does: Chart Explorer, dashboard cards and charts, goals, correlations, the
Data page, the data export and the MCP metric tools. Its metric page (`/metric/implied_intake`) also
shows the estimate with its interval and what speaks against it, for a window of 14, 28 or 42 days.

## How a value is calculated

> intake = calories burned per day + 7,700 × weight change in kg per day

Both terms come from a window of local days (in your time zone), 28 by default and 14 to 42 on request:

- **Weight change.** The slope of a straight line fitted (least squares) to your weigh-ins. The raw
  `weight` values of every source are used, never the smoothed trend. Weigh-ins of the same day are
  averaged to one value, since the same reading often arrives from several sources. Losing weight
  makes the slope negative, so the estimate falls below what you burn.
- **Calories burned.** The mean of the daily `calories_total` over the window's complete days that
  have one. Today is left out, being partial, while today's weigh-in counts. So is the latest day with a
  total until a later day has one, since a watch or phone last synced during that day has sent only part of
  it. The totals are those of
  your [`energy_source`](calories.md#calories-from-a-provider); a day without a total is left out,
  never filled in from another source or its neighbours.

7,700 kcal is the usual figure for the energy in a kilogram of body weight that is mostly fat.

**The 80% interval** combines the uncertainty of both terms: the standard error of the slope
(times 7,700) and that of the mean of the daily calories. The half-width is their root sum of squares times
the 0.90 quantile of Student's t, with the smaller of the two terms' degrees of freedom.

### Flagged periods

Weigh-ins inside an activity flagged `exclude_from_baseline`, and the calorie days it overlaps, are
left out (see [Correlations](../correlations.md)). `include_flagged` on the endpoint and the MCP tool
keeps them; the stored metric always leaves them out.

## When there is no estimate

A window short of data has no value, and `missing` says why:

| Reason          | Needed                                   |
| --------------- | ---------------------------------------- |
| `weigh_ins`     | Weigh-ins on at least 6 days             |
| `weigh_in_span` | The first and last at least 7 days apart |
| `calorie_days`  | At least 7 complete days with calories   |
| `implausible`   | A calculated intake above zero kcal      |

## When not to rely on it

An estimate is `trusted` unless one of these `untrusted_reasons` applies:

| Reason             | Applies when                                                              |
| ------------------ | ------------------------------------------------------------------------- |
| `short_span`       | The weigh-ins span less than half the window                              |
| `few_calorie_days` | Fewer than half the window's days have calories                           |
| `wide_interval`    | The interval reaches more than 500 kcal to each side                      |
| `intake_changed`   | The older and the newer half of the window give clearly different intakes |

For `intake_changed` the intake is estimated for each half by itself. They count as different when they
are more than 500 kcal apart and the difference is more than 1.96 times its standard error. A half
with weigh-ins on fewer than 4 days, spanning less than 5 days, or with fewer than 4 calorie days
cannot tell, and the check is skipped.

After a large change in what you eat, the body's water and glycogen shift for a week or two and the
weight moves by more than the calories explain. Without a food log that change is visible only in the
weights themselves, so the estimate is marked rather than any days dropped. If you know when it was,
you can leave the period out yourself: add an activity over it with `exclude_from_baseline`.

## REST and MCP

`GET /metrics/implied-intake` and the MCP tool `get_implied_intake` give the estimate for one window:

| Parameter         | Meaning                                                               |
| ----------------- | --------------------------------------------------------------------- |
| `window_days`     | 14 to 42, default 28                                                  |
| `date`            | Last local day of the window, default today; a future date is refused |
| `include_flagged` | Keep the data of flagged periods                                      |

The answer holds the `value` and `interval`, the two terms (`expenditure`, `weight_slope_kg_per_week`),
`n_weigh_ins` and `n_calorie_days`, the complete days without counted calories (`excluded_days`), `trusted`
with `untrusted_reasons`, `missing`, the `energy_source`, and `flagged_exclusion` when a flagged period
overlaps the window.

## The stored metric

One value per local day, at noon, from the first weigh-in through today: the 28-day estimate ending that
day, in whole kcal. A day without an estimate stores nothing. An estimate that is not trusted is stored
like any other, so a chart of the metric does not tell the two apart; ask the endpoint for a given `date`.

Every five minutes Aurboda checks each user (pg-boss queue `strength-score-sweep`, the sweep that also
keeps the [strength score](strength-score.md#stored-as-daily-metrics) current) and recalculates the
series when one of these changed: the weigh-ins, the calories of the last 60 complete days, the arrival of today's first calories, the flagged
periods, the energy source, the time zone, or the date. A change to calories older than 60 days is
therefore picked up by the first run of the next day. Without any weigh-in nothing is stored.

The metric cannot be added, imported, logged by a check-in, deleted or merged into by hand, through REST
or MCP, and it is never sent to Health Connect.

## Limits

- **An error in the calories burned passes straight through.** If your watch reads 300 kcal too high every
  day, the estimate is 300 kcal too high.
- **Hours the watch was not worn count as resting.** Aurboda's calculation fills minutes without a heart
  rate with the basal rate, so such a day has a total, but too low a one, and lowers the estimate. Only a
  day with no total at all is left out.
- **7,700 kcal per kg assumes a fat-like change.** Gaining or losing muscle or water holds far less
  energy per kilogram, so in the first weeks of a diet, or of creatine, the estimate overstates the change.
- **The interval covers noise only,** not a systematic error in the calories burned or in the 7,700.
- **The interval is optimistic.** It treats weigh-ins as independent, but water weight drifts over several
  days, so neighbouring weigh-ins err together and the real uncertainty is larger.
- It is an average over weeks and says nothing about a single day.

## Relation to Meals

[Meals](meals.md#multi-day-overview) compares calories eaten, from the food log, with calories burned. The estimated intake needs
no food log and is not mixed into the meal figures; meals you do log do not change it.

## Key files

| File                                                   | Purpose                                      |
| ------------------------------------------------------ | -------------------------------------------- |
| `apps/backend/src/services/implied-intake/estimate.ts` | The calculation, without database access     |
| `apps/backend/src/services/implied-intake/load.ts`     | The estimate of one window, for REST and MCP |
| `apps/backend/src/services/implied-intake/refresh.ts`  | Keeps the stored metric current              |
| `packages/api-spec/src/schemas/implied-intake.ts`      | Schemas, the 7,700 and the minimums          |
| `apps/web/src/pages/MetricMeta/ImpliedIntake.tsx`      | The section on the metric page               |
