# GD Level Archive

Migration workspace for the existing Cloudflare-hosted GD Level Archive.

## Current migration state

- [x] Saved exact snapshot of deployed Cloudflare Worker: `migration/reference-worker.js`.
- [x] Exported 561 D1 rows: `migration/d1-export.json` and CSV: `migration/d1-export.csv`.
- [x] Applied PostgreSQL schema in Supabase.
- [x] Imported and verified all 561 rows in Supabase.
- [x] Added a static GitHub Pages intake page (`index.html`).
- [x] Added public Supabase Edge Function intake API (`supabase/functions/archive-api/index.ts`).
- [x] Added hourly GitHub Actions uploader (`scripts/hourly-uploader.mjs`).
- [x] Apply `supabase/rate-limit.sql` in the Supabase SQL Editor.
- [x] Add GitHub secret `SUPABASE_ACCESS_TOKEN` to allow automated Edge Function deployment.
- [x] Enable GitHub Pages using **Settings → Pages → Source: GitHub Actions**.
- [x] Add Actions secrets `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `IA_S3_ACCESS_KEY`, and `IA_S3_SECRET_KEY`.
- [x] Deploy the Edge Function and frontend (initial deployment).
- [ ] Verify a real `.gdlvl` upload and Internet Archive metadata.
- [ ] Re-export/reconcile D1 changes immediately before cutover.

## Replacement layout

- GitHub Pages serves the static frontend.
- Supabase PostgreSQL stores levels, hourly run locks, and rate-limit counters.
- Supabase Edge Function `archive-api` provides `POST /levels/check`, `POST /levels`, and `POST /levels/gdex-import`.
- GitHub Actions runs the uploader hourly; rows with an imported GDEX `.gmd` are prioritized ahead of rows requiring a live Boomlings download.
- Internet Archive remains the archive destination.

The intake page supports numeric level IDs, GDBrowser level links, and full GDEX `.gmd` file imports. Creator-profile and in-game list imports are not yet included.

## GDEX compatibility

The frontend accepts full `.gmd` exports produced by [GDEX](https://github.com/xtekuroha/GDEX). It extracts the complete level string from the GMD plist and stores it in `levels.level_data`; the hourly uploader recompresses that data into the archive `.gdlvl` format. GDEX metadata-only JSON exports do not contain the full level string and cannot be imported. The importer supports one level per `.gmd` file.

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

## Important operational constraints

- Keep the existing Cloudflare Worker and D1 unchanged until the replacement is verified and reconciled.
- The 561-row export is a point-in-time snapshot.
- Never commit credentials. GitHub Actions secrets are used for server-side uploader credentials. Supabase supplies its secret API key to Edge Functions as a built-in secret.
- The latest tested Boomlings requests returned HTTP 403. The uploader records the error and pauses the selected haul without marking levels archived. Hosting migration does not remove this upstream restriction.
- The uploader preserves the existing `.gdlvl` plist field layout and Archive metadata convention: item title is only the level name; description is creator, level ID, difficulty, and source date separated by ` - `. If no date is available, it uses `Unknown date`; it does not invent a date.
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
