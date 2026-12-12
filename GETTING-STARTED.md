# Getting started with GD Level Archive

This guide is written for someone who does not normally use GitHub, Supabase, or programming tools.

## What is already set up

You do **not** need to configure GitHub, Supabase, Cloudflare, or API keys.

- The archive website is online.
- The database is connected.
- The original Cloudflare archive has not been changed.
- The database currently contains 561 pending level records.
- The replacement has not yet successfully uploaded a real `.gdlvl` file to Internet Archive.
- Boomlings has been returning HTTP 403 to automatic download requests, so a queued level is not automatically archived unless the full playable level data is supplied from another source.

Website: https://theogitty.github.io/gd-level-archive/

## Optional first attempt: GDHistory browser downloads

We found 16 public records that GDHistory says have playable level data. Automated downloads were blocked with HTTP 403, so these links are worth trying in a normal browser only.

1. Open [the candidate download list](migration/gdhistory-browser-downloads.md).
2. Tap **Download .gdlvl** beside one level.
3. If your browser downloads a file ending in `.gdlvl`, keep it in your Downloads folder.
4. Open the archive website.
5. Scroll to **Import GDHistory .gdlvl backups**.
6. Tap the file chooser, select the downloaded file, and tap **Import .gdlvl files**.
7. Wait for the result message. The website will tell you whether it imported the file.

If GDHistory shows a 403 page or refuses the download, stop there. Do not install anything or try to work around the block. You can skip that link.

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
