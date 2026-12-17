# GDLA Railway network probe

This is a deliberately isolated, read-only Railway test app. Configure Railway's
**Root Directory** as `/railway-probe`; do not use the repository root and do not
deploy the acquisition worker.

## What it does

- Starts a small Node.js HTTP server on Railway's injected `PORT`.
- Runs one public Boomlings level-download request for level ID `128` at startup.
- Checks that the returned ID matches, the playable level string can be decoded,
  and **hash1** matches. It reports whether hash2 is present but does not claim
  to verify hash2.
- Waits five seconds, then makes one read-only request to the public recent-level
  catalogue and checks that the response contains level records and page metadata.
- Repeats these two checks every 30 minutes while the process is running.
- Exposes `/health` for process health and `/status` for the latest probe result.

It uses no Geometry Dash account credentials, does not request `inc=1`, does not
contact Supabase, does not write to the GDLA queue, and does not upload to Internet
Archive. There are no package dependencies.

## Local test

Requires Node.js 22 or newer.

```sh
npm start
```

Then open `http://localhost:3000/health` and
`http://localhost:3000/status`. To test a different known-public level ID, set
`PROBE_LEVEL_ID` before starting the process.

## Railway setup

1. In Railway, create a **new project** and choose **Deploy from GitHub Repo**.
2. Select `theogitty/gd-level-archive` and choose the
   `railway-network-probe` branch.
3. Open the service's **Settings** and set **Root Directory** to
   `/railway-probe`.
4. The start command should be detected from `package.json` as `npm start`.
   If Railway asks for one, enter exactly `npm start`.
5. Under **Networking**, generate a public domain. Railway provides the
   `PORT` environment variable; do not hardcode a production port.
6. No secrets or credentials are required. The only optional variable is
   `PROBE_LEVEL_ID`, which defaults to `128`.
7. Open the generated domain followed by `/health` and `/status`. Also inspect
   deployment logs for `GDLA_PROBE_RESULT`.

## Free-plan behaviour

Do not add a payment method or upgrade the Railway plan for this test. Railway's
Free service may sleep when idle. That is acceptable here: the app does not send
artificial keep-alive traffic just to prevent sleeping. A wake/restart runs the
startup checks again. The 30-minute repeat timer only runs while the process is
active. This test is for network access and deployment behaviour, not proof that
a continuously running acquisition worker fits within the Free allowance.

## Expected successful status

The `/status` JSON should show:

- `download.diagnosis = "playable-level-data-verified"`
- `download.hash1Matches = true`
- `catalogue.diagnosis = "catalogue-access-verified"`
- `overall = "both-endpoints-verified"`

A successful probe from the temporary Railway SSH VM does not, by itself, prove
that a deployed Railway service has the same outbound network access. This
service tests the actual deployment environment separately.
