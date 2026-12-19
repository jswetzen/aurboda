# Wahoo

Aurboda can connect to your Wahoo account and import every workout recorded with a Wahoo device or app
(ELEMNT bike computers, the Wahoo app, KICKR sessions). Each workout's FIT file goes through the
[activity files import](./data-import.md#activity-files), exactly as if you had chosen it on the Import page.

Aurboda asks Wahoo for your profile and your workouts and nothing else. For a route that needs no Wahoo app
on the server, the Wahoo app can also save rides to a [Dropbox](./dropbox.md) folder.

## What is synced

| Wahoo data           | Stored as                                                                     | Notes                                                                        |
| -------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| A workout's FIT file | An activity with its time series, locations and GPS track (`source: aurboda`) | As in [activity files → What is imported](./data-import.md#what-is-imported) |

- A workout Wahoo has no file for (yet) is tried again on every sync for three days, since Wahoo may still be
  processing the ride.
- A workout whose file fails to download or import is tried again, up to three times in all.
- A file already imported, through Wahoo, Dropbox or by hand, is recognised by its content and not stored
  twice; so is a session Aurboda already has from another source, such as Strava or Garmin.
- Aurboda only reads. It never writes anything to your Wahoo account, and Wahoo routes, plans and power
  zones are not imported.

## Admin setup

The server needs a Wahoo API app. One app serves every user of the server.

1. Sign in at the [Wahoo developer portal](https://developers.wahooligan.com/) and create an application.
2. Give it the scopes `user_read`, `workouts_read` and `offline_data` (the last one lets Aurboda keep the
   connection without asking again every two hours).
3. Add the redirect URI `{API_BASE_URL}/auth/wahoocb`, for example
   `https://aurboda.example.com/api/auth/wahoocb`. The admin settings page shows the exact value.
4. Copy the **Client ID** and **Client secret** into **Admin settings → Wahoo API** (or
   `PATCH /api/admin/settings` with `wahoo_client_id` and `wahoo_client_secret`).

### Sandbox and production

Wahoo counts calls per app, shared by every user of the server. A new app starts in the sandbox, which allows
25 calls per 5 minutes, 100 per hour and 250 per day; an app Wahoo has approved for production allows 200,
1000 and 5000. Listing 30 workouts is one call and each workout's details are one more (the file download
itself is not counted), so in the sandbox a long history fills in over several syncs. Ask Wahoo for
production access when more than a handful of people use the server.

## User setup

1. Open **Data sources → Wahoo** and press **Connect Wahoo**. Wahoo asks you to allow access.
2. Press **Sync now**, or wait for the next background sync.

**Disconnect** revokes Aurboda's access at Wahoo, forgets the token and the sync state. Activities already
imported stay, and so does the record of which workouts were imported, so connecting again does not fetch
them again.

## How sync works

- **Polling.** The background scheduler syncs Wahoo like the other
  [pull-based sources](./data-sources.md#sync-behavior), at the `wahoo` key of `sync_intervals` (30 minutes by
  default). **Sync now** starts a pass straight away. Wahoo's webhooks are not used: they would need the
  server to be reachable from Wahoo.
- **Only what is new.** A pass lists your workouts newest first, 30 to a page, and stops at the first page
  whose workouts are all settled; the first pass lists the whole history. It then fetches each workout that
  needs work, oldest first, and imports its file. Each workout's outcome (`imported`, `no_file` or `failed`
  with its attempt count) is kept, so later passes skip it.
- **One import run per pass.** A pass that imports files opens one run of the activity files import, so each
  pass shows in the [import history](./data-import.md) with an outcome per file, under the path
  `wahoo/<workout id> <name>.fit`.
- **Rate limit.** Every Wahoo answer says how many calls are left. When two or fewer are left, or Wahoo
  answers 429, the pass stops, keeps what it settled, and stores Wahoo's reset time as the sync state's
  `retry_after`; no pass runs before it. A pass stopped while still listing settles nothing, so the next
  pass sees the older workouts too.
- **Tokens.** Wahoo allows ten live tokens per user and app, so Aurboda uses the stored access token until it
  expires and only then refreshes it, keeping the new refresh token Wahoo hands out each time.
- **Reset** (`DELETE /api/sync/wahoo/state`, MCP `reset_sync_state` with `provider: "wahoo"`) forgets the
  sync state, a rate-limit hold included. Which workouts were imported is kept.
- **A refused connection.** When Wahoo turns down the refresh token, for example after you removed Aurboda
  from your Wahoo account, the [`sync_auth_failed` alert](./data-sources.md#sync-alerts) is raised; connect
  again on the page. Wahoo never raises a quiet-source alert: rides are irregular.
- A manual activity files import and a Wahoo pass share the one open run of that source: starting one closes
  the other's open run, and the Wahoo pass then ends with an error and tries again next time.

### REST and MCP

| What        | REST                           | MCP                                         |
| ----------- | ------------------------------ | ------------------------------------------- |
| Sync now    | `POST /api/sync/wahoo`         | `sync_wahoo`                                |
| Sync status | `GET /api/sync/wahoo/status`   | `get_sync_status` with `provider: "wahoo"`  |
| Reset       | `DELETE /api/sync/wahoo/state` | `reset_sync_state` with `provider: "wahoo"` |

Connecting and disconnecting go through the browser (`/auth/wahoo/connect`, `/auth/wahoo/disconnect`).
