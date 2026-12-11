# GD Level Archive

Migration target for the existing Cloudflare-hosted GD Level Archive.

## Migration status

- [x] Created the public GitHub repository.
- [x] Saved an exact snapshot of the deployed Worker source at `migration/reference-worker.js`.
- [x] Exported all 561 current D1 level rows to `migration/d1-export.json`.
- [x] Added a PostgreSQL schema draft at `supabase/schema.sql`.
- [ ] Create/configure the Supabase project and apply the schema.
- [ ] Import and reconcile all 561 exported rows in Supabase.
- [ ] Port the current website and submission API to a Node.js service.
- [ ] Port the hourly Internet Archive uploader to GitHub Actions.
- [ ] Verify archive metadata and a real `.gdlvl` upload.
- [ ] Test the replacement end-to-end before changing the public URL.

## Existing system snapshot

The current Worker has a single HTML frontend, two POST API routes
(`/api/levels/check` and `/api/levels`), a scheduled hourly uploader,
Geometry Dash/GDBrowser metadata lookup, GZIP + plist `.gdlvl` generation,
and Internet Archive S3 upload logic.

The D1 database contains 561 level rows, all with status `pending`. The export
preserves the level IDs, source URLs, likes, timestamps, metadata JSON, archive
state, errors, and optional level data. The PostgreSQL draft preserves the
same fields plus the hourly-run and rate-limit tables.

## Important operational constraints

- Keep the Cloudflare Worker and D1 database unchanged until the replacement
  is verified and the data has been reconciled.
- The D1 export is a migration snapshot, not a live sync. Re-export and
  reconcile changes immediately before cutover.
- Do not commit credentials. Configure Internet Archive credentials as
  GitHub Actions secrets and the Supabase server key as a server-side secret.
- The current Worker requests the official Geometry Dash download endpoint.
  Recent tests returned HTTP 403 from Boomlings on both level-download and
  public creator-info requests. Moving hosts does not guarantee this will work;
  preserve clear retry/error reporting and never invent level data.
- The current archive description date uses server field `28` or supplied
  metadata date fields. If no reliable date is available, it records
  `Unknown date`; do not fabricate a creation date.
- A small Internet Archive S3 text-object test succeeded, but a production
  `.gdlvl` upload and metadata verification still need a separate test.

## Intended free-tier layout

- GitHub Pages: static frontend.
- Supabase Free: PostgreSQL database and server API (subject to free-plan
  limits and inactivity policies).
- GitHub Actions: hourly scheduled uploader.
- Internet Archive: archive storage.

This repository is a migration workspace, not yet a live replacement.
