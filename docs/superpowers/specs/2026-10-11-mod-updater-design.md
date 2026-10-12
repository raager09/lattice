# Minecraft Mod Updater — Design

**Date:** 2026-10-11
**Status:** Draft for review
**Working name:** `modsync` (wordmark), deployed at `mc-mod-updater.vercel.app`. The name lives in one constant (`src/brand.ts`) so renaming is a one-line change.

---

## 1. Goal

A public website where a Minecraft player picks their plain `mods` folder and, in a few seconds, sees which mods have newer builds on **Modrinth** or **CurseForge**. With one click it swaps those mods in, keeping backups. It can also **migrate** a folder to a newer Minecraft version, flagging mods that haven't been ported.

### Success criteria

- From picking a 40-mod folder to seeing results takes **under 3 s** on a normal broadband connection.
- An existing jar is never lost. Every update is reversible with one click.
- Mod jars never leave the user's computer. Only fingerprints and IDs are sent anywhere.
- The UI reads as a deliberate, hand-made tool, not a generic AI-generated page (see §6).

### Out of scope for v1

- Installing new mods, or automatically installing missing dependencies. v1 *warns* about missing required dependencies but doesn't fetch them.
- Updating the mod loader itself (Fabric Loader, Forge, etc.). After a migration, the UI tells the user to install the matching loader in their launcher.
- Launcher instances (Prism, CurseForge app, etc.), modpack export, server/client sync.
- Accounts, a database, analytics.
- Mobile as a target platform. Pages must render cleanly at 375 px, but the folder workflow is for desktop.

---

## 2. Architecture

```
Browser (all heavy work)                               Vercel
┌───────────────────────────────────────────────┐     ┌──────────────────────────┐
│ ui/  (React)                                  │     │ api/cf/[...path].ts      │
│  └ state/store (idle→scanning→review→         │     │ Edge Function            │
│                 updating→done)                │     │  • adds x-api-key        │
│ scan/   Web Worker pool: unzip + SHA-1 +      │     │  • 3 allowed endpoints   │
│         CF murmur2 + metadata                 │     │  • download relay**      │
│ sources/modrinth ───────────────────────────────────► api.modrinth.com (direct, CORS)
│ sources/curseforge ───────────────────────────►│ ──► api.curseforge.com    │
│ sources/resolve                               │     └──────────────────────────┘
│ files/  File System Access  |  fallback (zip) │
│ update/ downloads, verify, swap, backup       │
└───────────────────────────────────────────────┘
** required: CurseForge's CDN sends no CORS headers (verified 2026-10-11, §9)
   Modrinth jars download directly from cdn.modrinth.com (CORS: *)
```

**Stack:** Vite + React + TypeScript (current stable versions), CSS Modules with CSS custom-property tokens, Vitest, Playwright. Deployed on Vercel. One Edge Function, with the secret `CF_API_KEY` in Vercel environment variables.

**Runtime dependencies (kept minimal):** `react`, `react-dom`, `fflate` (unzip and zip), `virtua` (list virtualization), `smol-toml` (parsing `mods.toml` in the worker). Fonts are self-hosted through `@fontsource` packages (Geist, Geist Mono, Silkscreen).

**Rollout:** Modrinth ships first. CurseForge ships once the API key is approved. The CurseForge code path is behind a single flag (`CF_ENABLED`, true when the proxy reports a configured key), so the app works fully without it.

---

## 3. Data flow

### 3.1 Pick folder

- **Chromium (Chrome, Edge, Opera, Brave):** `showDirectoryPicker({ mode: 'readwrite', id: 'mods' })`, or drag a folder onto the page (`DataTransferItem.getAsFileSystemHandle()`). The app updates the folder in place.
- **Firefox and Safari:** `<input type="file" webkitdirectory>` or drag-and-drop of jars. The app works read-only and produces a zip at the end (§3.6).
- Only top-level `*.jar` files are scanned. Subfolders, including old backups, are ignored.

### 3.2 Scan (Web Worker pool)

- The pool size is `navigator.hardwareConcurrency` (minimum 2, maximum 8). Each jar is read once into an `ArrayBuffer`, then three things happen:
  1. `sha1 = crypto.subtle.digest('SHA-1', buf)`.
  2. `cfFingerprint = murmur2(buf with bytes 0x09, 0x0A, 0x0D, 0x20 removed, seed = 1)`, as a 32-bit unsigned value.
  3. The metadata file is unzipped with `fflate` (filtered to just these names): `fabric.mod.json`, `quilt.mod.json`, `META-INF/neoforge.mods.toml`, `META-INF/mods.toml`. It yields `{ modId, displayName, version, loader }`.
- Results stream back to the UI one jar at a time and drive the scan grid (§6.3).

### 3.3 Detect current loader and Minecraft version

- **Loader:** the majority loader across all jars' metadata files. A Quilt folder also accepts Fabric mods.
- **Minecraft version:** the majority version among the `game_versions` of each jar's *identified* Modrinth version. Metadata version ranges are only a fallback.
- If the folder is mixed (less than 80% agreement), the app shows a warning chip. The user can override both values in the toolbar.
- The target version defaults to the current version. The version menu is filled from Modrinth `GET /v2/tag/game_version` and shows releases only, with a toggle to include snapshots.

### 3.4 Look up updates (bulk requests)

**Modrinth** (direct, no key), about 3 requests total:
1. `POST /v2/version_files` with `{ hashes, algorithm: "sha1" }` returns a map of hash → current version. This identifies each jar.
2. `POST /v2/version_files/update` with `{ hashes, algorithm: "sha1", loaders, game_versions: [target], version_types }` returns a map of hash → newest compatible version. `version_types` is `["release"]` by default, or `["release","beta","alpha"]` when the toggle is on. Server-side filtering was verified on 2026-10-11.
3. `GET /v2/projects?ids=[…]` returns titles, icons and slugs for the table.

**CurseForge** (through `/api/cf`), about 3 requests total:
1. `POST /v1/fingerprints/432` with `{ fingerprints }` returns exact matches, giving each jar's mod ID and current file.
2. `POST /v1/mods` with `{ modIds }` returns each mod's `latestFilesIndexes` (newest files by game version and loader) and `allowModDistribution`.
3. `POST /v1/mods/files` with `{ fileIds }` returns the details of the chosen target files: `downloadUrl` and SHA-1 hashes.

To choose a CurseForge target, filter `latestFilesIndexes` by `gameVersion === target` and `modLoader` (Forge 1, Fabric 4, Quilt 5, NeoForge 6), and by `releaseType === 1` (release) unless the beta/alpha toggle is on (2 = beta, 3 = alpha). Then take the highest `fileId`.

Both sources run in parallel. Each source module implements:

```ts
interface ModSource {
  id: 'modrinth' | 'curseforge';
  // once per folder: which jars this source knows (a jar absent from the map = not identified)
  identify(jars: ScannedJar[]): Promise<Map<JarId, { project: ProjectInfo; current: BuildRef }>>;
  // once per target: newest compatible build for each identified jar (null = none)
  latest(identified: Map<JarId, Identified>, target: Target): Promise<Map<JarId, BuildRef | null>>;
}
// Split so detection (§3.3) can use Modrinth's identification before a target exists,
// and changing the target re-runs only `latest`.
```

### 3.5 Resolve status (`sources/resolve`, pure function)

For each jar:

| Condition | Status |
|---|---|
| Modrinth identified it and has a compatible newer build | **Update** (Modrinth) |
| The newest compatible build (Modrinth, or CurseForge if Modrinth didn't identify it) equals the current one | **Current** |
| Modrinth identified it but has no compatible build, and CurseForge has one | **Update** (CurseForge) |
| Modrinth didn't identify it and CurseForge has a compatible newer build | **Update** (CurseForge) |
| Identified somewhere, but no compatible build on either site | **Not ported** |
| Neither site identified it | **Unknown** |

- **Newer:** a different build published later. During a migration, a current jar that doesn't list the target version is updated to any different compatible build, even an older one (multi-branch mods and downgrades).
- **Release channel:** stable releases only by default. A toolbar toggle adds beta and alpha builds, which then get a badge.
- **Duplicates:** two jars with the same `project` are flagged **Duplicate**, and the user picks which one to keep.
- **Dependencies:** for Modrinth targets, any `dependency_type: "required"` project that isn't in the folder (or isn't updated alongside) shows a warning on the row: "requires Fabric API".

### 3.6 Update (`update/`)

- Downloads run 6 at a time.
- **Sources:** Modrinth files are fetched only from `https://cdn.modrinth.com/`. CurseForge files are fetched only through `/api/cf/download` (§4).
- **Verification before anything touches the folder:** each download must match the expected size and hash. Modrinth files are checked with **SHA-512**. CurseForge files are checked with **SHA-1**, because CurseForge provides only SHA-1 and MD5.
- **Swap order per mod** (old jar survives any single failure):
  1. Download and verify the new jar in memory.
  2. Copy the old jar to `.modsync-backup/<timestamp>/`.
  3. Write the new jar under its upstream filename.
  4. Remove the old jar (skipped if the filename didn't change).
- **Migration:** mods that are Not ported are **moved to the backup folder by default**, so the game doesn't crash. A checkbox ("Disable mods that aren't ported") controls this.
- **Backup folder:** `mods/.modsync-backup/2026-10-11T21-04-33/` uses ISO 8601 with `-` in place of `:` because Windows doesn't allow colons in names. Fabric, Quilt and modern Forge/NeoForge don't load jars from subfolders. Legacy Forge's `mods/<mcversion>/` convention can't collide with a dot-prefixed name.
- **Manifest:** `manifest.json` in each backup folder:

```json
{
  "app": "modsync",
  "created": "2026-10-11T21:04:33.120Z",
  "from": { "minecraft": "1.21.1", "loader": "fabric" },
  "to":   { "minecraft": "1.21.4", "loader": "fabric" },
  "changes": [
    { "action": "updated",  "old": "sodium-fabric-0.6.0+mc1.21.1.jar", "new": "sodium-fabric-0.6.5+mc1.21.4.jar", "source": "modrinth" },
    { "action": "disabled", "old": "continuity-3.0.0+1.21.jar", "new": null, "source": null }
  ]
}
```

- **Restore Previous Versions** reads the newest manifest, deletes each `new` file, and moves each `old` file back. It works after a page reload too, because it re-reads the manifest from disk.
- **Fallback browsers:** the app builds `mods-updated-<timestamp>.zip`, containing the complete updated folder plus `CHANGES.txt`. It's streamed with `fflate`, and the UI tells the user to replace their `mods` folder with it.

---

## 4. Edge Function: `api/cf/[...path].ts`

`runtime: 'edge'`. It reads `CF_API_KEY` from the Vercel environment variables (never exposed to the client). It is **not** a general proxy: it exposes four fixed operations and rebuilds every upstream request from validated values.

| Route | Upstream call | Validated input |
|---|---|---|
| `POST /api/cf/fingerprints` | `POST v1/fingerprints/432` | `{ fingerprints: uint32[] }`, 1–1,000 items |
| `POST /api/cf/mods` | `POST v1/mods` | `{ modIds: positive int[] }`, 1–1,000 items |
| `POST /api/cf/files` | `POST v1/mods/files` | `{ fileIds: positive int[] }`, 1–1,000 items |
| `GET /api/cf/download?fileId=N` | `POST v1/mods/files`, then a stream from the CDN | `fileId`: a positive integer |
| `GET /api/cf/status` | none | none; returns `{ enabled: boolean }` |

**Request checks (all routes).** A failed check returns a generic JSON error with no details.
- The method and path must match the table above exactly; anything else returns 404.
- `Content-Type: application/json` is required on POSTs, and the body may be at most 64 KB. Otherwise the response is 415 or 413.
- The body must match the input type above exactly: integers only, no extra keys. Otherwise the response is 400. The upstream body is **re-serialized from the parsed values**; the raw client body is never forwarded.
- **Origin check:**
  - The `Origin` (or `Sec-Fetch-Site: same-origin`) must match the production origin or this project's preview URLs. Otherwise the response is 403.
  - This stops other websites from using the proxy through visitors' browsers. Scripts can fake these headers, so the real protection against scripts is the rate limit.
- **No client headers are forwarded.** Upstream requests carry only `x-api-key`, `content-type`, `accept` and a fixed `user-agent`.
- Upstream calls time out after 10 s (`AbortSignal.timeout`) and return 504.

**Response handling.**
- Only the upstream status and JSON body are passed back. Upstream headers are dropped.
- Responses are always sent with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- Errors are generic codes (`{ "error": "upstream_unavailable" }`), never stack traces or upstream messages.
- Nothing from a request or response body is logged: no fingerprints, no IDs. Logs record only route, status and duration.

**Download relay (`/api/cf/download`).** This route is required, because CurseForge's CDN doesn't send CORS headers.
1. Look up the file by `fileId` on the CurseForge API. If its `downloadUrl` is null (the author disallows third-party downloads), return 403 and send nothing.
2. **SSRF guard:** the URL comes only from the CurseForge API, never from the client. It must be `https:` on `mediafilez.forgecdn.net` or `edge.forgecdn.net`.
3. Fetch with `redirect: 'manual'`. Follow at most 2 redirects, and only to those same hosts. `edge.forgecdn.net` redirects to `mediafilez` (verified).
4. Stream the body through. Streaming isn't subject to the 4.5 MB limit, and the stream may run up to 300 s. Abort if it passes 256 MB or the upstream `Content-Length`.
5. Response headers:
   - `Content-Type: application/java-archive`.
   - `Content-Disposition: attachment` with a sanitized filename.
   - `X-Content-Type-Options: nosniff`.
   - `Cache-Control: public, max-age=31536000, s-maxage=86400, immutable` only when the upstream Content-Length is known, otherwise `no-store`. File IDs are immutable, but an author's withdrawal must stop the relay within a day, and a body of unknown length isn't cached.
6. The browser still verifies the SHA-1 (§3.6), so a tampered or truncated stream is never written.

**Abuse and cost controls.**
- **Rate limit:** the single Hobby-plan WAF rate-limit rule covers path prefix `/api/cf/`: **120 requests per 60 s per IP**, fixed window, returning 429. A scan uses 3 requests, and an update uses 1 per CurseForge mod. Counters are per region, which is acceptable at this scale.
- **Usage alerts:** Vercel usage notifications are on for function invocations and data transfer. The Hobby plan stops at its limits instead of billing.
- **CurseForge rules:** files whose author disallows distribution are never relayed (step 1).

---

## 5. Error handling

The guiding rule is that the user's folder is always left in a working state.

| Situation | Behavior |
|---|---|
| Jar not found on either site | Status **Unknown**. Not selectable, left untouched. |
| Download fails or the hash doesn't match | Row shows **Failed** with **Retry**. The old jar stays in place, because nothing is written before verification. |
| CurseForge disabled, down, or returning 5xx | Quiet banner: "CurseForge unavailable, showing Modrinth only." Everything else works. |
| CurseForge author disallows third-party downloads (`downloadUrl: null`) | Row can't be selected and shows an **Open on CurseForge** link. |
| HTTP 429 from either API | Wait for `Retry-After` (or 2 s, 4 s, 8 s), up to 3 attempts, then show a row or banner error. |
| Mixed loader or Minecraft versions | Majority is picked, a warning chip is shown, and the toolbar allows an override. |
| Duplicate mod | Row is flagged **Duplicate**; the user chooses which to keep. |
| Folder permission denied or revoked | Inline prompt with a **Grant Access** button that calls `requestPermission`. No crash. |
| Tab closed during an update | A `beforeunload` warning while the app is in the `updating` state. |
| A jar can't be unzipped or has no metadata | Still hashed and looked up; the name falls back to the filename. |
| Browser has no Web Worker or SubtleCrypto support | Full-page message: "This browser isn't supported," with a list of supported browsers. |

All error copy says what happened and what to do next, following the Vercel Web Interface Guidelines.

---

## 6. UI and visual design

### 6.1 Direction

Chosen from mockups (`.superpowers/brainstorm/…/visual-hybrid.html`, `scan-animation-v3.html`): **"Precision dark" with Minecraft touches used sparingly.**

- **Purpose:** a quick tool used a few times a month. Point it at a folder, update, leave.
- **Audience:** Minecraft players, often non-technical. They need to see how many mods need updating, how many aren't ported, and what the button will do.
- **Tone:** practical, dense, quiet, with personality only at key moments.
- **Memorable detail:** the block-grid scan (§6.3).
- **Avoid:** purple or blue gradients, frosted glass, decorative blobs, emoji icons, centered marketing hero sections, cards nested in cards, feature lists that describe the controls.

### 6.2 Tokens

```css
--bg:#0a0a0a; --bg-2:#111111; --line:#1f1f1f; --line-2:#2a2a2a;
--fg:#ededed; --fg-2:#a1a1a1; --fg-3:#6b6b6b;
--grass:#6fbf4a; --dirt:#8b5a2b; --amber:#e0a83a; --stone:#464646;
--ease-out: cubic-bezier(.22,1,.36,1);
--ease-pop: cubic-bezier(.34,1.36,.64,1);
```

- **Type:** Geist for the UI, Geist Mono for versions, paths and filenames. Silkscreen is used **only** for the wordmark and the scan counter.
- **Numbers:** `font-variant-numeric: tabular-nums` everywhere.
- **Theme:** dark only in v1, with `color-scheme: dark` and `<meta name="theme-color" content="#0a0a0a">`.

### 6.3 Screens

1. **Idle:** the tool is the first screen. Left side: the heading "Update your Minecraft mods", one sentence, **Choose Mods Folder** (primary, grass green), **Drop .jar Files** (secondary), and the line "Your jars never leave this computer. Only file fingerprints are sent." Right side: a drop zone with a faint 16 px grid.
2. **Scanning:**
   - The toolbar shows the folder path, loader menu, and current → target Minecraft version menus.
   - The scan grid shows one block per jar, 21 columns, wrapping.
   - Each block passes through these states:
     - **queued:** dark.
     - **hashing:** a sweep of light, 1,150 ms linear loop.
     - **hashed:** grey stone grows from scale .82 to 1 with `--ease-out` over 520 ms. The sweep keeps moving while it fades out over 280 ms, then stops. This avoids the snap-back flicker.
     - **result:** the status color pops in from scale .6 with `--ease-pop` over 680 ms. All results arrive together and are revealed as a diagonal wave with a 40 ms delay per diagonal step.
   - A pixel-font counter (`SCANNED 31/42`) and a status line (`aria-live="polite"`) that cross-fades between phases.
3. **Review:**
   - About 2.1 s after the wave, the grid fades and shrinks (480 ms and 640 ms) into a **summary strip**: a mini-grid of 6 px bars, followed by the tabs **All / Updates / Not ported / Current / Unknown**, each with a count. Tabs are synced to the URL (`?tab=updates`).
   - Table rows show a checkbox, mod icon, name, `old → new` version, source, status, and a changelog link.
   - Rows fade and rise in with a 90 ms stagger.
   - The list is virtualized with `virtua` above 50 rows.
   - The primary button reads **Update N Mods**, and the footer shows the backup path.
4. **Updating:** each row shows progress, and blocks in the summary strip turn solid as each mod completes. The primary button becomes **Updating…** and is disabled.
5. **Done:**
   - A summary ("9 updated · 4 disabled").
   - **Restore Previous Versions**.
   - After a migration, a note to install the matching loader for the new Minecraft version.
   - In fallback browsers, **Download Updated Folder (.zip)**.

### 6.4 Motion rules

- Only `transform` and `opacity` are animated. Nothing animates layout properties or colors, and `transition: all` is never used.
- `will-change: transform, opacity` is set on the three block layers.
- Under `prefers-reduced-motion: reduce`: no sweep, no wave stagger, no scaling, only 150 ms opacity fades.
- Animations are interruptible: Cancel, or changing the target version (which triggers a rescan), resets cleanly through a run-ID guard.

### 6.5 Interface guideline compliance (Vercel Web Interface Guidelines)

- Visible `:focus-visible` rings in grass green on every control.
- Real `<button>` and `<a>` elements; `aria-label` on icon-only buttons.
- Labelled `<select>` menus with an explicit dark `background-color`.
- `…` in loading copy, Title Case button labels, `Intl.NumberFormat` and `Intl.DateTimeFormat` for numbers and dates, `translate="no"` on mod names and filenames.
- Mod icons get explicit `width` and `height` and `loading="lazy"`.
- Long names truncate with `min-width: 0`.
- `touch-action: manipulation`, and no zoom blocking.
- Destructive actions (disabling mods during a migration) are covered by a reversible undo through Restore.

---

## 7. Project layout

```
mc-mod-updater/
  api/cf/[...path].ts          Edge Function proxy
  src/
    brand.ts                   name, URLs
    state/store.ts             useReducer state machine + context
    scan/pool.ts               worker pool, streaming results
    scan/worker.ts             per-jar: read, sha1, murmur2, metadata
    scan/murmur2.ts            CurseForge fingerprint
    scan/metadata.ts           fabric/quilt/forge/neoforge parsers
    sources/types.ts           ModSource, ScannedJar, Target, SourceResult
    sources/modrinth.ts
    sources/curseforge.ts
    sources/resolve.ts         pure status resolution (§3.5)
    files/index.ts             FolderAccess interface + feature detection
    files/fs-access.ts         Chromium read/write implementation
    files/fallback.ts          read-only + zip output
    update/updater.ts          download pool, verify, swap
    update/backup.ts           backup folder, manifest, restore
    net/http.ts                fetch with 429 backoff
    ui/…                       Idle, Toolbar, ScanGrid, SummaryStrip, ModTable, UpdateBar, Done, Banner
    styles/tokens.css
  tests/fixtures/jars/         tiny synthetic jars per loader + one corrupt jar
  tests/fixtures/api/          recorded Modrinth/CurseForge responses
  e2e/                         Playwright specs
  .gitignore                   includes .superpowers/
```

---

## 8. Testing

- **Unit tests (Vitest):**
  - `murmur2`: matches known fingerprints of real jars, recorded from CurseForge.
  - `metadata`: one fixture jar per loader, plus a corrupt jar.
  - `resolve`: every row of the §3.5 table, release-channel filtering, duplicates, missing required dependencies.
  - `http`: 429 backoff schedule.
  - `backup`: manifest round-trip and restore.
- **Source tests:** `modrinth.ts` and `curseforge.ts` run against recorded responses through MSW. No live network in CI.
- **Edge Function tests:** key injected, non-allowlisted routes return 404, foreign origins return 403, oversized bodies are rejected, the key is never echoed in a response, and `status` reports `enabled: false` when the key is missing.
- **Update safety tests:** a fault-injecting `FolderAccess` fails each swap step (1 through 4) in turn. The old jar survives every time, and Restore returns the folder to its original file set.
- **End-to-end tests (Playwright, Chromium):** a fixture mods folder with mocked APIs goes through scan → review → update → restore. This runs again with `reducedMotion: 'reduce'`, and once more through the fallback path, checking the zip contents.
- **Before launch:** a manual run against the live APIs with a real 40+ mod Fabric folder, checking that results appear in under 3 s and that a 1.21.1 → 1.21.4 migration works.

---

## 9. Risks to verify early (first implementation tasks)

1. ~~**Browser downloads from the CurseForge CDN.**~~ Verified 2026-10-11: no CORS headers, so the download relay (§4) is required. Vercel Hobby includes about 100 GB/month of bandwidth, so the relay should be watched.
2. ~~**Browser downloads from the Modrinth CDN.**~~ Verified 2026-10-11: `cdn.modrinth.com` sends `Access-Control-Allow-Origin: *`.
3. ~~**Modrinth `version_files/update` release-channel filter.**~~ Verified 2026-10-11: `version_types` filters server-side.
4. **Vercel Firewall rate limiting on the current plan:** if it's unavailable, use `@upstash/ratelimit` with a free Upstash Redis instance.
5. **CurseForge API key approval:** v1 ships Modrinth-only until the key arrives, with `CF_ENABLED` false.
