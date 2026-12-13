# Getting started with GD Level Archive

This guide is written for someone who does not normally use GitHub, Supabase, or programming tools.

## What is already set up

You do **not** need to configure GitHub, Supabase, Cloudflare, or API keys.

- The archive website is online.
- The database is connected.
- The original Cloudflare archive has not been changed.
- The original migration contained 561 level records. The latest read-only audit on 12 December 2026 at 22:36 UTC reported **554 pending** and **7 uploaded**.
- Of those 554 pending rows, **357 already contain full playable data** and **197 still need it**.
- GDHistory's public index currently has **138 downloadable playable backups** for pending levels that still need data. The live catalogue is refreshed automatically every six hours.
- The other **59 currently unmatched pending IDs** were all accepted by GDHistory's public priority-download queue on 12 December 2026 at 19:23 UTC. This means GDHistory accepted the requests; it does **not** yet prove that its downloader has retrieved the level strings or published downloadable backups. The next catalogue refreshes will detect any records that become available.
- The Seven Seas (ID `77240636`) was imported successfully and its `.gdlvl` file was confirmed on Internet Archive: [open archive item](https://archive.org/details/gd-level-archive-77240636).
- Six more items were archive-confirmed in a later uploader batch: [Trip](https://archive.org/details/gd-level-archive-55089784), [Fire Temple](https://archive.org/details/gd-level-archive-2842129), [Double Triple Trial](https://archive.org/details/gd-level-archive-28420508), [Desert Temple](https://archive.org/details/gd-level-archive-14880818), [Lava Temple](https://archive.org/details/gd-level-archive-4727649), and [Forest Temple](https://archive.org/details/gd-level-archive-11402965). The one-time validation run was later cancelled after exceeding the workflow's 20-minute limit. Six additional levels were independently confirmed as archived; the revised uploader now retains source data and verifies file bytes, but it still needs a subsequent scheduled run to prove the new end-to-end path.
- Direct Boomlings downloads from the archive's GitHub runner still return HTTP 403. GDHistory's separate downloader is being asked to retrieve the outstanding IDs through its own public queue.
- The bottom of the website now has a live **Manually added pending levels — upload blockers** worksheet. It lists individually entered level IDs/direct level links, excludes creator-profile batches that are returned in likes order, shows the current upload blocker for each row, and can be downloaded as CSV for Excel or Google Sheets. The historical direct-ID entries are identified from the original D1 intake groups; new direct-ID submissions are tagged automatically.

Website: https://theogitty.github.io/gd-level-archive/

## Bulk GDHistory backup catalogue

A check of the original 561 IDs found **502 public GDHistory records with playable data** and verified a downloadable record for each. The current live Supabase queue has 197 pending levels without playable data: **138 already have public GDHistory download links**, while **59 did not have a public playable record** when checked.

Those 59 IDs were all submitted to GDHistory's own public **Save level now** priority queue. GDHistory accepted all 59 requests (59 queued, 0 already queued, 0 invalid, 0 errors). Queue acceptance is not the same as a completed download: GDHistory says its downloader can take a few hours to process requests. The per-ID receipt is in [the GDHistory request report](migration/gdhistory-refresh-requests.json).

The archive now automatically checks GDHistory every six hours. It refreshes the downloadable list and submits up to 25 newly unmatched IDs per run to GDHistory's priority queue, with a delay between requests. Already accepted IDs are not repeatedly submitted. When GDHistory makes a requested level public and its stored level string becomes available, the next refresh adds its `.gdlvl` link to the website automatically. This does not download the file into your archive or import it; those steps still need to be done in the browser as described below.

The website shows the currently downloadable backups by default. The full historical 502-record catalogue remains available separately. The Seven Seas (ID `77240636`) is already archived and is excluded from the outstanding list.

1. Open the [archive website](https://theogitty.github.io/gd-level-archive/).
2. Scroll to **Find public GDHistory backups for queued levels**.
3. Search by level name, level ID, or creator, or filter by creator.
4. Choose **Save .gdlvl** beside a level.
5. If your browser displays raw text instead of downloading, right-click or long-press the link and choose **Save link as…**. Save the actual link target and keep the `.gdlvl` extension; do not save the displayed page as HTML.
6. Repeat for a batch of levels, then scroll to **Import GDHistory .gdlvl backups**.
7. Before importing, enter the existing owner passphrase in the **Manual upload check** section near the top of the page. Playable-data imports now require this authentication to protect the canonical archive database.
8. Select the downloaded files together and tap **Import .gdlvl files**. The passphrase field is cleared after the import finishes.

An import confirmation means the playable data has entered the queue, not that it has been uploaded to Internet Archive. The hourly uploader is configured to run at 17 minutes past each hour (UTC). Its artificial 15-level cap has been removed: it can select up to 10,000 eligible rows (the archive queue ceiling) in one run. The actual number uploaded is bounded by the internal runtime safety deadline, per-level verification, and Internet Archive's live rationing/limit check; it stops safely and leaves unprocessed rows for later hourly runs. Failed rows become eligible for automatic retry after six hours. Manual runs also respect the per-hour lock. Do not download or import The Seven Seas again; it is already archived.

The generated download index is also available as [JSON](migration/gdhistory-downloads.json). It contains exact GDHistory record IDs and direct public download links.

If a GDHistory link itself returns HTTP 403 or otherwise refuses access, stop and skip that level. Do not try to work around the block.

## Public GMD backups (no Geometry Dash install needed)

A public Hugging Face dataset contains full `.gmd` exports for eight levels that match IDs in this archive queue. These are separate from your local save, so you can download and import them without your laptop or Geometry Dash installed.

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
