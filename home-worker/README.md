# GDLA Home Worker (Windows)

The home worker is a small Node.js 22 process for a permanently powered-on Windows laptop.

It has three independent capabilities:

- **Local metadata discovery (opt-in):** claims saved ID/profile submissions and branch scans from Supabase, then runs the same repository worker scripts locally. This is useful when GitHub-hosted runners cannot reach Geometry Dash's public endpoints. It adds metadata only; it does not download playable level strings.
- **Archive diagnostics:** reads pending Supabase rows that already contain playable data, applies the uploader's six-hour retry cooldown/order, records the selected level IDs locally, and checks the Internet Archive S3 upload-limit response. It does not write to Supabase or upload files.
- **Optional guarded uploader:** when GDLA_HOME_WORKER_UPLOAD_ENABLED=true, and only after the Archive.org limit check says uploads are accepted, it starts the repository's existing scripts/hourly-uploader.mjs. It does not implement a second uploader.

Local metadata discovery uses the same atomic `gdla_claim_archive_job` Supabase RPC as GitHub Actions. A local worker and a hosted worker therefore cannot claim the same active job. The home worker runs the ID/profile and branch-scan scripts sequentially so their process-local Geometry Dash request pacers do not overlap.

**GitHub-hosted runners currently receive HTTP 403 / Cloudflare error 1005 from Boomlings and GDBrowser.** Run the metadata-source smoke test on this PC before enabling local discovery. It tests both real sources used by the workers: official Boomlings first and GDBrowser as a fallback. Either source being reachable is enough for local discovery to make progress. If both are blocked locally, the worker will preserve jobs for retry but cannot resolve profiles until Geometry Dash permits requests from that network.

The existing uploader has a shared hourly_runs.hour_slot lock in Supabase. GitHub Actions and the laptop therefore cannot both process the same UTC hour slot. Whichever process claims the slot first wins; the other exits without duplicating that hour's batch.

**This laptop does not bypass an Archive.org rationing restriction.** The worker waits rather than bypassing that check.

## Requirements

- Windows 10/11.
- Node.js 22 LTS or newer.
- The repository checked out locally.
- A stable Internet connection.
- A Supabase secret API key for local metadata discovery.
- Internet Archive S3 credentials only when Archive diagnostics or the optional uploader are enabled.

No npm packages or global dependencies are needed.

## 1. Update the repository

From the repository folder, pull the branch containing this worker after it has been merged to main.

## 2. Create the local environment file

In PowerShell, from the repository root:

~~~powershell
Copy-Item .\home-worker\.env.example .\home-worker\.env
notepad .\home-worker\.env
~~~

Fill these values locally:

- SUPABASE_URL: the project's Supabase URL.
- SUPABASE_SECRET_KEY: the Supabase secret API key. If the project still uses the legacy service-role JWT, put it in SUPABASE_SERVICE_ROLE_KEY instead.
- IA_S3_ACCESS_KEY and IA_S3_SECRET_KEY: optional; only needed for Archive diagnostics and the guarded uploader. They are not needed for metadata-only discovery.

Do not paste any of these values into chat, commit .env, or share it. The nested .gitignore excludes .env, logs and state files.

Leave both feature flags disabled for the first test:

~~~text
GDLA_HOME_WORKER_DISCOVERY_ENABLED=false
GDLA_HOME_WORKER_UPLOAD_ENABLED=false
~~~

## 3. Enable local metadata discovery (recommended for the current upstream block)

First check whether this PC can reach the official public Geometry Dash API:

~~~powershell
node .\scripts\gdbrowser-smoke-test.mjs
~~~

A successful check prints `GDLA_METADATA_SOURCE_SMOKE_PASSED` and reports each source separately. It checks user lookup, creator-level search, and a level lookup through both Boomlings and GDBrowser. Either source being reachable is sufficient because the worker tries Boomlings first and falls back to GDBrowser. The GitHub-hosted runner currently receives HTTP 403 / Cloudflare error 1005. If both sources are blocked from this PC too, leave discovery disabled until one is accessible; do not configure proxies or attempt to bypass Cloudflare challenges.

For metadata-only discovery, fill in only `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (or `SUPABASE_SERVICE_ROLE_KEY`) in `home-worker/.env`. Then set:

~~~text
GDLA_HOME_WORKER_DISCOVERY_ENABLED=true
GDLA_HOME_WORKER_UPLOAD_ENABLED=false
GDLA_HOME_WORKER_POLL_SECONDS=60
~~~

No Internet Archive keys are required in this mode. This does not upload anything and does not fetch playable level strings. Each cycle runs one ID/profile submission worker and one branch-scan worker sequentially. Both claim jobs through Supabase's atomic claim function, so hosted and local workers cannot own the same active job at the same time.

Run one cycle first:

~~~powershell
node .\home-worker\gdla-home-worker.mjs --once
~~~

Look for `LOCAL_DISCOVERY_WORKER_FINISHED` records in the console and in `home-worker\logs\`. The two worker results should report `completed`; a worker can also report that no job was waiting. The heartbeat is saved in `home-worker\data\heartbeat.json`.

Once the one-shot run is healthy, start continuous processing:

~~~powershell
node .\home-worker\gdla-home-worker.mjs
~~~

Leave this process running while you submit or retry the creator profile from the website. Use the site to submit `https://gdbrowser.com/u/matty2003` again; the old failed job is terminal and will not automatically restart itself. The new job will be picked up by whichever worker next obtains the Supabase claim.

## 4. Run Archive diagnostics (optional)

Archive diagnostics require `IA_S3_ACCESS_KEY`. To allow the existing optional uploader, also configure `IA_S3_SECRET_KEY`. Keep `GDLA_HOME_WORKER_UPLOAD_ENABLED=false` unless you deliberately want to run the existing guarded uploader. It still checks Archive.org's limit and the shared hourly slot lock before doing any upload.

For the read-only diagnostics, set the IA access key and leave upload mode disabled, then run:

~~~powershell
node .\home-worker\gdla-home-worker.mjs --once
~~~

The logs record the selected level IDs, Archive.org's limit status, and whether uploads remain disabled.

## 5. Enable unattended Archive uploading

Only after the one-shot test looks correct, decide whether to let the laptop attempt uploads automatically.

To enable the existing guarded uploader, edit home-worker\.env and change:

~~~text
GDLA_HOME_WORKER_UPLOAD_ENABLED=true
~~~

The worker will still refuse to start the uploader unless the current Archive.org limit check is verified and not rationing. The existing uploader performs its own limit check again and retains its integrity checks, duplicate/version checks, verification and Supabase lock.

Start it in the foreground once to confirm it stays healthy:

~~~powershell
node .\home-worker\gdla-home-worker.mjs
~~~

Stop the foreground worker with Ctrl+C.

## 6. Install it to start at Windows sign-in

Open PowerShell as the same Windows user that will keep the laptop running. From the repository root:

~~~powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\home-worker\Install-Home-Worker-Task.ps1
~~~

This creates the scheduled task **GDLA Home Worker**, configured to:

- Start when this Windows user signs in.
- Restart after a process failure.
- Avoid starting a second instance when one is already running.
- Run without administrator privileges.
- Keep running on battery, if applicable.

The task uses the current user's interactive session. After a Windows reboot, sign in to Windows; the worker will start automatically. Locking the screen is fine. Windows sleep/hibernate must be disabled while the laptop is intended to work.

To remove the scheduled task later:

~~~powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\home-worker\Remove-Home-Worker-Task.ps1
~~~

Removing the task does not delete your local .env, logs or worker data.

## Monitoring

- Logs: home-worker\logs\
- Latest heartbeat: home-worker\data\heartbeat.json
- Local metadata work: search the logs for LOCAL_DISCOVERY_WORKER_FINISHED and DISCOVERY_* output records.
- Playable-data queue details: search the logs for QUEUE_SNAPSHOT.
- Archive.org status: search for INTERNET_ARCHIVE_LIMIT_CHECK.
- Actual upload outcome: look for VERSION_UPLOADED, NO_CHANGES, or UPLOADER_BATCH_PAUSED in the local log records.

The log file rotates daily and older logs are removed after the configured retention period.

## Important operational notes

- The home worker does not need inbound firewall ports, remote desktop exposure, or a public IP.
- Use the existing GitHub secrets as the source for the local values, but copy them directly from your password manager or provider dashboard. Never reveal them in terminal screenshots or support messages.
- The laptop must stay awake and connected. If Wi-Fi drops, the next cycle retries after connectivity returns.
- GitHub Actions remains enabled. The Supabase hourly slot lock prevents duplicate hourly processing, but only one of GitHub or the laptop will own a given UTC hour.
- Local metadata discovery updates durable job progress and can add level metadata rows to Supabase; it does not download playable level strings or upload to Internet Archive. Playable-data acquisition and Archive uploads remain separate, controlled workflows.
