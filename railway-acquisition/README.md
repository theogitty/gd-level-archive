# GDLA Railway acquisition worker

This isolated, bounded Railway service reuses GDLA's official Boomlings catalogue parsing, playable-data decoding, hash1 validation, a six-hour retry cooldown, a public type-19 metadata lookup after download `-1`, and the archive-api import endpoints.

## Safety boundaries

- No acquisition starts automatically on container boot.
- A batch starts only after an authenticated POST to /run.
- One batch downloads at most 10 levels; normal scheduled batches use 5.
- Playable downloads are sequential and at least five seconds apart.
- Download requests include the verified Geometry Dash client fields `gameVersion=22`, `binaryVersion=51`, and `dvs=3` (Windows).
- A download endpoint `-1` triggers a second public type-19 level-ID lookup. Logs distinguish metadata found, no public metadata match, and a type-19 rejection; none is treated as proof of deletion.
- Cloudflare blocks and Boomlings rate-limit responses stop the affected operation. No proxies, IP rotation or network-restriction bypasses are used.
- Temporary Supabase/network errors receive bounded retries with backoff.
- Playable data is imported to the existing Supabase acquisition API. The existing hourly Internet Archive uploader remains responsible for IA uploads.
- No Geometry Dash player login credentials are used and the worker does not request inc=1.
- The service health endpoint exposes `boomlingsDownloadClientFieldsVersion: 1` so the live deployment check can verify this request format.
- Catalogue pagination and collection cursors are written to ./data/gdla-discovery-state.json. The Railway Volume at /app/data preserves progress across restarts/redeploys.
- Scheduled catalogue discovery is metadata-only and never downloads playable level data. The independent 15-minute playable-acquisition schedule continuously processes pending rows that already have metadata.
- Public requests are sequential: catalogue/list/pack requests are spaced at least three seconds apart; playable downloads are spaced at least five seconds apart.
- No Supabase migration or database schema change is required.

## Local checks

Requires Node.js 22 or newer.

    npm test
    npm start

HTTP endpoints:
- GET /health: public process/configuration health and capability versions (never returns secrets). The deployed Boomlings rejection diagnostic is reported as `boomlingsMinusOneDiagnosticsVersion: 1`.
- GET /status: latest job state; requires x-gdla-trigger-token.
- POST /run: starts one bounded batch; requires x-gdla-trigger-token.

Example POST bodies:
- Playable acquisition only: { "maxLevels": 5, "discover": false }
- Combined discovery plus acquisition: { "maxLevels": 5, "discover": true }
- Discovery only, without playable downloads: { "maxLevels": 1, "discover": true, "discoveryOnly": true }

maxLevels must be between 1 and 10. The self-stopping retry workflow sets `discover=false` so each cycle focuses on already queued records that need playable data. A separate `railway-catalogue-discovery.yml` workflow runs every two hours and invokes discovery-only mode. Manual triggers default to broad discovery.

## Railway setup

1. Create a separate Railway service from the railway-acquisition-worker GitHub branch.
2. Set Root Directory to /railway-acquisition.
3. Set the start command to npm start (normally detected automatically).
4. Attach one persistent Volume and set its mount path to /app/data. Keep the service at one replica; the worker's concurrency lock is process-local.
5. Add these private service variables:
   - GDLA_ADMIN_TOKEN: copy the existing Supabase Edge Function secret named MANUAL_UPLOAD_SECRET. Do not use the Supabase database/service-role key.
   - GDLA_TRIGGER_SECRET: a newly generated random secret (at least 32 random bytes).
   - MAX_LEVELS_PER_RUN: 5 (maximum allowed is 10).
   - CATALOG_PAGES_PER_SORT: 1 (allowed values are 1 or 2).

The worker automatically uses Railway's RAILWAY_VOLUME_MOUNT_PATH variable for its progress file, so you do not need to define GDLA_STATE_DIR.
6. Generate a Railway public domain. Railway injects PORT automatically.
7. Confirm GET /health reports adminTokenConfigured: true, triggerTokenConfigured: true and persistentVolumeAttached: true.

No work starts until the separate GitHub Actions trigger is configured and enabled.

## GitHub Actions trigger setup

After merging the accompanying workflow into main, add two repository Actions secrets:
- RAILWAY_WORKER_URL: the Railway service base URL, e.g. https://your-service.up.railway.app (no trailing slash and no /run suffix).
- RAILWAY_TRIGGER_SECRET: the exact same value as Railway's GDLA_TRIGGER_SECRET.

Then add this repository Actions variable:

- RAILWAY_ACQUISITION_ENABLED = true

This master switch enables the manual legacy trigger and the self-stopping retry workflow. The legacy `Trigger Railway GDLA acquisition` workflow is manual-only. Broad catalogue discovery is handled by its own two-hour schedule; the self-stopping workflow below is reserved for playable-data acquisition. Set `RAILWAY_ACQUISITION_ENABLED` to false (or remove it) to stop both workflows. A manual test uses `max_levels=1` and `discover=false`.


## Automatic public catalogue discovery

The independent **GDLA automatic public catalogue discovery** workflow runs every two hours (UTC minute 19). It shares the Railway worker's concurrency lock with the playable acquisition retry and manual trigger, so two requests cannot overlap. It remains enabled even after the self-stopping playable-data retry workflow disables itself following the first successful import.

Each discovery cycle performs metadata-only scans across:

- Featured Tab, recent uploads, most-liked, most-downloaded, trending, Magic, Awarded, Hall of Fame, GD World liked/featured and Hyped.
- Current and historical Daily, Weekly and Event challenge feeds, plus GD Lite weekly and bonus feeds.
- Public search filters for rated/unrated, normal difficulty, every demon difficulty, Auto, Tiny through XL, Platformer, two-player, verified coins, original levels, Epic, Legendary and Mythic.
- The Lists tab and rotating recent, most-downloaded, most-liked, trending and awarded List directories. It then opens each discovered public List and scans its member levels.
- Gauntlets and their member levels, refreshed when the server's Gauntlet version changes or at least once per day.
- Map Packs and their member levels, with a saved page cursor so the full pack directory is traversed over successive cycles.

Every source has an independent cursor in the persistent Railway Volume. Recent and current challenge surfaces are refreshed while older pages advance. New IDs are submitted to Supabase as metadata-only pending entries. Existing database IDs are skipped; the normal hourly uploader still needs a verified playable level string before it can create an Internet Archive file.

The official public catalogue exposes a **most-downloaded** ranking, not a separate public views sort. GDLA uses downloads as the available engagement signal, alongside likes, trending, recency/age, featured/challenge status and collection membership; it does not invent a views metric. User-specific lists, followed/friend-only feeds, unlisted/private levels and restricted moderator queues are not crawled because they require account access or are not publicly enumerable.

The discovery job does not fetch playable level data. It cannot mark a level archived or upload a file. The separate self-stopping playable retry continues to run against metadata already in the queue, and the Internet Archive uploader remains a separate step. If Boomlings returns HTTP 403, Cloudflare 1005, a rate limit or an unrecognizable response, discovery stops without proxying, changing networks or attempting a bypass. Its next scheduled cycle can try again after the upstream restriction has cleared.

To run it manually, open **Actions → GDLA automatic public catalogue discovery → Run workflow**. The workflow reuses `RAILWAY_ACQUISITION_ENABLED`, `RAILWAY_WORKER_URL` and `RAILWAY_TRIGGER_SECRET`; it requires no new secret or variable.

## Continuous server-side playable acquisition and manual targeted retries

The **GDLA server-side playable acquisition** workflow runs every 15 minutes at UTC minutes 7, 22, 37, and 52. It does not disable itself after the first successful import. Each scheduled cycle starts a bounded batch of up to five eligible levels, waits for Railway to finish, and leaves the schedule enabled for future pending work.

The workflow shares the Railway concurrency group with catalogue discovery and the legacy manual trigger, so scheduled and manual jobs do not intentionally overlap. It reuses the existing `RAILWAY_ACQUISITION_ENABLED` and `RAILWAY_ACQUISITION_UNTIL_SUCCESS_ENABLED` repository Actions variables as explicit opt-in switches. The second variable retains its historical name; it now gates the continuous schedule and manual retry control.

Normal scheduled batches:
- Read only pending rows with missing playable data.
- Respect the existing six-hour retry cooldown after ambiguous/unavailable downloads.
- Download sequentially with at least five seconds between playable requests.
- Stop on rate limits, Cloudflare blocks, invalid responses, or permanent import failures.
- Import verified playable data into Supabase; the existing hourly Internet Archive uploader remains responsible for verification and archival.

### Manually retry specific IDs

Open **Actions → GDLA server-side playable acquisition → Run workflow** and enter:
- `max_levels`: the number of targeted IDs to process, from 1 to 50.
- `retry_ids`: comma-separated numeric level IDs (maximum 50).

For example, set `max_levels=3` and enter `153529137,153578988,153582693` in `retry_ids` to target only those IDs. The server passes this allow-list to the Supabase acquisition-queue endpoint. The six-hour cooldown is bypassed only for those explicitly supplied IDs. If an ID has no archive row, the API creates a minimal pending placeholder (subject to the pending-queue capacity) so the worker can attempt the official playable download. Existing rows are never overwritten: archived IDs are reported as already archived, and pending rows that already contain playable data are left for the hourly uploader. Other non-pending states and queue-capacity failures are reported per ID. The targeted mode never falls back to the general queue.

When `retry_ids` is blank, the run uses the ordinary queue and `max_levels` must be between 1 and 10. A targeted run accepts up to 50 IDs and downloads at most the selected `max_levels`. Requests remain sequential and separated by at least five seconds. No new Railway variables, GitHub secrets, database migration, or Supabase schema change is required.

The new workflow uses `scripts/railway-acquisition-run.mjs`, which polls the authenticated Railway `/status` endpoint and reports the import result. It does not require the workflow-write permission previously used by the self-disabling retry job.

## Recommended first live test

1. Deploy the branch and attach the volume.
2. Add the Railway variables privately and generate the domain.
3. Add the two GitHub Actions secrets.
4. Merge the review pull request into main.
5. Add the repository Actions variable RAILWAY_ACQUISITION_ENABLED=true only when ready.
6. In GitHub Actions, run Trigger Railway GDLA acquisition manually with max_levels=1 and discover=false.
7. Inspect Railway logs for GDLA_ACQUISITION_RESULT and check Supabase/GDLA queue state.
8. Once the one-level test behaves correctly, set `RAILWAY_ACQUISITION_UNTIL_SUCCESS_ENABLED=true` to activate the automatic retry loop. It runs every 15 minutes using offset UTC minute marks. Normal batches use five downloads; increase to ten only after checking resource usage.

## Free-plan notes

Railway Free currently includes one 0.5 GB volume and $5/month of resource usage, with no credit card required. The service is event-triggered and should become idle after each bounded batch, allowing it to sleep. CPU, memory, egress and volume storage all count toward the monthly usage allowance. When the allowance runs out, services stop rather than requiring an automatic paid upgrade. Check Railway's current plan/usage page before switching from Trial to Free.

The volume stores only compact catalogue cursor JSON, not downloaded level data. Supabase remains the durable store for all queue rows and playable data. Railway currently documents that volumes created on Trial accounts can be deleted 30 days after the Trial expires; if that happens, create a new Free-plan volume at the same mount path. Some catalogue pages may be rescanned, but existing queue rows and imported playable data remain in Supabase.