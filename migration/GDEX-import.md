# GDEX compatibility

The frontend supports importing complete GDEX `.gmd` plist exports. GDEX's full GMD export contains the decoded level string under the plist key `k4`; metadata-only JSON exports do not include the full string.

The hourly uploader can use an imported full level string from the `levels.level_data` column and package it for Internet Archive without making a live Boomlings download request.

The current GDEX source documents Boomlings as its primary fetch source and `gdproxy.net` as a fallback. That fallback is a third-party relay to the same Geometry Dash service, not an independent level cache. This repository does not enable automatic relay use because the relay operator's terms and permission for unattended bulk archival have not been verified.

Upstream project: https://github.com/xtekuroha/GDEX
