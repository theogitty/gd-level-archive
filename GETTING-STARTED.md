# Getting started with GD Level Archive

This guide is written for someone who does not normally use GitHub, Supabase, or programming tools.

## What is already set up

You do **not** need to configure GitHub, Supabase, Cloudflare, or API keys.

- The archive website is online.
- The database is connected.
- The original Cloudflare archive has not been changed.
- The original migration contained 561 level records. The latest read-only audit on 12 December 2026 reported **560 pending** and **1 uploaded**.
- Of those 560 pending rows, **363 already contain full playable data** and **197 still need it**.
- GDHistory has 502 public playable records for the original IDs. Comparing them against the latest ready queue shows **138 pending levels** can still be recovered from GDHistory; the other 59 pending levels currently have no playable GDHistory match.
- The Seven Seas (ID `77240636`) was imported successfully and its `.gdlvl` file was confirmed on Internet Archive: [open archive item](https://archive.org/details/gd-level-archive-77240636).
- Boomlings has been returning HTTP 403 to automatic download requests. A queued level still needs full playable data from a permitted backup or local export before the uploader can archive it.

Website: https://theogitty.github.io/gd-level-archive/

## Bulk GDHistory backup catalogue

A read-only check of the original 561 queued IDs found **502 public GDHistory records with playable level data**. A second check identified a downloadable historical record for all 502, with no lookup errors. Comparing the catalogue with the latest queue audit leaves **138 pending IDs** that still need data from GDHistory. The website now shows those 138 first by default; the full 502-record catalogue remains available from the JSON link. The Seven Seas (ID `77240636`) is already archived and is excluded from the outstanding list. The 138-entry view is a snapshot from 12 December 2026 at 18:17 UTC, so it may not immediately reflect files you import afterwards.

1. Open the [archive website](https://theogitty.github.io/gd-level-archive/).
2. Scroll to **Find public GDHistory backups for queued levels**.
3. Search by level name, level ID, or creator, or filter by creator.
4. Choose **Save .gdlvl** beside a level.
5. If your browser displays raw text instead of downloading, right-click or long-press the link and choose **Save link as…**. Save the actual link target and keep the `.gdlvl` extension; do not save the displayed page as HTML.
6. Repeat for a batch of levels, then scroll to **Import GDHistory .gdlvl backups**.
7. Select the downloaded files together and tap **Import .gdlvl files**.

An import confirmation means the playable data has entered the queue, not that it has been uploaded to Internet Archive. The hourly uploader is scheduled at 17 minutes past each hour (UTC) and processes up to 15 levels per run, so a large batch will be archived over multiple runs. Manual runs still respect Internet Archive limits and the per-hour lock. Do not download or import The Seven Seas again; it is already archived.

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
3. Choose all the downloaded `.gmd` files together.
4. Tap **Import .gmd files** and wait for the result message.

The importer now handles the compressed level-string format used by these backup files. It expands the data in your browser and sends the playable data to the archive API. It does not need the game or your local save. Use a recent browser with `DecompressionStream` support. A file only counts as imported when the page confirms it; it only counts as archived after the Internet Archive item contains the `.gdlvl` file.

Source collection: [moferryt/gd_prompt_to_level](https://huggingface.co/datasets/moferryt/gd_prompt_to_level). These are backup candidates, not yet confirmed archive uploads.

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
