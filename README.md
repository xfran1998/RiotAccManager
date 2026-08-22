# Arsenal — Riot Account Manager

A Windows desktop app (Tauri v2 + React) that lets you switch between multiple Riot Games accounts with a single click — no more logging out, retyping credentials and waiting for the client to restart every time you want to hop to your smurf or a different region.

Inspired by [RiotSwitcher](https://github.com/arthiee4/RiotSwitcher), reimplemented from scratch.

## What it does

- **One-click account switching** for League of Legends and VALORANT.
- **Profiles**: create one per account, name it, tag it with a game and a region/server, and reorder them by drag and drop.
- **Custom servers/regions**: define your own labels (EUW, NA, LAN…), rename, reorder or delete them.
- **No passwords required.** Switching works purely off the session files the Riot Client already writes to disk.
- **Optional credential vault.** If you *do* want a fallback for when a session token expires, the app can store the username and password in the **Windows Credential Manager** (never in plain text in its own files) and use them to re-login through the Riot Client's local API — or simply reveal/copy them so you can paste them yourself.
- **Live progress feedback** while a switch runs: closing → saving → restoring → launching.
- **Auto-detection** of the Riot Client installation, with a manual override in the footer.

## How it works

A **profile** is a snapshot of the files the Riot Client uses to remember your session:

| File | Location |
|---|---|
| `RiotGamesPrivateSettings.yaml` | `%LOCALAPPDATA%/Riot Games/Riot Client/Data/` |
| `Sessions/` | `%LOCALAPPDATA%/Riot Games/Riot Client/Data/` |
| `RiotClientSettings.yaml` | `%LOCALAPPDATA%/Riot Games/Riot Client/Config/` |
| `client.config.yaml`, `client.settings.yaml` | `<install dir>/Riot Client/Config/` |

Switching accounts means: kill the running Riot processes → save those files into the currently active profile → restore the ones belonging to the profile you picked → relaunch `RiotClientServices.exe --launch-product=...`.

**First time with each profile:** log into the client with *"Stay signed in"* checked. From then on, switching to that profile is fully automatic. No password is stored for this to work — only the session tokens the client itself writes to disk.

Profiles live in `%APPDATA%/com.drago.riot-acc-manager/` (`profiles.json`, `settings.json`, and `profiles/<id>/` holding the backups).

## Requirements

- Windows
- Riot Client installed (the app auto-detects it from `%ProgramData%/Riot Games/RiotClientInstalls.json`)

## Development

```bash
npm install
npm run tauri dev     # dev mode
npm run tauri build   # production installer (.msi / .exe)
```

Backend lives in `src-tauri/src/`:

- `riot.rs` — client detection, process management, launching, local-API login
- `profiles.rs` — profile database, session file swapping, Credential Manager access
- `lib.rs` — Tauri commands and the switch orchestration

Frontend lives in `src/` (React 19 + Vite + TypeScript).

## Security notes

- Session tokens are only ever moved between the Riot Client's own directories and this app's local profile folder — nothing leaves your machine.
- Stored credentials (optional) go to the Windows Credential Manager under the `RiotAccManager` service, protected by your Windows user account.
- The credential login path talks to the Riot Client's **local** API on `127.0.0.1` only.

## Disclaimer

This project is not affiliated with, endorsed by, or sponsored by Riot Games. Riot Games, League of Legends and VALORANT are trademarks or registered trademarks of Riot Games, Inc. Use at your own risk.
