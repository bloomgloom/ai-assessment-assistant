# Repository instructions

## macOS build commands

- When the user asks to "build the app" or says "앱 빌드", build only the macOS `.app` bundle with `npm run build:mac:app`.
- Build a DMG only when the user explicitly asks for a DMG, disk image, or distribution installer. Use `npm run build:mac:dmg` when the `.app` already exists, or `npm run build:mac` only when the user explicitly requests both the app and DMG.
- Do not interpret a generic app-build request as authorization to create a DMG.
- If the requested macOS artifact is ambiguous, default to the `.app` bundle only.
- When installing a macOS build locally, use `~/Applications/AI Assessment Assistant.app` as the install target. If a different version is installed, archive it with `ditto -c -k --sequesterRsrc --keepParent` as a ZIP directly under the repository's Git-ignored `backups/` directory. Use the local date and time with a unique suffix, in the form `YYYYMMDD-HHMMSS-<suffix>.zip` (for example, `20261218-112721-d8pu7b9v.zip`). The ZIP must contain the top-level bundle `AI Assessment Assistant.app`.
- Before replacing the installed app, extract the ZIP into a temporary directory and verify the restored bundle's code signature and contents against the installed app. Then move the new bundle from `release` into `~/Applications`. If the replacement fails, restore the prior bundle. After verifying the new installation, retain only the newest app backup ZIP and remove older app backup ZIPs and loose app backup bundles from `backups/`. Confirm each archive or bundle belongs to this app before removing it. Preserve backups unrelated to the installed app.
- If the `release` app is identical to the installed app, keep the installed bundle in place and remove the duplicate from `release` after comparing their contents.

## Live user data protection

- Unless the user explicitly requests it in the current task, do not open, read, list, search, query, copy, inspect, modify, or delete data used by the user's installed/running app.
- Live user data includes databases, uploads, submissions, artifacts, backups, logs containing user content, and all files under `/Users/user/Library/Application Support/ai-assessment-assistant/` or any other configured app storage directory.
- Do not launch or automate the installed app, attach to its running process, or use its UI for verification when doing so would load or expose live user data, unless the user explicitly requests that access.
- Building, installing, debugging, testing, or diagnosing the app does not imply permission to access live user data or launch the installed app. Use synthetic fixtures and an isolated temporary storage directory for all tests and verification.
- Develop and verify database schema changes and migrations against an isolated temporary database. Access or modify the live database only when the user explicitly asks to apply, repair, or verify a migration against their actual data.
- Before any authorized live-database write, confirm the exact database target, make a recoverable backup, and use the narrowest safe operation or transaction. Do not directly edit unrelated rows or files.
- When the user explicitly authorizes live-data access, limit access to the specific data and operation requested; do not inspect unrelated records or files.
