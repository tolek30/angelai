# angelai
AngelHosting AI

A chat app for Windows and Android that helps with game servers and AngelHosting accounts.

Three modes: **AngelHosting** (servers and account), **Chat** (general assistant) and **Code** (Windows only: works inside folders you add, asks before changes and commands, reads `SKILL.md` skills).

- **Local:** the model runs on your own device (llama.cpp).
- **Cloud:** Seraph, Halo or Cherub runs on an AngelHosting host, one model in memory at a time. You need an access code. Messages, attached files and any server details the app reads are sent to the host and are not saved there.

## Layout

| Folder | What is in it |
|---|---|
| `app/` | Interface, shared logic and the Windows (Electron) app |
| `android/` | The Android app |
| `cloud/` | The cloud mode host |

The build scripts expect this repository at `C:\Seraph\src`. llama.cpp, Electron, the model files and the signing key are not included.

## Cloud host

```
node cloud/host.js add <name>     make an access code (shown once)
node cloud/host.js list
node cloud/host.js remove <name>
node cloud/host.js                start hosting
```

It listens only on `127.0.0.1:8787`. To reach it from outside, set `{"tunnel": "user@host"}` in
`cloud-data\config.json` (the folder two levels above `host.js`, where the access codes are kept too)
and proxy a path on that web server to `127.0.0.1:8787`.

## Releasing an update

Raise the version in `app/electron/package.json`, `android/AndroidManifest.xml` and `VERSION` in
`app/index.html`, run both build scripts, publish the builds, then change `version.json`. The app reads
`version.json` each time it starts and shows a banner when it names a newer version. Download links must be
on `https://angelhosting.xyz/` or `https://github.com/tolek30/angelai/`.

### In-app updates (1.5.0 and later)

Changes to the pages and shared logic do not need a new installer. After building, run
`node make-bundle.js <version> <oldest shell that can use it> <folder>`, publish the two
`.update.json` files, and add the contents of `bundles.json` to `version.json` as `"bundles"`.
Apps then show **Update now**. Bundles are signed; the app refuses any that are not, and goes back to
its installed files if an update does not start. Changes to `main.js`, `preload.js`, the engine or the
Android Java code still need a new installer, so raise the oldest shell version when a bundle depends on one.
