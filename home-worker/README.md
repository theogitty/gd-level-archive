# GDLA Home Worker (Windows)

The home worker is a small Node.js 22 process for a permanently powered-on Windows laptop.

It has two modes:

- **Diagnostics (default):** reads pending Supabase rows that already contain playable data, applies the uploader's six-hour retry cooldown/order, records the selected level IDs locally, and checks the Internet Archive S3 upload-limit response. It does not write to Supabase or upload files.
- **Optional guarded uploader:** when GDLA_HOME_WORKER_UPLOAD_ENABLED=true, and only after the Archive.org limit check says uploads are accepted, it starts the repository's existing scripts/hourly-uploader.mjs. It does not implement a second uploader.

The existing uploader has a shared hourly_runs.hour_slot lock in Supabase. GitHub Actions and the laptop therefore cannot both process the same UTC hour slot. Whichever process claims the slot first wins; the other exits without duplicating that hour's batch.

**This laptop does not bypass an Archive.org rationing restriction.** It may use a different network route and it can keep checking while online, but rationing_engaged is an Archive.org-side decision. The worker waits rather than bypassing that check.

## Requirements

- Windows 10/11.
- Node.js 22 LTS or newer.
- The repository checked out locally.
- A stable Internet connection.
- Values for the same Supabase and Internet Archive credentials already used by the hosted uploader.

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
- SUPABASE_SECRET_KEY: the Supabase secret key used by the hourly uploader. If the project still uses the legacy service-role JWT, put it in SUPABASE_SERVICE_ROLE_KEY instead.
- IA_S3_ACCESS_KEY and IA_S3_SECRET_KEY: the Internet Archive S3 credentials already used by the hosted uploader.

Do not paste any of these values into chat, commit .env, or share it. The nested .gitignore excludes .env, logs and state files.

Leave this line as false for the first test:

~~~text
GDLA_HOME_WORKER_UPLOAD_ENABLED=false
~~~

## 3. Run a read-only test

In PowerShell, still at the repository root:

~~~powershell
node --version
node .\home-worker\tests.mjs
node .\home-worker\gdla-home-worker.mjs --once
~~~

Node should report version 22 or newer. The test should print two PASS lines.

The one-shot diagnostic should print JSON log records. Look for:

- QUEUE_SNAPSHOT: count and full list of eligible level IDs.
- INTERNET_ARCHIVE_LIMIT_CHECK: HTTP status, overLimit, rationingEngaged, and the interpreted reason.
- UPLOAD_DISABLED_BY_CONFIGURATION: confirms the first run did not upload anything.

The results are saved in home-worker\logs\home-worker-YYYY-MM-DD.jsonl. A current status snapshot is saved in home-worker\data\heartbeat.json.

If the Archive.org response still says rationing_engaged, leave upload mode disabled. The laptop cannot override that restriction.

## 4. Enable unattended operation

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

## 5. Install it to start at Windows sign-in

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
- Queue details: search the logs for QUEUE_SNAPSHOT.
- Archive.org status: search for INTERNET_ARCHIVE_LIMIT_CHECK.
- Actual upload outcome: look for VERSION_UPLOADED, NO_CHANGES, or UPLOADER_BATCH_PAUSED in the local log records.

The log file rotates daily and older logs are removed after the configured retention period.

## Important operational notes

- The home worker does not need inbound firewall ports, remote desktop exposure, or a public IP.
- Use the existing GitHub secrets as the source for the local values, but copy them directly from your password manager or provider dashboard. Never reveal them in terminal screenshots or support messages.
- The laptop must stay awake and connected. If Wi-Fi drops, the next cycle retries after connectivity returns.
- GitHub Actions remains enabled. The Supabase hourly slot lock prevents duplicate hourly processing, but only one of GitHub or the laptop will own a given UTC hour.
- The first version deliberately does not download additional Geometry Dash levels or modify archive records. It focuses on queue visibility and the existing, verified upload path.
