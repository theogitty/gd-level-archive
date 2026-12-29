# GDLA Quiet Sync

GDLA Quiet Sync is an opt-in Geode mod for the GD Level Archive project.

When **Enable GDLA background sync** is enabled, it checks the archive for one pending row with no playable level data, while the Geometry Dash main menu is open. It fetches that one level from the official Geometry Dash download endpoint, then submits the response to the archive's server-side validation route. The existing hourly uploader remains responsible for creating the Internet Archive item.

## Privacy and operation

- The feature is **off by default** and must be enabled in Geode settings.
- It only schedules work while the main menu is active. Leaving the menu cancels the active client request and releases an unused claim where possible.
- It does not collect account credentials, save files, friend lists, gameplay data, or level editor contents.
- The archive receives the claimed level ID and the downloaded playable level string when a contribution is made.
- The mod contains no archive owner passphrase, Supabase service-role key, GitHub token, or other project secret. Claims use random, five-minute, single-use tokens.
- Requests are sequential and spaced at least five seconds apart. A Boomlings 403 or 429 stops the current menu session. The mod does not rotate networks, use proxies, or bypass access restrictions.
- A -1 download response is followed by the public type-19 lookup. It is recorded as temporarily unavailable, not as proof that the level was deleted.

## Current compatibility

The supported target is **Windows / Geometry Dash 2.2091**, built against Geode SDK **6.2.0**. The official Boomlings endpoint documentation lists `gameVersion=22` and `binaryVersion=51` for 2.209/2.2091; `dvs=3` identifies Windows. The mod sends those values for its download request and remains Windows-only. Other platforms must not be added until their request parameters and Geode builds have been verified. See the [download endpoint parameters](https://boomlings.dev/endpoints/levels/downloadGJLevel22) and [server changelog](https://boomlings.dev/changelog).

## Build

Install the Geode SDK and CLI for Windows, set GEODE_SDK to the SDK directory, then run `geode build` from this folder.

The repository workflow geode-quiet-sync-build.yml also builds the Windows target.

## Server prerequisites

After this change is merged to main, the repository's Deploy Supabase Edge Function workflow applies the new migration and deploys archive-api using the existing SUPABASE_ACCESS_TOKEN GitHub Actions secret. Confirm that workflow succeeds before enabling the mod.

Then build and install the mod.

The Edge Function continues using the existing server-side Supabase secret. No new client-side API key or owner passphrase is needed.


## Import status dashboard

The mod's **Import Status** button in Geode settings opens the public dashboard:

https://theogitty.github.io/gd-level-archive/mod-status.html

The dashboard counts unique levels whose playable data was successfully imported through GDLA Quiet Sync. It also shows the most recently imported level ID and the server-recorded import time. These records are stored separately from the work queue, so the count and latest-import timestamp remain available after the normal archive uploader removes completed queue rows.
