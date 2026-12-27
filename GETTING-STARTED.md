# Getting started with GD Level Archive

This guide is written for someone who does not normally use GitHub, Supabase, or programming tools.

## What is already set up

You do not need to configure GitHub, Supabase, Cloudflare, or API keys for normal scheduled processing. The optional **Run server now** button needs a one-time GitHub token setup described below.

- The archive website is online.
- The database is connected.
- The original Cloudflare archive has not been changed.
- The original migration contained 561 level records. The latest full read-only queue audit (20 December 2026, 19:32 UTC) reported **5,009 pending** rows: **1,812 already have playable data** and **3,197 still need a playable string**. These counts change as new IDs are discovered and approved recovery/import runs complete. The latest verified uploader run (20 December 2026) read the live Supabase queue successfully after the pagination fix, but paused before any Internet Archive PUT because the `check_limit` response did not pass the uploader's safety gate. The uploader deliberately does not bypass Internet Archive limits. New runs log sanitized diagnostics so the exact gate reason can be identified.
- Earlier approved recovery runs populated playable data in pending rows, including 384 rows tagged to `yusp48/geometry-dash-levels` and 3 to the retro dataset in the historical audit. These sources do not declare a clear redistribution licence in their current Hugging Face metadata. Their full-data import workflows are now **manual-only** and require an explicit `confirm_source_license=true` dispatch input; do not confirm unless you have checked the applicable source terms and have the rights needed to archive the underlying level strings.
- The Seven Seas (ID `77240636`) was imported successfully and its `.gdlvl` file was confirmed on Internet Archive: [open archive item](https://archive.org/details/gd-level-archive-77240636).
- Six more items were archive-confirmed in a later uploader batch: [Trip](https://archive.org/details/gd-level-archive-55089784), [Fire Temple](https://archive.org/details/gd-level-archive-2842129), [Double Triple Trial](https://archive.org/details/gd-level-archive-28420508), [Desert Temple](https://archive.org/details/gd-level-archive-14880818), [Lava Temple](https://archive.org/details/gd-level-archive-4727649), and [Forest Temple](https://archive.org/details/gd-level-archive-11402965). The one-time validation run was later cancelled after exceeding the workflow's 20-minute limit. Six additional levels were independently confirmed as archived; the revised uploader now retains source data and verifies file bytes, but it still needs a subsequent scheduled run to prove the new end-to-end path.
- The bottom of the website has a live **Manually added pending levels — upload blockers** worksheet. It lists individually entered level IDs/direct level links, excludes creator-profile batches that are returned in likes order, shows the current upload blocker for each row, and can be downloaded as CSV for Excel or Google Sheets. The historical direct-ID entries are identified from the original D1 intake groups; new direct-ID submissions are tagged automatically.
- GDHistory is no longer an active GDLA recovery source. Its scheduled polling and request workflows and its website recovery catalogue have been removed. Existing queue rows and already archived items have not been modified by this change.

Website: https://theogitty.github.io/gd-level-archive/

## Automatic server-side discovery of public Geometry Dash levels

The Railway worker has a separate automatic **GDLA automatic public catalogue discovery** schedule. It runs every two hours and continues even after the first-import playable-data retry workflow stops itself.

It checks the public Featured and recent feeds, most-liked, most-downloaded, trending, Magic, Awarded, Hall of Fame and GD World feeds; current and historical Daily, Weekly and Event levels; rated/unrated, difficulty, demon difficulty, level length, platformer, two-player, verified-coin, original, Epic, Legendary and Mythic filters; public Lists and the levels inside those Lists; Gauntlets; and Map Packs. It refreshes current surfaces while keeping independent persistent page cursors to work through older pages and collections over time.

These automatic scans add metadata-only rows to the pending database queue. They do not download level files, mark anything archived, or upload to Internet Archive. The separate playable-data worker can later attempt eligible pending rows, and the hourly uploader only archives a fully validated playable file.

The official public level-search endpoint exposes a **most-downloaded** ranking, not a separate public views counter. GDLA uses downloads as the available engagement signal, alongside most-liked/trending and chronological discovery. It does not claim downloads are actual views. Personal/followed/friends-only feeds, private/unlisted levels and moderator-only queues are excluded because they are not publicly enumerable without account access.

The discovery schedule uses the already configured Railway worker URL and trigger secret; it requires no new key or extra setup. Open **GitHub Actions → GDLA automatic public catalogue discovery** to inspect its run history or manually dispatch one scan. Discovery and playable downloads stop on Boomlings/Cloudflare blocking or rate limits; there are no proxies, network rotations or restriction bypasses.

## Search archived levels and inspect revisions

Use **Search archived levels** to search the GDLA Internet Archive collection by level title, creator, description, or numeric level ID. Click a result title to open its version history. The panel lists each archived .gdlvl revision, its size and archive modification time, links directly to download each version, and includes a link to the stable Internet Archive item.

Each Internet Archive item also carries a human-readable description with the Geometry Dash level's creator, difficulty, length, game version, upload date, and full level description.

To request a refresh of an archived level, submit its numeric level ID directly through **Queue levels**. A direct ID submission is treated as an update check: GDLA refreshes its public level details and obtains playable data through the existing official Boomlings acquisition path. The hourly uploader compares the refreshed level against the latest archived revision. If its playable data and stable details are unchanged, GDLA does not upload another file. If they differ, it appends a new file to the same IA item using names such as `Level-123-v2.gdlvl` and `Level-123-v3.gdlvl`; earlier versions are retained. Popularity counters such as likes and downloads alone do not create a new revision.

Creator-profile submissions and branch scans continue to skip already archived levels. This update-check behaviour is for explicit numeric-ID submissions, so a large profile scan does not reprocess an entire archive.


## ID/profile submissions and branch scans continue after you close the website

Both **Queue levels** and **Start branch scan** now create durable server-side jobs. The browser only sends the input, receives the saved job ID, and displays progress. It does not fetch profile pages or run either process itself.

### Queue individual IDs or creator profiles

1. Paste numeric level IDs, GDBrowser level links, or creator profile links into the main box.
2. Click **Queue levels**.
3. Wait until the page displays **Server accepted the submission** and a job ID. That is the confirmation that Supabase has saved the job.
4. You can close the tab, refresh the page, or turn off your device. GitHub-hosted workers fetch metadata, check the database and Internet Archive, and add eligible rows. Submitting a numeric level ID that is already archived creates an update-check candidate instead of immediately rejecting it; profile scans continue to skip archived levels. Up to 10 ID/profile workers can run in parallel.

The submission worker checks its queue every five minutes and checkpoints after each level or profile page. If a runner stops or reaches its time limit, a later run resumes from the saved state. A submission can contain up to 100 IDs/profile links, including up to 20 creator profiles; each profile is bounded to 10,000 levels.

### Start a branch scan

1. Paste one or more GDBrowser creator profile links into the main box.
2. Click **Start branch scan**. You do not need to click **Queue levels** first.
3. Wait until the page displays **Branch scan saved** and a job ID. You can close the page as soon as that confirmation appears.
4. Up to 10 separate hosted branch-scan workers can process different queued scans in parallel. They follow public profile levels and comments, check duplicates against Supabase and Internet Archive, and add eligible level metadata.

Branch scans are limited to 20 creator profiles, three commenter hops, 20 levels per profile, and five pages of 20 comments per level.

### View the latest server process

Choose **View last server process** beneath the main input area to retrieve the latest job submitted from your current network. It shows whether the job is queued, running, completed, failed, or cancelled, along with progress, completion counts, warnings, and any recorded error. This works after the browser has been closed or reopened; the job record remains on the server.

### Run the server workers immediately

Use **Run server now** beside **View last server process** to request immediate worker runs for queued or expired jobs. It can start up to 10 ID/profile workers and 10 branch-scan workers at once (20 total). Each worker atomically claims a distinct job, so jobs can run in parallel without duplicate processing. If the workers are already active, the button reports that state rather than treating an active process as an empty queue. This sends a server-to-server request to GitHub Actions; the website itself does not perform the scan.

This optional button needs a one-time setup:

1. Create a GitHub fine-grained personal access token, restricted to this repository, with **Actions: Read and write** permission. The token must be allowed to dispatch workflows.
2. In the Supabase project dashboard, open **Edge Functions → Secrets** and add `GITHUB_ACTIONS_TOKEN` with that token as its value.
3. The archive API deployment will then use the secret automatically. Do not put the token in `index.html`, browser storage, or a public repository file.

The normal five-minute scheduled workers continue to run even when this optional secret is not configured. The shared queue accepts up to 100 queued/running jobs globally, with up to 25 new jobs per network in each ten-minute window. A manual run starts no more than 20 workers concurrently, subject to GitHub's runner availability. Workers checkpoint long jobs and resume them in later chunks.

### When it is safe to leave

For either process, do not close the page while it still says it is sending or saving the request. Once the **server accepted/saved** message and job ID appear, the complete job is stored in Supabase and no longer depends on the browser being open or your device being powered on. Reopening the website in the same browser restores the latest status for each process.

## Branch scans and Internet Archive search

The GitHub Pages site now has **Search archived levels** near the top. Search by Geometry Dash username, level name, or level ID. Search results link to the matching item on the [GD Level Archive Internet Archive profile](https://archive.org/details/@gd_level_archive_).

To start a branch scan:

1. Paste a creator's GDBrowser profile link into the main level/profile box.
2. Choose **Start branch scan** directly; **Queue levels** is a separate, optional submission job.
3. The hosted worker inspects public comments on the creator's levels and recursively inspects the levels belonging to commenters.
4. The worker checks comments even on levels already known to GDLA. Before submitting new rows, it checks both Supabase and the deterministic Internet Archive item (gd-level-archive-{levelID}) for an existing .gdlvl file.

To keep this public crawler bounded, one run checks at most 20 creator profiles, three commenter hops, 20 levels per profile, and up to five pages of 20 public comments per level. It is rate-limited and pauses between comment-page requests. The limits are intentional: an unrestricted social-graph crawl could grow indefinitely and overload the game service.

**Friends are not included.** Geometry Dash's friends-list endpoint requires authentication as the account whose friend list is requested. The branch scan only follows public comments and public uploaded-level profiles; it does not ask for, store, or reuse anyone's login credentials.

The branch scan queues level metadata, not playable level strings. The existing hourly uploader only archives a row after complete playable data has been recovered. Use the existing daily Hugging Face recovery workflow and, when your computer's connection passes the read-only Boomlings probe, the local continuous acquisition worker described below. If a level has no playable string in any allowed source, it remains pending rather than being uploaded as an incomplete .gdlvl.

**Duplicate and database retention:** when the Archive metadata endpoint confirms the exact .gdlvl file for a level, GDLA treats that Archive copy as authoritative and marks any corresponding pending Supabase row as uploaded. The scheduled cleanup removes uploaded rows at least six hours after their archived_at timestamp. It never deletes the Internet Archive item, and it does not delete pending or failed rows. Future submissions check Internet Archive again, so a removed Supabase row does not cause an existing .gdlvl to be uploaded a second time.


## Recover missing playable data from public Hugging Face snapshots

GDLA has a targeted recovery workflow for the public dataset [yusp48/geometry-dash-levels](https://huggingface.co/datasets/yusp48/geometry-dash-levels). The source contains 2024 popular-level and February 2026 rated/featured snapshots. The full subsets total roughly 62.8 GB, so GDLA does **not** mirror or download the whole collection.

Instead, the workflow:

1. Reads only existing GDLA queue rows that are still pending and have no playable level data.
2. Scans the much smaller metadata-only JSONL snapshots to locate those IDs.
3. Maps matching IDs to their corresponding full-data shards.
4. Streams only the shards containing matching queue IDs.
5. Decodes and validates each playable level string, then updates only a row that is still pending and still has NULL playable data.
6. Records the dataset snapshot, shard, import timestamp and SHA-256 digest in the row metadata.

This workflow does not create new queue entries, overwrite existing playable data, mark anything archived, or upload to Internet Archive. The normal hourly uploader handles successful imports.

The workflow also checks eight specific `.gmd` backups from [moferryt/gd_prompt_to_level](https://huggingface.co/datasets/moferryt/gd_prompt_to_level), which is tagged with the MIT licence. It downloads only a backup whose ID is still pending without data, parses the plist, verifies that the embedded ID matches the manifest, decompresses and validates the full level string, and then uses the same guarded database write. These are a small curated supplement, not a complete level catalogue.

After those two snapshots are checked, the same workflow also queries the independent `kuzheren/geometry-dash-retro-levels` dataset for remaining older IDs (below 11 million). It uses the Hugging Face dataset filter to request only those specific records, validates the returned level string, and fills only a pending row whose playable-data field is still empty. It does not use GDHistory.


The dataset page does not provide a clear redistribution licence. GDLA therefore uses this as a targeted source for levels already submitted to the archive, rather than republishing the entire dataset.

The workflow is available in GitHub Actions as **Recover queued level data from public Hugging Face snapshots**, but it is currently **manual-only**. Its job is gated by the boolean input `confirm_source_license`, which defaults to `false`. The full-data import workflows for the 2024/2026 snapshots and retro dataset are also manual-only with the same confirmation gate. Do not set that input to `true` unless you have reviewed the source's terms and confirmed you have permission to reproduce and archive the underlying playable level strings. A metadata snapshot or the dataset author's MIT tag does not by itself establish rights to third-party Geometry Dash level content. Unmatched rows remain pending for another permitted source.

## Official Boomlings acquisition from your own computer

The repository contains a local sequential acquisition worker for both the public Geometry Dash level catalogue and the official playable-level download endpoint. It is intended to run only on a connection that successfully passes the one-request access probe.

First, follow the laptop steps below and run:

```sh
node scripts/probe-boomlings-access.mjs 128
```

Only after the result is `playable-level-data-verified`, run the continuous worker. The owner-protected Supabase acquisition API and its large-payload import function are already deployed:

```sh
node scripts/local-boomlings-fetch.mjs --watch
```

This single command now runs both discovery and retrieval:

1. It queries the public `getGJLevels21.php` catalogue using recent, most-liked, most-downloaded, trending, featured, awarded, Hall of Fame, Magic, hyped, and available daily/weekly/event history categories.
2. It paginates through those categories, saving its progress in `gdla-discovery-state.json` beside the script. That state file is local and ignored by Git.
3. It submits only new numeric IDs to GDLA as metadata-only pending records. Existing IDs are skipped, and the database's 10,000-pending-row limit is respected.
4. It downloads playable data for eligible pending IDs from the official `downloadGJLevel22.php` endpoint, one at a time, at a minimum five-second interval. The request includes `gameVersion=22`, `binaryVersion=51`, and `dvs=3` (Windows), which were verified against both a known working control and a newly discovered level.
5. It validates the returned ID, compressed data and Boomlings hash1 before importing. The normal hourly uploader then archives the level.

Catalogue discovery runs at startup and about every 30 minutes. It checks the newest recent page every cycle while also advancing through older pages; it keeps separate cursors for the other catalogue categories. Each cycle checks three pages per category by default (up to 30 results per category), with catalogue requests spaced three seconds apart. To explore faster, you can use `node scripts/local-boomlings-fetch.mjs --watch --catalog-pages 5`; this increases catalogue requests, not the playable-download rate. If the pending queue is full, the crawler retains its cursor so deferred IDs are retried when space becomes available.

The fetcher asks for the existing GDLA owner passphrase with hidden terminal input. Enter it only in your own terminal; do not paste it into this chat or save it in the repository. Keep the terminal open and the laptop awake while you want it to continue; press Ctrl+C to stop. A one-time acquisition batch without catalogue discovery is still available as `node scripts/local-boomlings-fetch.mjs --max 100`. To perform a one-time catalogue scan followed by a batch, use `node scripts/local-boomlings-fetch.mjs --discover --max 100`.

**Handling Boomlings `-1` responses:** a `-1` from `downloadGJLevel22.php` is not proof that the level was deleted. The updated worker follows it with a public type-19 lookup through `getGJLevels21.php`. The output distinguishes whether public metadata was found, no matching metadata was returned, or the lookup itself was rejected. All three are treated as temporary retrieval failures; none is labelled as a confirmed deletion. If the lookup is blocked or malformed, the worker stops without setting a retry cooldown.

The public type-10 lookup may return `-1` even for a level that has just appeared in the Recent catalogue. The read-only probe therefore tests the documented comma-separated ID-list form and an alternative lookup type before checking targets:

1. It requests the public **Recent** catalogue using `getGJLevels21.php` with `type=4` and collects three level IDs returned by the server.
2. It sends all three IDs together, comma-separated, using `type=10`.
3. If type 10 does not return all three control IDs, it tries `type=19`. The endpoint documentation describes type 19 as similar to type 10 but with pagination and no star-rate filter. A live read-only probe verified it against three fresh Recent-catalogue control IDs and target `153529137`. The local and Railway workers now use type 19 for these metadata lookups.
4. **Only if type 10 or type 19 returns all three live control IDs** does it send a combined request containing those controls plus your target ID(s). It checks whether the target IDs are included in that valid response.

Run this from the repository root in PowerShell:

```powershell
node scripts/probe-boomlings-id-lookup.mjs 153529137
```

The test is read-only. Requests are sequential and spaced at least three seconds apart. It uses no player or owner credentials, does not contact the archive API, does not change Supabase rows or cooldowns, and does not request download-count increments. Supply 1 to 10 target IDs per run.

Interpret the `RESULT` lines as follows:
- `step=recent-catalogue-control` with `recent-control-ids-found`: three fresh IDs were returned by the public Recent catalogue.
- `step=type-10-batch-control` or `step=type-19-batch-control` with `all-requested-ids-found`: that lookup type successfully resolved all three live control IDs.
- If both lookup types fail to return all controls, target checks are skipped. This means neither ID-list lookup was validated; it says nothing about your target's existence.
- `step=target-batch-lookup` reports the target IDs found and omitted from a single valid response together with the control IDs.
- `step=target-interpretation` with `valid-batch-response-controls-confirmed` means the target omission is meaningful for that public lookup. It is still not proof the level was deleted.

The live probe confirmed all three type-19 control IDs and target `153529137`. The acquisition workers now use type 19 for metadata checks. This does not change the separate playable download request, which must still return validated level data. Test one target retry before processing the rest of the older batch.

The public metadata lookup and playable download endpoint are separate operations. The playable downloader and the standard read-only access probe now both send the verified client fields `gameVersion=22`, `binaryVersion=51`, and `dvs=3` (Windows). If a level appears in the catalogue but its playable download returns `-1`, use this additional read-only comparison probe before changing the acquisition worker:

```powershell
node scripts/probe-boomlings-download-client-fields.mjs 154466344
```

It always tests control ID `128` first, then the supplied target. Unlike the basic downloader probe, it includes the documented client fields `gameVersion=22`, `binaryVersion=51`, and `dvs=3` (Windows). It omits account identifiers, passwords, and `inc=1`; it makes no archive/database writes and does not change retry cooldowns. This is a diagnostic comparison only; do not change production download requests unless the control and target results demonstrate that the additional fields matter.

To retry only specific pending IDs immediately, without waiting for their six-hour cooldown, use `--retry-ids`. This bypass applies only to the IDs you explicitly list, and the API still requires each row to be pending with no playable data. For the 17 IDs from the earlier failed batch, run this from the repository root in PowerShell:

```powershell
node scripts/local-boomlings-fetch.mjs --retry-ids 153529137,153578988,153582693,153651685,153681350,153686756,138580358,138603670,138661372,138721309,138783764,139280933,139431088,139674690,139687258,139988432,139990759
```

This one-time run does not repeat catalogue discovery. It checks up to 100 matching queue rows by default, downloads sequentially, and will show a separate type-19 lookup result for each `-1`. The command still asks for the existing owner passphrase in hidden terminal input; enter it only in your own terminal.

The worker does not request a download-count increment. It stops catalogue discovery for the session if that endpoint returns HTTP 403, Cloudflare 1005, a rate limit or an unexpected response; it can still process existing queue entries if the download endpoint remains reachable. It also stops playable downloads immediately on a block, rate limit, invalid response or import error. It does not rotate IPs or attempt to work around network restrictions.

This discovers levels exposed by the public catalogue categories and their pages. It is not a guarantee that every level ever uploaded is discoverable: deleted, private, unlisted or otherwise unindexed levels may not appear in those catalogues. New catalogue IDs are placed into the pending queue first; no existing playable data or archived item is overwritten.

## Public GMD backups (no Geometry Dash install needed)

The MIT-licensed [moferryt/gd_prompt_to_level](https://huggingface.co/datasets/moferryt/gd_prompt_to_level) collection contains full `.gmd` exports for eight specific levels that match archive IDs. The repository includes a workflow that can check these files for exact pending IDs, but it is manual-only and requires `confirm_source_license=true`. The MIT tag on this dataset does not by itself establish permission to redistribute the underlying Geometry Dash levels. The manual download/import steps below remain available where you have permission to use the files; these backups are separate from your local save and do not require Geometry Dash.

Download these files:

| Level | Queued level ID | Backup file |
|---|---:|---|
| Stereo Madness | 77236587 | [Stereo Madness.gmd](https://huggingface.co/datasets/moferryt/gd_prompt_to_level/resolve/main/Stereo%20Madness.gmd) |
| Back on Track | 77236588 | [Back on Track.gmd](https://huggingface.co/datasets/moferryt/gd_prompt_to_level/resolve/main/Back%20on%20Track.gmd) |
| Polargeist | 77236592 | [Polargeist.gmd](https://huggingface.co/datasets/moferryt/gd_prompt_to_level/resolve/main/Polargeist.gmd) |
| Dry Out | 77236593 | [Dry Out.gmd](https://huggingface.co/datasets/moferryt/gd_prompt_to_level/resolve/main/Dry%20Out.gmd) |
| Base After Base | 77237540 | [Base After Base.gmd](https://huggingface.co/datasets/moferryt/gd_prompt_to_level/resolve/main/Base%20After%20Base.gmd) |
| Can't Let Go | 77237542 | [Cant Let Go.gmd](https://huggingface.co/datasets/moferryt/gd_prompt_to_level/resolve/main/Cant%20Let%20Go.gmd) |
| Jumper | 77237545 | [Jumper.gmd](https://huggingface.co/datasets/moferryt/gd_prompt_to_level/resolve/main/Jumper.gmd) |
| Cycles | 77237548 | [Cycles.gmd](https://huggingface.co/datasets/moferryt/gd_prompt_to_level/resolve/main/Cycles.gmd) |

After downloading the files:

1. Open the [archive website](https://theogitty.github.io/gd-level-archive/).
2. Find **Import GMD level backups**.
3. Enter the existing owner passphrase in the **Manual upload check** section near the top of the page.
4. Choose all the downloaded `.gmd` files together.
5. Tap **Import .gmd files** and wait for the result message. The passphrase field is cleared after the import finishes.

The importer now handles the compressed level-string format used by these backup files. It expands the data in your browser and sends the playable data to the archive API. It does not need the game or your local save. Use a recent browser with `DecompressionStream` support. A file only counts as imported when the page confirms it; it only counts as archived after the Internet Archive item contains the `.gdlvl` file.

Source collection: [moferryt/gd_prompt_to_level](https://huggingface.co/datasets/moferryt/gd_prompt_to_level). These are backup candidates, not yet confirmed archive uploads.

## Test the official Boomlings connection (read-only)

A new probe checks whether a computer's internet connection can retrieve playable data from the official Geometry Dash download endpoint. It uses the current documented request format and validates the returned level ID, compressed level string, and first integrity hash.

This is a one-request test. It does not need Geometry Dash, a player account, a password, an API key, or any archive credentials. It does not save the level, change Supabase, upload to Internet Archive, or request a download-count increment.

1. The modern Boomlings access probe is already merged into `main`; downloading the current repository ZIP includes it.
2. On the computer you want to test, install the current Node.js LTS release from [nodejs.org](https://nodejs.org/en/download/). Use Node.js 22 or newer.
3. Download the repository as a ZIP from [the GD Level Archive repository](https://github.com/theogitty/gd-level-archive/archive/refs/heads/main.zip).
4. Extract the ZIP. Open the extracted `gd-level-archive-main` folder.
5. Open PowerShell or Windows Terminal in that folder on Windows. On macOS, open Terminal and change directory into the extracted folder.
6. Confirm Node.js is available by running `node --version`. It should report version 22 or newer.
7. Run this command:

   ```sh
   node scripts/probe-boomlings-access.mjs 128
   ```

8. Wait for the single result line beginning with `RESULT`. Copy that line and send it back. It contains diagnostic metadata, not the playable level contents.

### How to interpret the result

- `playable-level-data-verified`: this computer's connection successfully retrieved a real playable level response, and the level ID and first server integrity hash matched. This is the result needed to proceed with a local acquisition worker.
- `cloudflare-asn-block-1005`: the network used by this computer is blocked by Cloudflare at the network/ASN level. Changing the request version or headers is not the next step.
- `game-server-returned-minus-one`: the endpoint was reached, but it did not return this particular level. Use another known-public level ID once before deciding whether the network is blocked.
- `http-403-not-classified`: access was refused, but the response did not identify itself as Cloudflare error 1005. Send the result line so the response can be diagnosed.
- `network-or-runtime-error`: the request could not be completed because of a local DNS, TLS, internet, or Node.js runtime issue.

The default test ID, `128`, is the example level used in the public endpoint documentation. To test a different known-public level, replace `128` with that level's numeric ID. Do not repeatedly retry a blocked connection.

A matching GitHub Actions workflow is also available for a manual hosted-runner comparison. It is not scheduled and does not run on every push; its purpose is only to show whether GitHub's hosted network remains blocked.

## When you have access to the laptop

Do not install a mod until we have checked the Geometry Dash version and whether Geode is installed.

### If the game is version 2.2081 and Geode is available

1. Open Geometry Dash on the laptop.
2. Open the Geode menu.
3. Open **Downloads** and search for **GDShare**.
4. Install GDShare and restart the game if it asks.
5. Open **My Levels**.
6. Select the levels you want to export.
7. Use GDShare's export option to save the levels as individual `.gmd` files.
8. Open the archive website.
9. Under **Import GMD level backups**, choose the exported `.gmd` files and tap **Import .gmd files**.

GDShare's published compatibility is for Geometry Dash 2.2081. Do not assume it works on 2.2091.

### If the game is version 2.2091 and Geode is available

1. Back up your Geometry Dash save before installing or changing a mod.
2. Install [Export Save Data](https://github.com/M336G/ExportSaveData) only if its current release still lists your game version and platform as supported.
3. In Geometry Dash, open the **Account** page.
4. Choose **Export**, then choose **Levels only**. Do not choose **Both**.
5. Save the resulting `CCLocalLevels.dat` file.
6. Open [GDColon Save Explorer](https://gdcolon.com/gdsave/) in a browser.
7. Select the `CCLocalLevels.dat` file.
8. Open **Created Levels**.
9. Choose **Download → Fancy Data (.json)**.
10. Set **Include full level data** to **True**.
11. Download the resulting `*_levels.json` file.
12. Open the archive website and scroll to **Import your local created-level backup (GDColon)**.
13. Select the JSON file and tap **Import matching local levels**.

The importer checks that a level is uploaded, listed, unedited outside Geometry Dash, and already in the archive queue. It skips drafts and unlisted levels. Your local copy may differ from the version published online.

## Important: what not to do

- Do not delete or change your original Cloudflare Worker or D1 database.
- Do not paste passwords, API keys, or recovery codes into this chat.
- Do not root your phone to access Geometry Dash files.
- Do not install a beta exporter unless the game version matches and you have a backup.
- Do not treat a level as archived until the website reports it as archived and its Internet Archive item contains the `.gdlvl` file.

## What to tell me when you return

If you have the laptop, tell me:
- Whether it is Windows or macOS.
- The Geometry Dash version shown on the title screen.
- Whether the Geode menu is installed.

I can then give you the exact steps for that setup. You do not need to use a terminal or edit code.

## Newgrounds song archiving

The catalogue worker now distinguishes the official Geometry Dash song field from the Newgrounds custom-song field: server field `12` is the official song ID, while field `35` is the custom Newgrounds song ID. Newgrounds IDs are queued separately and linked to their Geometry Dash level IDs. The level uploader keeps the same `.gdlvl` flow; the song uploader writes a separate Internet Archive item named `gd-newgrounds-song-{id}`.

Before enabling the new song worker, apply `supabase/migrations/20261227000000_gdla_newgrounds_songs.sql` in the Supabase SQL Editor. This creates the song queue, level-to-song links, and the backfill function used to preserve custom-song IDs on already-pending levels. Then create the GitHub Actions repository variable `NEWGROUNDS_ARCHIVE_ENABLED=true`. The song workflow remains in checks-only mode until that variable is enabled, so applying the migration is an explicit prerequisite.

The worker reads the public Newgrounds audio page and follows only its visible official “Download this song” link. It mirrors audio only when the page presents a supported Creative Commons redistribution licence (CC0, CC BY, CC BY-SA or CC BY-ND) or when the song ID is explicitly present in the optional repository variable `NEWGROUNDS_REUPLOAD_ALLOWLIST`. Add IDs there only when you have obtained the rights-holder's permission to mirror them. A public download button alone is not treated as redistribution permission. Tracks without recorded permission still receive a searchable metadata-only Internet Archive item with a link to the original Newgrounds page; their audio bytes are not copied.

The website search has separate **Levels** and **Newgrounds songs** modes. Both modes query the same `@gd_level_archive_` Internet Archive uploader profile; selecting a type only filters the corresponding item identifiers. Song results link to the original Newgrounds page and the archive record. The scheduled song uploader uses the existing Supabase and Internet Archive Actions secrets, and it shares an upload concurrency group with the level uploader to avoid competing archive uploads.

CI includes offline tests for Newgrounds page parsing, official download-link detection, redistribution permission checks, filename sanitization, and the corrected Geometry Dash song-field mapping. Automatic level acquisition still depends on the public Boomlings service; upstream HTTP 403 / Cloudflare responses cannot be fixed by retrying or bypassing access controls. Such failures remain recorded for later retry rather than being marked as successfully archived.
