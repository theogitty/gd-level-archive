# GD Level Archive

Migration workspace for the existing Cloudflare-hosted GD Level Archive.

## Current migration state

- [x] Saved exact snapshot of deployed Cloudflare Worker: `migration/reference-worker.js`.
- [x] Exported 561 D1 rows: `migration/d1-export.json` and CSV: `migration/d1-export.csv`.
- [x] Applied PostgreSQL schema in Supabase.
- [x] Imported and verified all 561 rows in Supabase.
- [x] Added a static GitHub Pages intake page (`index.html`).
- [x] Added public Supabase Edge Function intake API (`supabase/functions/archive-api/index.ts`).
- [x] Added 15-minute GitHub Actions level uploader (`scripts/hourly-uploader.mjs`) with three concurrent per-level workers.
- [x] Apply `supabase/rate-limit.sql` in the Supabase SQL Editor.
- [x] Add GitHub secret `SUPABASE_ACCESS_TOKEN` to allow automated Edge Function deployment.
- [x] Enable GitHub Pages using **Settings → Pages → Source: GitHub Actions**.
- [x] Add Actions secrets `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `IA_S3_ACCESS_KEY`, and `IA_S3_SECRET_KEY`.
- [x] Deploy the Edge Function and frontend (initial deployment).
- [x] Confirm real `.gdlvl` items on Internet Archive (Seven Seas and six further items); continue checking the revised uploader's end-to-end byte-verification path.
- [x] Add a read-only API/database health endpoint and scheduled health workflow.
- [x] Make uploader queue selection page through the full 10,000-row queue and retry oldest-checked entries first.
- [x] Add a read-only scheduled audit of Supabase REST access and pending queue contents.
- [x] Add a browser-side importer for public GDHistory `.gdlvl` downloads.
- [x] Correct imported `.gdlvl` metadata mapping for level length, downloads, game version, and version number.
- [x] Historical 2026-12-11 migration audit: 561 pending rows, 0 imported full level strings, 0 confirmed archived at that point. This is superseded by the later live queue snapshot documented in GETTING-STARTED.md.
- [ ] Re-export/reconcile D1 changes immediately before cutover.

## Replacement layout

- GitHub Pages serves the static frontend.
- Supabase PostgreSQL stores levels, hourly run locks, and rate-limit counters.
- Supabase Edge Function `archive-api` provides health, intake, acquisition, Archive search, public-comment lookup, and duplicate-check routes. The health route reports pending/uploaded counts without exposing level data.
- GitHub Actions runs the level uploader every 15 minutes; each run can process up to three independent levels concurrently, pages through up to 10,000 pending rows, and processes only rows containing full imported level data. It orders retries by oldest check time and preserves per-item duplicate detection and exact-byte verification. Profile and Newgrounds song uploaders keep their separate schedules. Boomlings fetches are paused while the upstream API returns HTTP 403, so rows without imported level data are left pending without repeated requests. A separate scheduled health workflow checks the public API and database every six hours.
- Internet Archive remains the archive destination.

The intake page supports numeric level IDs, GDBrowser level links, GDBrowser creator profiles (`/u/`, `/user/`, and `/profile/` links), full GDEX `.gmd` imports, GDShare `.gmd` imports, public GDHistory `.gdlvl` imports, and GDColon local created-level JSON imports. The frontend includes **View last server process**, which retrieves the latest job for the current network and displays its status, progress, warnings, completion counts, and recorded errors. ID and profile submissions and Branch scans are durable server-side jobs: after the page receives a saved-job confirmation and job ID, the browser can be closed. Separate GitHub-hosted workers check their queues every five minutes, resolve public users and creator levels through the official Geometry Dash server API first, use GDBrowser only as a fallback, check Supabase and Internet Archive duplicates, checkpoint progress, and resume after runner time limits. Manual runs can start up to 10 parallel workers per queue (20 total), with atomic database claims preventing two workers from taking the same job. The durable job queue accepts up to 100 active/waiting jobs globally and up to 25 jobs per network in a rolling ten-minute window. Creator-profile submissions retrieve metadata only, not playable level strings. Closing the page does not cancel the job. It follows public commenters to their uploaded levels and continues for up to three hops, with limits of 20 creator profiles, 20 levels per profile, and five pages of 20 comments per level. It inspects comments even on levels already present in the archive. Newly discovered levels are checked against Supabase and the Internet Archive and inserted in batches while the comment crawl is still running, so results begin appearing before the full scan completes. It does not enumerate friends: Geometry Dash's friends-list endpoint requires the target account's own authenticated account credentials. The GitHub Pages search queries items in the `gd_level_archive_` Internet Archive uploader collection by username/creator text, title, or level ID.

## Geode background acquisition mod

An opt-in Windows Geode mod project is available in [geode-quiet-sync](geode-quiet-sync/). It only runs while the main menu is open, claims one pending level that has no playable data, and submits official Boomlings downloads through short-lived single-use API claims. The feature is disabled by default. See [the mod documentation](geode-quiet-sync/about.md) for its compatibility and deployment requirements.

## Manual server worker runs

The intake page has a **Run server now** button beside **View last server process**. It asks the Supabase API to dispatch the GitHub Actions worker(s) that have queued or expired jobs, so you do not have to wait for the next five-minute schedule. It does not run processing in the browser.

To enable this optional button, create a fine-grained GitHub personal access token scoped to this repository with **Actions: Read and write** permission, then save it in the Supabase project under **Edge Functions → Secrets** as `GITHUB_ACTIONS_TOKEN`. The token stays on the server and is never sent to the website. Normal scheduled processing continues to work without this secret. Manual dispatch requests are rate-limited.

## Server worker capacity

The **Run server now** button checks both durable queues and can launch up to 10 ID/profile workers and 10 branch-scan workers concurrently (20 total). Each worker atomically claims one job so parallel runners do not process the same job. If all runner slots are occupied, the API reports active workers and waiting jobs instead of saying the queue is empty. GitHub-hosted runner availability and the account's concurrency allowance still apply.

The shared durable queue is capped at 100 queued/running jobs. A single network can submit up to 25 server jobs per ten-minute window. A job can contain up to 100 level/profile inputs for ID/profile submissions, or up to three creator profiles for a branch scan. Jobs are checkpointed and resumed by later worker chunks when an individual job takes longer than one runner chunk.

## GDColon local save import

The frontend can import a **Created Levels → Fancy Data (.json)** export from [GDColon Save Explorer](https://gdcolon.com/gdsave/), with **Include full level data** enabled. To generate it, the user selects their own `CCLocalLevels.dat` file in GDColon Save Explorer, opens its Created Levels section, and exports the JSON with full data. The site states that the save is parsed locally and is not uploaded to its servers.

The archive frontend:
- Accepts the resulting `*_levels.json` file and decompresses each saved level string in the browser.
- Only submits numeric level IDs that already exist as **pending** records in the archive queue.
- Requires the save entry to be marked uploaded, not unlisted, and not flagged as modified outside Geometry Dash.
- Prompts before import and sends only the selected level's string and relevant metadata; it does not send account passwords or unrelated save data.
- Marks the source as `GDColon CCLocalLevels JSON` in the archive metadata.

**Important:** this is a copy from the local save, not a fresh download of the live server version. A level may have changed locally after it was uploaded. Check the version warning before approving an import. The `k47` save flag means “modified outside the Geometry Dash editor”; it does not prove that a level has or has not changed since its last online upload.

## Mobile export options

The export method depends on the Geometry Dash version and phone operating system.

**Geometry Dash 2.2081 — Android and iOS:** [GDShare](https://github.com/HJfod/GDShare) v1.6.0 lists Android and iOS support for 2.2081. Install it through Geode's in-game Downloads page, open **My Levels**, select the levels, and use the export button to save individual `.gmd` files to a folder. Select those files together in the archive's GMD importer. The archive now parses both GDShare's native plist GMD and GDEX's LLM_01 GMD format. The mod also lists Windows and macOS support. Its compatibility declaration is specifically 2.2081; do not assume it works on 2.2091.

**Geometry Dash 2.2091 — Android only:** [Export Save Data](https://github.com/M336G/ExportSaveData) v1.2.1-beta.1 declares Android and Windows support for 2.2091, and its November 2026 build produced Android 32-bit and 64-bit binaries. On the Account page, its export button offers **Account**, **Levels**, or **Both**. Choose **Levels only** to export `CCLocalLevels.dat` without exporting the separate account save. Then use [GDColon Save Explorer](https://gdcolon.com/gdsave/) to export **Created Levels → Fancy Data (.json)** with **Include full level data** enabled, and upload that JSON in the local-save importer above. This exporter is beta software; back up your save before installing or changing Geode.

**Geometry Dash 2.2091 — iOS:** I have not verified a working mobile save-export method. Export Save Data's current compatibility declaration does not include iOS, and GDShare's published manifest is still for 2.2081. Do not use Android instructions on iOS or attempt to bypass the iOS app sandbox.

For Android's ordinary, non-Geode install, `CCLocalLevels.dat` is in the app's private storage and normally is not accessible without root. Do not root a phone just for this archive. The Geode exporter is a separate route; it is not a reason to replace a working game installation unless its version/platform compatibility matches.

## GDEX compatibility

The frontend accepts full `.gmd` exports produced by [GDEX](https://github.com/xtekuroha/GDEX) and [GDShare](https://github.com/HJfod/GDShare). GDEX files contain an `LLM_01` plist dictionary; GDShare files contain a standard Geometry Dash plist with the level dictionary under `root`. The importer extracts the level ID, name, and full `k4` level string from either format and stores it in `levels.level_data`; the level uploader recompresses that data into the archive `.gdlvl` format. GDEX metadata-only JSON exports do not contain the full level string and cannot be imported. Each `.gmd` file contains one level; the frontend accepts multiple files in one selection.

GDEX documents two level-data routes: Boomlings and `gdproxy.net`. The latter is a third-party relay to the same Geometry Dash service, not an independent level cache. This migration does **not** call that relay automatically: its operator's terms and permission for unattended bulk archival have not been verified. Instead, the archive accepts a GDEX `.gmd` supplied by the user. This provides a manual, per-level handoff but does not automatically solve the Boomlings HTTP 403 issue.

## GDHistory search-index audit (2026-12-12)

A search-only audit compared the 561 IDs in the 2026-12-11 D1 export with GDHistory's public advanced-search index. Results are saved in the GitHub Actions artifact for [run 48961492809](https://github.com/theogitty/gd-level-archive/actions/runs/48961492809).

- 510 IDs were present in the search index; all 510 records returned `is_public = true`.
- 502 of those reported `cache_level_string_available = true`.
- 8 public indexed records reported no cached level string. All 8 reported zero available versions and needed updating.
- 51 IDs were not present in the search index. This is not proof that GDHistory lacks them: its search page reported that an index update was in progress.
- Of the 502 cached-string candidates, 85 reported more than one available version.

This was a read-only search-index audit. It did not download level files, call the per-level detail/record endpoints, write to Supabase, or upload anything to Internet Archive.

**Why the 502 candidates have not been imported:** the search index returns visibility and cache-availability fields, but not the GDHistory record ID required by its `.gdlvl` download route. The alternative per-level record methods can save a missing best-record pointer, and record serialization calls `upgrade_data()`, which may update GDHistory's own cache. Those endpoints were deliberately not used in bulk. Therefore, the 502 are promising candidates, not verified or imported files.

The read-only audit implementation is `scripts/gdhistory-index-audit.mjs`, with workflow `.github/workflows/gdhistory-index-audit.yml`. It can be manually re-run from GitHub Actions.

## GDHistory public download probe (2026-12-12)

A rate-limited probe checked the 85 queue IDs whose GDHistory search-index entries were public, reported cached level data, and had multiple versions. It used the public `/api/v1/level/{id}/record/` route at no more than one request per second, then attempted the documented public `.gdlvl` download route only when the returned record was public and contained level data.

- 85 candidate records checked.
- 16 best records reported public and had a level string.
- All 16 automated file downloads returned HTTP 403 with an HTML response from the automated environment.
- No GDHistory level data was imported into Supabase, and no Internet Archive upload was attempted.

A browser-download candidate list is saved in [migration/gdhistory-browser-downloads.md](migration/gdhistory-browser-downloads.md). The archive frontend now accepts these `.gdlvl` files if a normal browser can download them. Browser access has not been verified; do not bypass any 403 response.

## Additional public dataset metadata cross-check (2026-12-12)

A separate audit compared the same 561 IDs against two metadata-only subsets in the community dataset [yusp48/geometry-dash-levels](https://huggingface.co/datasets/yusp48/geometry-dash-levels):

| Metadata subset | Rows scanned | Queue IDs matched |
|---|---:|---:|
| `2024_300k_nodata` | 330,925 | 266 |
| `2026_50k_rated_nodata` | 53,183 | 250 |
| Unique IDs across both | — | **364** |

- 152 IDs appear in both datasets.
- 114 appear only in the 2024 subset.
- 98 appear only in the 2026 subset.
- 197 of the 561 queue IDs appear in neither metadata subset.
- The 364 matches comprise 301 Split72 levels, 48 RobsVault levels, 10 Michigun levels, and 5 ALDTne levels. No levels attributed to `theoisaninja456` matched these two dumps.

**This is metadata coverage only, not a level-string retrieval.** Both scanned files omit `level_string`. Their companion full-data subsets are approximately 43 GB (2024) and 19.1 GB (2026). The repository did not provide a clearly declared redistribution license in its dataset metadata or file listing, so this migration does not download those raw strings or upload them to Internet Archive. The audit outputs are available in the artifact for [workflow run 48962406645](https://github.com/theogitty/gd-level-archive/actions/runs/48962406645).

The audit implementation is `scripts/hf-dataset-audit.mjs`, with workflow `.github/workflows/hf-dataset-audit.yml`. It scans metadata-only files, records queue-ID matches, and makes no writes to Supabase or Internet Archive.

### Full-data dataset import safeguards

The public metadata snapshots are used for read-only coverage analysis. The associated full-data datasets do not declare a clear redistribution licence in their Hugging Face metadata. The bulk full-data import workflows therefore have no automatic schedule or push trigger and require an explicit `confirm_source_license=true` manual dispatch input. Do not confirm that input unless the applicable dataset terms and rights to archive its level strings have been reviewed. The small `moferryt/gd_prompt_to_level` dataset currently declares MIT, but that label alone is not assumed to license underlying Geometry Dash content from other rights holders.

## Important operational constraints

- Keep the existing Cloudflare Worker and D1 unchanged until the replacement is verified and reconciled.
- The 561-row export is a point-in-time snapshot.
- Never commit credentials. GitHub Actions secrets are used for server-side uploader credentials. Supabase supplies its secret API key to Edge Functions as a built-in secret.
- GitHub-hosted runners currently receive HTTP 403 / Cloudflare error 1005 from the official Boomlings user endpoint, as well as from GDBrowser. The submission workers now prefer the official public Geometry Dash API and preserve inputs for retry, but hosted requests cannot complete while that runner network is blocked. The Windows home worker can optionally run saved ID/profile and branch-scan jobs locally when `GDLA_HOME_WORKER_DISCOVERY_ENABLED=true`; run `node scripts/gdbrowser-smoke-test.mjs` on that PC first. The test checks both Boomlings and GDBrowser; either source being reachable is enough for the worker's primary-plus-fallback strategy. If both local tests are blocked, profile discovery remains pending until Geometry Dash permits access from that network. Playable-level downloads are a separate operation and remain paused when Boomlings returns HTTP 403.
- The uploader preserves the existing `.gdlvl` plist field layout and Archive metadata convention: item title is only the level name; description is creator, level ID, difficulty, and source date separated by ` - `. If no date is available, it uses `Unknown date`; it does not invent a date.
- A verified Internet Archive item is treated as the duplicate source of truth. Existing pending rows discovered to have a matching archived `.gdlvl` are reconciled as uploaded. A scheduled hourly cleanup deletes uploaded Supabase rows six hours after `archived_at`; it never deletes the Internet Archive item or pending/failed rows. The intake duplicate check queries the deterministic `gd-level-archive-{id}` item after the database row has been purged.
- A small Internet Archive S3 text-object test succeeded earlier, but a production `.gdlvl` upload and metadata verification remain untested.
- GitHub Actions scheduled runs can be delayed; free-tier services have usage limits and are not an unconditional uptime guarantee.

## Setup notes

1. Run `supabase/schema.sql` in Supabase SQL Editor (already completed).
2. Run `supabase/rate-limit.sql` in Supabase SQL Editor.
3. Create GitHub repository secrets:
   - `SUPABASE_ACCESS_TOKEN`: Supabase personal access token, used only to deploy the Edge Function.
   - `SUPABASE_URL`: `https://ripiqfcdurmdwgawgbva.supabase.co`.
   - `SUPABASE_SECRET_KEY`: Supabase secret API key (`sb_secret_...`); never expose it in frontend code.
   - `IA_S3_ACCESS_KEY` and `IA_S3_SECRET_KEY`: Internet Archive S3 credentials.
4. In GitHub repository Settings → Pages, select GitHub Actions as the source.
5. The deployment workflows run on matching pushes or can be started manually from the Actions tab.

This repository is not yet a production cutover. Do not disable Cloudflare until all deployment and end-to-end checks pass.

## Newgrounds song archiving

The catalogue worker distinguishes the official Geometry Dash song field from the Newgrounds custom-song field: server field `12` is the official song ID, while field `35` is the custom Newgrounds song ID. Newgrounds IDs are queued separately and linked to their Geometry Dash level IDs. The level uploader keeps the same `.gdlvl` flow; the song uploader writes a separate Internet Archive item named `gd-newgrounds-song-{id}`.

The Supabase deployment workflow applies `supabase/migrations/20261227000000_gdla_newgrounds_songs.sql` before deploying the updated archive API. It creates the song queue, level-to-song links, and the backfill function used to preserve custom-song IDs on already-pending levels. Confirm the **Deploy Supabase Edge Function** workflow finishes successfully after merging these changes.

The scheduled song worker reads the public Newgrounds audio page and follows only its visible official “Download this song” link. It mirrors audio only when the page presents a supported Creative Commons redistribution licence (CC0, CC BY, CC BY-SA or CC BY-ND) or when the song ID is explicitly present in the optional repository variable `NEWGROUNDS_REUPLOAD_ALLOWLIST`. Add IDs there only when you have obtained the rights-holder's permission to mirror them. A public download button alone is not treated as redistribution permission. Tracks without recorded permission still receive a searchable metadata-only Internet Archive item with a link to the original Newgrounds page; their audio bytes are not copied.

The website search has separate **Levels** and **Newgrounds songs** modes. Both modes query the same `@gd_level_archive_` Internet Archive uploader profile; selecting a type only filters the corresponding item identifiers. Song results link to the original Newgrounds page and the archive record. The scheduled song uploader reuses the existing Supabase and Internet Archive Actions secrets, and it shares an upload concurrency group with the level uploader to avoid competing archive uploads.

CI includes offline tests for Newgrounds page parsing, official download-link detection, redistribution permission checks, filename sanitization, and the corrected Geometry Dash song-field mapping. Automatic level acquisition still depends on the public Boomlings service; upstream HTTP 403 / Cloudflare responses cannot be fixed by retrying or bypassing access controls. Such failures remain recorded for later retry rather than being marked as successfully archived.


## Public Geometry Dash profile backups

The profile crawler advances through numeric player IDs in ascending order, starting at 1. Its next ID and cumulative counters are stored in the `profile_crawl_state` Supabase singleton. Each scheduled run queues up to three **new, validated public profiles**, scanning up to 150 player IDs to find them. A nonexistent ID or invalid profile response advances the cursor but does not consume the three-profile quota. An upstream error leaves the cursor on the same ID for the next run.

Each archived player has a stable Internet Archive item named `gd-profile-archive-<playerID>`. A snapshot contains a formatted `.txt`, a structured `.json`, and separate image files for every icon form returned by the public icon endpoint. The snapshot retains the public profile response, player/account IDs, description and statistics, public profile-wall comments, and the player's level-comment history when the profile's comment-history setting is `all`. Comment history marked friends-only or off is not requested. Private messages, private friend lists, credentials, and authenticated account data are not collected.

Profile files are versioned inside the same item. Identical JSON snapshots are verified and skipped; changed snapshots receive the next version. The crawler requires a matching numeric player ID and a real username. Before upload, the uploader validates the stored snapshot and fetches the public profile again. Confirmed missing/invalid profiles are marked `invalid`, never uploaded, and do not consume the per-run quota; temporary upstream errors remain retryable. The archive search UI has a Profiles filter and accepts usernames, player IDs, and account IDs.

Newgrounds song metadata is versioned in the song's existing item as well. Audio filenames retain their content hash, and existing same-named archive files are never overwritten with different bytes. A metadata-only change creates a new `song-metadata-vN.json` file.

Apply `supabase/migrations/20261228000000_gdla_profiles.sql` to the project's Supabase database before enabling the new scheduled workflows.


## Archive-wide upload statistics and manual runs

The public `/health` endpoint reports separate lifetime Internet Archive item counts and queue states for Geometry Dash levels, player profiles, and Newgrounds songs, plus a merged total. Profile crawl counters separately report valid profiles discovered, nonexistent IDs skipped, queued profiles, duplicates, invalid profiles, and restricted items.

The owner-only **Force upload check** dispatches all three upload workflows: the level uploader, profile uploader, and Newgrounds song uploader. These workflows share the `gdla-archive-uploaders` concurrency group so they do not upload to Internet Archive simultaneously. The scheduled workflows also run independently on their normal schedules.

Apply `supabase/migrations/20261228010000_gdla_profile_validation_and_stats.sql` after the initial profile-table migration to enable invalid/restricted profile states and the additional cumulative crawler counters.
