# modsync (Minecraft Mod Updater) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A public static web app that scans a Minecraft `mods` folder in the browser, finds newer builds on Modrinth and CurseForge, and swaps them in with reversible backups. It can also migrate the folder to a newer Minecraft version.

**Architecture:** All heavy work runs in the browser: a Web Worker pool hashes jars, source modules make bulk API lookups, a pure resolver assigns statuses, and an updater verifies downloads and then swaps files through a `FolderAccess` abstraction (File System Access API, or a read-only fallback that outputs a zip). The only server code is one Vercel Edge Function that injects the CurseForge API key and relays CurseForge downloads. Modrinth ships first (Milestones 1–3). CurseForge is added behind `CF_ENABLED` (Milestone 4).

**Tech Stack:** Vite + React + TypeScript (strict), CSS Modules + CSS custom properties, `fflate`, `virtua`, `smol-toml`, `@fontsource/geist`, `@fontsource/geist-mono`, `@fontsource/silkscreen`. Tests: Vitest, MSW, Playwright (Chromium). Hosting: Vercel (Hobby). Tooling on this machine: Node 24, npm 11, git 2.53, Vercel CLI 63.

**Spec:** `docs/superpowers/specs/2026-10-11-mod-updater-design.md`. Section references (§) point there. Read the spec before starting any task.

**Visual reference:** `.superpowers/brainstorm/669-1791763615/content/scan-animation-v3.html` (scan grid, strip, table, exact transitions) and `visual-hybrid.html` (idle and review layout). The UI tasks port these. Copy their CSS values rather than inventing new ones.

## Global Constraints

- Runtime dependencies are exactly: `react`, `react-dom`, `fflate`, `virtua`, `smol-toml`, `@fontsource/geist`, `@fontsource/geist-mono`, `@fontsource/silkscreen`. Anything else is a devDependency.
- Mod jars never leave the user's computer. The only things sent over the network are SHA-1 hashes, CurseForge fingerprints, project/mod/file IDs, and download requests.
- Modrinth files are downloaded only from `https://cdn.modrinth.com/`. CurseForge files are downloaded only through `/api/cf/download?fileId=N`.
- Nothing is written to the folder before the download's size and hash have been verified (SHA-512 for Modrinth, SHA-1 for CurseForge).
- Backup folder: `mods/.modsync-backup/<YYYY-MM-DDTHH-mm-ss>/` (UTC, `:` replaced with `-`), containing `manifest.json` in the §3.6 shape with `"app": "modsync"`.
- The app name comes only from `src/brand.ts` (`APP_NAME = 'modsync'`, `APP_ORIGIN = 'https://mc-mod-updater.vercel.app'`).
- Only `transform` and `opacity` are animated. No `transition: all`. Under `prefers-reduced-motion: reduce`, only 150 ms opacity fades.
- Dark theme only: `color-scheme: dark`, `<meta name="theme-color" content="#0a0a0a">`. Tokens are exactly as in §6.2.
- Fonts: Geist for UI, Geist Mono for versions, paths and filenames, Silkscreen **only** for the wordmark and the scan counter. `font-variant-numeric: tabular-nums` globally.
- Copy rules: Title Case button labels, `…` (U+2026) in loading copy, `Intl.NumberFormat`/`Intl.DateTimeFormat` for numbers and dates, `translate="no"` on mod names and filenames.
- Every control has a grass-green `:focus-visible` ring. Use real `<button>`/`<a>` elements, `aria-label` on icon-only buttons, and labelled `<select>` elements with an explicit dark `background-color`.
- Layout renders cleanly at 375 px wide (no horizontal scroll). The folder workflow targets desktop.
- No accounts, database, analytics or tracking.
- The CurseForge code path runs only when `GET /api/cf/status` returns `{ enabled: true }`. Any failure there means it's disabled.
- Commit after every task. Conventional-commit prefixes (`feat:`, `test:`, `chore:`, `docs:`).

## Review Focus

Failure modes the spec implies but doesn't spell out, most likely first. Each one is pinned by a test in the task named.

1. **Downgrade offered as an "update".** The user runs a beta while the channel is "release", or CurseForge's index lags behind the installed file, so the "latest" build is older than the installed one. Expected: the row shows **Current** and never offers the older build. *(Task 8, `isNewer` tests)*
2. **Wrong folder picked** (e.g. `.minecraft` itself, or an empty folder). Expected: a clear message, "No .jar files in this folder…", and a way to choose again. No empty grid, no crash. *(Task 13 reducer test, Task 14 e2e)*
3. **Launcher-disabled and odd-case jars.** Prism/MultiMC disable mods by renaming them to `*.jar.disabled`, and some files are `*.JAR`. Expected: `.disabled` files are ignored, and `.JAR` files are scanned. *(Task 9, `isModJarName`)*
4. **Tab closed or browser crash partway through an update.** Expected: after a reload, Restore still returns the folder to its original file set, because the manifest is written incrementally before each swap writes anything. *(Task 11, partial-run test)*
5. **Upstream filename already exists as a different jar** (the user already has the new version as a stray copy). Expected: that row fails with `name_conflict`, and no unrelated jar is overwritten. *(Task 11, collision test)*

---

## Shared contract: `src/sources/types.ts`

Created in Task 1. Every later task uses these names. This file is the contract, so it's given in full:

```ts
export type Loader = 'fabric' | 'quilt' | 'forge' | 'neoforge';
export type SourceId = 'modrinth' | 'curseforge';
export type JarId = string; // the jar's file name; unique among a folder's top-level files
export type Channel = 'release' | 'all'; // 'all' = release + beta + alpha

export interface JarMetadata { modId: string; displayName: string; version: string; loader: Loader; mcRange: string | null }
export interface ScannedJar { id: JarId; fileName: string; size: number; sha1: string; cfFingerprint: number; meta: JarMetadata | null }
export interface Env { minecraft: string; loader: Loader }
export interface DetectedEnv extends Env { mixed: boolean }
export interface Target extends Env { channel: Channel }
export interface GameVersion { version: string; type: 'release' | 'snapshot' | 'alpha' | 'beta'; date: string; major: boolean }

export interface ProjectInfo { source: SourceId; id: string; slug: string; title: string; iconUrl: string | null; pageUrl: string }
export interface FileHash { algo: 'sha512' | 'sha1'; value: string } // lowercase hex
export interface Dependency { projectId: string; title: string }
export interface BuildRef {
  source: SourceId; id: string; versionNumber: string; fileName: string;
  downloadUrl: string | null;            // null = author disallows third-party downloads (CurseForge)
  size: number; hash: FileHash; gameVersions: string[];
  releaseType: 'release' | 'beta' | 'alpha';
  published: string;                     // ISO 8601
  changelogUrl: string;
  requires: Dependency[];                // required dependencies (Modrinth latest builds only; else [])
}
export interface Identified { project: ProjectInfo; current: BuildRef }
export interface ModSource {
  id: SourceId;
  identify(jars: ScannedJar[]): Promise<Map<JarId, Identified>>;
  latest(identified: Map<JarId, Identified>, target: Target): Promise<Map<JarId, BuildRef | null>>;
}

export type Status = 'update' | 'current' | 'not_ported' | 'unknown';
export interface ResolvedMod {
  jar: ScannedJar; status: Status; source: SourceId | null;
  project: ProjectInfo | null; current: BuildRef | null; latest: BuildRef | null;
  prerelease: boolean;      // latest !== null && latest.releaseType !== 'release'
  duplicate: boolean;
  duplicateKey: string | null;
  missingDeps: Dependency[];
}
```

## File map

```
api/cf/[...path].ts            Edge entry: config + createCfHandler(env)            (T20)
api/_lib/cf-proxy.ts           routes, validation, origin check, upstream calls     (T20)
api/_lib/cf-download.ts        download relay + SSRF guard                          (T21)
src/brand.ts                   APP_NAME, APP_ORIGIN                                  (T1)
src/main.tsx, src/App.tsx      root, screen switch by phase                          (T1, T14)
src/styles/tokens.css          §6.2 tokens, fonts, focus ring, base                  (T1)
src/sources/types.ts           shared contract                                       (T1)
src/net/http.ts                fetch with 429 backoff                                (T2)
src/scan/murmur2.ts            CurseForge fingerprint                                (T3)
src/scan/metadata.ts           loader metadata parsers                               (T4)
src/scan/scan-jar.ts           one jar → ScannedJar                                  (T5)
src/scan/worker.ts, pool.ts    worker wrapper, pool                                  (T5)
src/sources/modrinth.ts        Modrinth ModSource + game versions                    (T6)
src/sources/detect.ts          loader / MC version detection                         (T7)
src/sources/resolve.ts         pure status resolution                                (T8)
src/sources/curseforge.ts      CurseForge ModSource + status                         (T22)
src/files/index.ts             FolderAccess, feature detection, pick/drop            (T9)
src/files/fs-access.ts         Chromium read/write folder                            (T9)
src/files/fallback.ts          read-only folder + updated zip                        (T9, T12)
src/update/backup.ts           backup session, manifest, restore                     (T10)
src/update/updater.ts          download, verify, swap                                (T11)
src/state/store.ts             reducer, actions, selectors                           (T13)
src/state/pipeline.ts          identify → lookup → resolve                           (T13)
src/state/controller.tsx       React context + useModsync() wiring services          (T13)
src/ui/*.tsx + *.module.css    Idle, Unsupported, Banner, Toolbar, ScanGrid,
                               SummaryStrip, ModTable, ModRow, UpdateBar, Done,
                               GrantAccess; format.ts, wave.ts, tab-url.ts          (T14–T18)
tests/fixtures/jars.ts         in-memory synthetic jar builder                       (T4)
tests/fixtures/api/modrinth/   recorded Modrinth JSON                                (T6)
tests/fixtures/api/curseforge/ CurseForge JSON (hand-built from docs → re-recorded)  (T22)
tests/support/memory-folder.ts in-memory FolderAccess with fault injection           (T9)
tests/support/msw.ts           MSW server setup for Vitest                           (T6)
scripts/record-modrinth.ts     fixture recorder                                      (T6)
e2e/                           Playwright specs + OPFS/mocks support                 (T14–T19, T22)
```

---

# Milestone 1: Core engine

### Task 1: Scaffold, shared contract, tokens

**Files:**
- Create: the Vite React-TS project in the repo root, `src/brand.ts`, `src/sources/types.ts` (contract above), `src/styles/tokens.css`, `.gitignore`, `vitest.config.ts`
- Modify: `index.html`, `src/main.tsx`, `src/App.tsx`
- Test: `src/brand.test.ts`

**Interfaces:**
- Produces: `APP_NAME`, `APP_ORIGIN` from `src/brand.ts`, all types in `src/sources/types.ts`, and the CSS tokens.

- [ ] **Step 1: Initialize the repo.** Run `git init`, then scaffold with `npm create vite@latest . -- --template react-ts` (keep the existing `docs/` and `.superpowers/`). Install the runtime dependencies from Global Constraints, plus dev dependencies `vitest`, `msw`, `@playwright/test`, `tsx`, `murmurhash`. `.gitignore` adds `.superpowers/`, `.vercel`, `test-results/`, `playwright-report/`.
- [ ] **Step 2: Write the failing test** `src/brand.test.ts`: `expect(APP_NAME).toBe('modsync')` and `expect(APP_ORIGIN).toBe('https://mc-mod-updater.vercel.app')`.
- [ ] **Step 3: Run** `npx vitest run src/brand.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 4: Implement.** Create `src/brand.ts` and `src/sources/types.ts`. `tokens.css` holds the §6.2 tokens verbatim, plus `--block-current:#555555` (Current status color, from the mockup). Unknown uses `--dirt`. Also in `tokens.css`: `color-scheme: dark`, `body { background: var(--bg); color: var(--fg); font-family: 'Geist', system-ui; font-variant-numeric: tabular-nums; touch-action: manipulation }`, a `:focus-visible { outline: 2px solid var(--grass); outline-offset: 2px }` rule, and `@fontsource` imports for Geist 400/500/600, Geist Mono 400, Silkscreen 400. `index.html` gets `<meta name="theme-color" content="#0a0a0a">` and a title built from `APP_NAME`. `App.tsx` renders the wordmark (`APP_NAME`, uppercase, Silkscreen) only. `vitest.config.ts`: `environment: 'node'`, include `src/**/*.test.ts`, `api/**/*.test.ts`. tsconfig is `strict: true` and includes `api/`.
- [ ] **Step 5: Verify.** `npx vitest run` PASS, `npm run build` exits 0, and `npx tsc --noEmit -p .` is clean.
- [ ] **Step 6: Commit** `chore: scaffold vite react app with shared types and tokens`.

### Task 2: HTTP with 429 backoff

**Files:** Create `src/net/http.ts`. Test `src/net/http.test.ts`.

**Interfaces:**
- Produces:
  - `class HttpError extends Error { status: number; url: string }`
  - `interface RetryOpts { retries?: number; sleep?: (ms: number) => Promise<void>; fetch?: typeof fetch }`
  - `fetchWithRetry(url: string, init?: RequestInit, opts?: RetryOpts): Promise<Response>`
  - `fetchJson<T>(url: string, init?: RequestInit, opts?: RetryOpts): Promise<T>`

- [ ] **Step 1: Write failing tests**, with a stub `fetch` and a recording `sleep`:
  - `retries 429 with 2s/4s/8s then throws`: four 429s. `sleep` is called with `[2000, 4000, 8000]`, and it rejects with `HttpError` whose `status === 429`. Fetch is called 4 times.
  - `honors Retry-After seconds`: 429 with `Retry-After: 5`, then 200. `sleep` is called with `[5000]`.
  - `caps Retry-After at 30s`: `Retry-After: 600` gives `sleep` `[30000]`.
  - `non-429 errors are not retried`: a 500 rejects immediately with `HttpError` `status === 500`, after 1 fetch call.
  - `fetchJson parses body`: 200 `{"a":1}` gives `{a:1}`.
- [ ] **Step 2: Run** `npx vitest run src/net/http.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** One initial attempt, then up to `retries` (default 3) more, only on 429. The delay is `Retry-After` (integer seconds, or an HTTP date relative to now), capped at 30 000 ms, falling back to `2000 * 2^attempt`. Network `TypeError`s propagate unchanged.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: fetch helper with 429 backoff`.

### Task 3: CurseForge fingerprint

**Files:** Create `src/scan/murmur2.ts`. Test `src/scan/murmur2.test.ts`.

**Interfaces:** Produces `cfFingerprint(buf: Uint8Array): number`, an unsigned 32-bit value.

- [ ] **Step 1: Write failing tests:**
  - `matches reference MurmurHash2 on ASCII without whitespace`: for strings covering every tail length (`''`, `'a'`, `'ab'`, `'abc'`, `'abcd'`, `'abcdefghi'`, `'modsync-fingerprint'`), `cfFingerprint(utf8(s)) === murmurhash.v2(s, 1)` (the `murmurhash` devDependency is the reference).
  - `strips 0x09 0x0A 0x0D 0x20 before hashing`: `cfFingerprint(utf8('a b\tc\r\nd')) === cfFingerprint(utf8('abcd'))`.
  - `returns unsigned`: the result is `>= 0` and `<= 0xFFFFFFFF` for 100 random buffers.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** MurmurHash2 32-bit (`m = 0x5bd1e995`, `r = 24`, `seed = 1`, using `Math.imul`). The length used for the seed XOR is the **normalized** length (after removing the four whitespace bytes). Normalize into one preallocated `Uint8Array` in a single pass; don't use per-byte arrays, because jars can be 50 MB.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: curseforge murmur2 fingerprint`.

> Task 22 adds one more assertion here: a real jar's fingerprint recorded from the CurseForge API, once the key exists.

### Task 4: Jar metadata parsing

**Files:** Create `src/scan/metadata.ts` and `tests/fixtures/jars.ts`. Test `src/scan/metadata.test.ts`.

**Interfaces:**
- Produces:
  - `METADATA_FILES = ['fabric.mod.json', 'quilt.mod.json', 'META-INF/neoforge.mods.toml', 'META-INF/mods.toml', 'META-INF/MANIFEST.MF'] as const`
  - `readMetadataEntries(jar: Uint8Array): Record<string, Uint8Array>`: `fflate.unzipSync` with a `filter` limited to `METADATA_FILES`. Throws on a corrupt zip.
  - `parseMetadata(entries: Record<string, Uint8Array>): JarMetadata | null`
  - `tests/fixtures/jars.ts`: `makeJar(files: Record<string, string | Uint8Array>): Uint8Array` (via `fflate.zipSync`), plus ready-made `fabricJar`, `quiltJar`, `forgeJar`, `neoforgeJar`, `corruptJar` (seeded pseudo-random bytes) and `noMetaJar` (a zip with only `a.class`).

- [ ] **Step 1: Write failing tests** (one per loader, using the fixtures):
  - Fabric: `{"id":"sodium","name":"Sodium","version":"0.6.0+mc1.21.1","depends":{"minecraft":"~1.21.1"}}` gives `{ modId:'sodium', displayName:'Sodium', version:'0.6.0+mc1.21.1', loader:'fabric', mcRange:'~1.21.1' }`.
  - Quilt: `quilt.mod.json` `{"quilt_loader":{"id":"qsl","version":"9.0.0","metadata":{"name":"QSL"},"depends":[{"id":"minecraft","versions":">=1.21"}]}}` gives `loader:'quilt'`, `mcRange:'>=1.21'`.
  - A jar with **both** `fabric.mod.json` and `quilt.mod.json` gives `loader:'quilt'`.
  - NeoForge: `META-INF/neoforge.mods.toml` with `[[mods]] modId="ae2" displayName="Applied Energistics 2" version="19.0.0"` and `[[dependencies.ae2]] modId="minecraft" versionRange="[1.21.1,1.21.2)"` gives `loader:'neoforge'`, `mcRange:'[1.21.1,1.21.2)'`.
  - Forge: `META-INF/mods.toml` with `version="${file.jarVersion}"` and `MANIFEST.MF` containing `Implementation-Version: 47.1.0` gives `version:'47.1.0'`, `loader:'forge'`.
  - `noMetaJar` gives `null`. `readMetadataEntries(corruptJar)` throws.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Priority when several files exist: quilt > fabric > neoforge > forge. Missing `displayName` falls back to `modId`. A TOML or JSON parse error returns `null`, not a throw. Parse TOML with `smol-toml`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: parse fabric/quilt/forge/neoforge jar metadata`.

### Task 5: Scan a jar, worker pool

**Files:** Create `src/scan/scan-jar.ts`, `src/scan/worker.ts`, `src/scan/pool.ts`. Test `src/scan/scan-jar.test.ts`.

**Interfaces:**
- Consumes: `cfFingerprint` (T3), `readMetadataEntries`/`parseMetadata` (T4).
- Produces:
  - `scanJar(file: File): Promise<ScannedJar>`, with `id = fileName = file.name`.
  - `poolSize(hc?: number): number`, which clamps `hc ?? navigator.hardwareConcurrency` to [2, 8] (undefined gives 2).
  - `interface ScanCallbacks { onStart(id: JarId): void; onDone(jar: ScannedJar): void }`
  - `scanFiles(files: File[], cb: ScanCallbacks, signal: AbortSignal, size?: number): Promise<ScannedJar[]>`, which resolves in input order.
  - Worker protocol: `postMessage({ seq: number, file: File })` → `{ seq, ok: true, jar } | { seq, ok: false, message }`.

- [ ] **Step 1: Write failing tests:**
  - `scanJar(new File([fabricJar], 'sodium.jar'))`: `sha1` equals Node `createHash('sha1')` of the same bytes (hex, lowercase), `cfFingerprint` equals `cfFingerprint(fabricJar)`, `size === fabricJar.byteLength`, and `meta.modId === 'sodium'`.
  - `scanJar(corruptJar)`: resolves with `meta: null` and still has its `sha1`.
  - `poolSize(1) === 2`, `poolSize(4) === 4`, `poolSize(32) === 8`, `poolSize(undefined) === 2`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** `scanJar` reads `arrayBuffer()` once and computes SHA-1 with `crypto.subtle.digest`. The metadata read sits inside try/catch, so a failure gives `meta: null`. `worker.ts` calls `scanJar` and posts the result. `pool.ts` creates `size` workers with `new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })`, hands each idle worker the next file, and calls `onStart` when a file is dispatched and `onDone` when its result arrives. `signal` aborting terminates all workers and rejects with `AbortError`. A worker-side `ok:false` result is turned into a `ScannedJar` with `sha1: ''`, `cfFingerprint: 0`, `meta: null`; sources skip those, so they resolve as Unknown.
- [ ] **Step 4: Run.** Expected: PASS. (The pool is exercised end to end from T14 on.)
- [ ] **Step 5: Commit** `feat: jar scanning with worker pool`.

### Task 6: Modrinth source

**Files:** Create `src/sources/modrinth.ts`, `scripts/record-modrinth.ts`, `tests/fixtures/api/modrinth/*.json`, `tests/support/msw.ts`. Test `src/sources/modrinth.test.ts`.

**Interfaces:**
- Consumes: `fetchJson` (T2).
- Produces:
  - `MODRINTH_API = 'https://api.modrinth.com/v2'`
  - `createModrinthSource(opts?: { fetch?: typeof fetch }): ModSource`
  - `fetchGameVersions(opts?: { fetch?: typeof fetch }): Promise<GameVersion[]>`: `GET /tag/game_version`, mapping `version_type` → `type`. Order is preserved (newest first).
  - `modrinthLoaders(loader: Loader): string[]`: `quilt` gives `['quilt','fabric']`, anything else gives `[loader]`.

- [ ] **Step 1: Write the recorder** `scripts/record-modrinth.ts` (run with `npx tsx`). For each slug in `['sodium','lithium','fabric-api','iris','modmenu']`, it fetches `GET /project/{slug}/version?loaders=["fabric"]&game_versions=["1.21.1"]` and takes the **oldest** version's primary file SHA-1. With those hashes it records `version_files.json` (POST `/version_files`), `update_1.21.4_release.json` (POST `/version_files/update` with `loaders:["fabric"]`, `game_versions:["1.21.4"]`, `version_types:["release"]`), `projects.json`, a `deps_projects.json` for the required dependency IDs of the update results, and `game_versions.json`. It also writes `hashes.json` (slug → sha1). Run it once and commit the output.
- [ ] **Step 2: Write failing tests** using MSW handlers that serve the fixtures. Expected values are read **from the fixtures**, not hard-coded:
  - `identify` returns 5 entries keyed by JarId. For each one, `project.slug` matches, `project.title === projects[i].title`, `current.id === versionFiles[sha1].id`, `current.hash.algo === 'sha512'`, the primary file is chosen (`files.find(f => f.primary) ?? files[0]`), `pageUrl === 'https://modrinth.com/mod/' + slug`, and `changelogUrl === pageUrl + '/version/' + id`.
  - A jar whose hash isn't in `version_files`, or whose `sha1` is `''`, is absent from the map, and an empty `sha1` is never sent.
  - `latest(identified, {minecraft:'1.21.4', loader:'fabric', channel:'release'})` sends a body with `algorithm:'sha1'`, `loaders:['fabric']`, `game_versions:['1.21.4']`, `version_types:['release']` (asserted in the MSW handler). Every key maps to the update fixture's version or `null`. `requires` contains `{projectId, title}` for `dependency_type === 'required'` dependencies, with titles taken from `deps_projects.json`.
  - `channel:'all'` sends `version_types:['release','beta','alpha']`. `loader:'quilt'` sends `loaders:['quilt','fabric']`.
  - `chunks project lookups at 100 ids`: 250 identified jars with distinct project IDs (synthetic handler) produce exactly 3 `GET /projects` calls.
  - `fetchGameVersions` returns `game_versions.json` mapped, in the same order.
- [ ] **Step 3: Run.** Expected: FAIL.
- [ ] **Step 4: Implement.** `identify`: one POST `/version_files`, then `GET /projects?ids=<JSON array, URL-encoded>` in chunks of 100. `latest`: one POST `/version_files/update`, plus one chunked `GET /projects` for required-dependency IDs that aren't among the identified projects. The responses map hash → version, so map back to JarId through the sha1. `published = date_published`, `releaseType = version_type`.
- [ ] **Step 5: Run.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: modrinth source with recorded fixtures`.

### Task 7: Environment detection

**Files:** Create `src/sources/detect.ts`. Test `src/sources/detect.test.ts`.

**Interfaces:** Produces `detectEnvironment(jars: ScannedJar[], mr: Map<JarId, Identified>, versions: GameVersion[]): DetectedEnv`.

- [ ] **Step 1: Write failing tests** (build `ScannedJar`/`Identified` with a small local factory):
  - **Loader** is the majority of `meta.loader`. 10 fabric + 2 forge gives `fabric`, `mixed:false` when the version also agrees.
  - Fabric majority plus at least 1 quilt-only jar gives `quilt`. In agreement counting, quilt and fabric jars both count as agreeing with `quilt`.
  - **Minecraft:** among identified jars, the version contained in the most `current.gameVersions` lists wins. Ties go to the version that comes **first** in `versions` (newest). For example, jars all listing `['1.21','1.21.1']` give `1.21.1` when `versions` lists `1.21.1` before `1.21`.
  - Agreement below 0.8 on either the loader or the version gives `mixed:true`. 8/10 exactly gives `mixed:false`.
  - **Fallback:** with zero identified jars, pick the release from `versions` that appears literally in the most `meta.mcRange` strings. If none matches, use the newest `release`, with `mixed:true`.
  - With no metadata at all, the loader defaults to `'fabric'` with `mixed:true`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: detect loader and minecraft version`.

### Task 8: Status resolution

**Files:** Create `src/sources/resolve.ts`. Test `src/sources/resolve.test.ts`.

**Interfaces:**
- Produces:
  - `interface SourceData { identified: Map<JarId, Identified>; latest: Map<JarId, BuildRef | null> }`
  - `isNewer(latest: BuildRef, current: BuildRef): boolean`, which is `latest.id !== current.id && Date.parse(latest.published) > Date.parse(current.published)`
  - `resolve(jars: ScannedJar[], mr: SourceData, cf: SourceData | null): ResolvedMod[]`, in input order.

- [ ] **Step 1: Write failing tests.** One per §3.5 table row, plus:
  - MR identified with a newer build gives `update`, `source:'modrinth'`.
  - MR identified, latest is the same id, gives `current`, `source:'modrinth'`.
  - MR identified, MR latest `null`, CF identified and CF latest newer, gives `update`, `source:'curseforge'`.
  - MR not identified, CF identified and newer, gives `update` from CF. CF latest the same id gives `current` from CF.
  - Identified, but both latests are `null`, gives `not_ported` (the source is whichever identified it, MR preferred).
  - Neither identified gives `unknown`, with `source:null`, `project:null`.
  - **Review Focus 1:** `latest` has a different id but an **older** `published` than the current one gives `current` (both MR and CF cases).
  - `prerelease` is true when `latest.releaseType` is `'beta'`.
  - **Duplicates:** two jars with the same `source:project.id` both get `duplicate:true` and the same `duplicateKey`. Two unidentified jars with the same `meta.modId` get `duplicate:true` with key `meta:<modId>`. Non-duplicates get `duplicateKey:null`.
  - **missingDeps:** an MR update whose `latest.requires` has `{projectId:'P7WACHOE', title:'Fabric API'}` while no jar in the folder is identified as `P7WACHOE` gives `missingDeps` with that entry. If a jar in the folder is that project, it gives `[]`.
  - `cf === null` behaves as if CF identified nothing.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: resolve per-jar update status`.

---

# Milestone 2: Folder access and update safety

### Task 9: Folder access

**Files:** Create `src/files/index.ts`, `src/files/fs-access.ts`, `src/files/fallback.ts` (reader only), `tests/support/memory-folder.ts`. Test `src/files/files.test.ts`.

**Interfaces:**
- Produces (in `src/files/index.ts`):
  ```ts
  export type RelPath = string[];              // segments relative to the mods folder
  export class ReadOnlyFolderError extends Error {}
  export interface FolderAccess {
    readonly name: string;                     // e.g. 'mods'
    readonly writable: boolean;
    listJars(): Promise<File[]>;               // top level only, filtered by isModJarName
    read(path: RelPath): Promise<File | null>;
    write(path: RelPath, data: Blob): Promise<void>;   // creates parent dirs, overwrites
    remove(path: RelPath): Promise<void>;      // no-op if missing; recursive for dirs
    list(path: RelPath): Promise<{ name: string; kind: 'file' | 'directory' }[]>;  // [] if missing
    ensurePermission(): Promise<boolean>;      // query, then request; fallback always true
  }
  export function isModJarName(name: string): boolean;
  export function supportsFsAccess(): boolean;       // 'showDirectoryPicker' in window
  export function isSupportedBrowser(): boolean;     // Worker && crypto.subtle && Blob.prototype.arrayBuffer
  export function pickFolder(): Promise<FolderAccess | null>;   // null when the user cancels (AbortError)
  export function folderFromDrop(dt: DataTransfer): Promise<FolderAccess | null>;
  ```
  - `createFsAccessFolder(handle: FileSystemDirectoryHandle): FolderAccess` (in `fs-access.ts`, `writable: true`)
  - `createFallbackFolder(files: File[], name: string): FolderAccess` (in `fallback.ts`, `writable: false`. `read/write/remove/list` throw `ReadOnlyFolderError`.)
  - `createMemoryFolder(files: Record<string, string | Uint8Array>, opts?: { failOn?: (op: 'read' | 'write' | 'remove', path: RelPath) => boolean }): FolderAccess & { snapshot(): Record<string, Uint8Array> }`. Keys are `/`-joined paths. `failOn` returning true throws `new Error('injected')`.

- [ ] **Step 1: Write failing tests:**
  - **Review Focus 3:** `isModJarName('a.jar')` and `('B.JAR')` are true. `('a.jar.disabled')`, `('a.zip')`, `('.jar')` are false.
  - `createFallbackFolder`: given Files whose `webkitRelativePath` values are `mods/a.jar`, `mods/sub/b.jar`, `mods/.modsync-backup/x/c.jar`, `mods/d.jar.disabled`, `listJars()` returns only `a.jar`. Plain dropped Files (empty `webkitRelativePath`) are all top-level. `write` rejects with `ReadOnlyFolderError`.
  - Memory folder contract: `write(['x','y.jar'])` then `read` round-trips. `list([])` shows directory `x`. `remove(['x'])` removes recursively. `failOn` injects errors.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** `pickFolder` calls `showDirectoryPicker({ mode: 'readwrite', id: 'mods' })`. `folderFromDrop` takes the first item: `getAsFileSystemHandle()` returning a directory gives an fs-access folder. Otherwise the dropped Files (jars only) go to a fallback folder named `dropped files`. `fs-access.ts` writes with `createWritable()` and `write()`, then `close()`. It removes with `removeEntry(name, { recursive: true })` and ignores `NotFoundError`. `ensurePermission` calls `queryPermission({mode:'readwrite'})`, then `requestPermission`. (The fs-access implementation is verified from T14 on through OPFS.)
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: folder access abstraction with fs-access and fallback`.

### Task 10: Backup and restore

**Files:** Create `src/update/backup.ts`. Test `src/update/backup.test.ts`.

**Interfaces:**
- Consumes: `FolderAccess`, `RelPath` (T9).
- Produces:
  ```ts
  export const BACKUP_DIR = '.modsync-backup';
  export interface ManifestChange { action: 'updated' | 'disabled'; old: string; new: string | null; source: SourceId | null }
  export interface Manifest { app: 'modsync'; created: string; from: Env; to: Env; changes: ManifestChange[] }
  export function backupFolderName(d: Date): string;   // UTC, e.g. '2026-10-11T21-04-33'
  export interface BackupSession {
    readonly dir: RelPath;                              // [BACKUP_DIR, name]
    backupFile(fileName: string): Promise<void>;        // copy mods/<fileName> → dir/<fileName>
    record(change: ManifestChange): Promise<void>;      // append + rewrite dir/manifest.json
  }
  export function openBackup(folder: FolderAccess, from: Env, to: Env, now: Date): BackupSession;   // lazy: writes nothing until first call
  export function findLatestBackup(folder: FolderAccess): Promise<{ dir: RelPath; manifest: Manifest } | null>;
  export function restoreLatest(folder: FolderAccess): Promise<{ restored: number } | null>;
  ```

- [ ] **Step 1: Write failing tests** (memory folder):
  - `backupFolderName(new Date('2026-10-11T21:04:33.120Z')) === '2026-10-11T21-04-33'`.
  - Round-trip: `backupFile('a.jar')`, then `record({action:'updated', old:'a.jar', new:'a2.jar', source:'modrinth'})`. `manifest.json` parses to the §3.6 shape (`app:'modsync'`, `created` ISO, `from`, `to`, 1 change). The backup copy's bytes equal the original's.
  - `findLatestBackup` picks the lexicographically greatest folder name among `2026-10-01T…` and `2026-10-11T…`. It ignores folders with no or unparseable `manifest.json`.
  - `restoreLatest` after an `updated` change (folder now holds `a2.jar`): `a2.jar` is removed, `a.jar` is back with its original bytes, and the backup folder is removed. Returns `{restored:1}`.
  - Same-name update (`old === new`): restore overwrites the file with the backup bytes and doesn't remove it.
  - `disabled` change: the file is moved back.
  - Restore tolerates a `new` file that doesn't exist (crash before the write).
  - With no backups, `restoreLatest` returns `null`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: backup manifest and restore`.

### Task 11: Updater (download, verify, swap)

**Files:** Create `src/update/updater.ts`. Test `src/update/updater.test.ts`.

**Interfaces:**
- Consumes: `FolderAccess` (T9), `openBackup`/`BackupSession`/`ManifestChange` (T10), `fetchWithRetry` (T2).
- Produces:
  ```ts
  export interface UpdatePlan { from: Env; to: Env; updates: { jar: ScannedJar; build: BuildRef }[]; disable: ScannedJar[] }
  export type UpdateError = 'download_failed' | 'hash_mismatch' | 'name_conflict' | 'write_failed';
  export class UpdateFailure extends Error { error: UpdateError }
  export interface ModProgress { jarId: JarId; state: 'downloading' | 'done' | 'failed'; error?: UpdateError }
  export interface UpdateResult { session: BackupSession | null; changes: ManifestChange[]; failed: { jarId: JarId; error: UpdateError }[] }
  export interface UpdaterDeps { folder: FolderAccess; fetch?: typeof fetch; now?: () => Date; onProgress?: (p: ModProgress) => void; concurrency?: number }
  export function downloadUrlFor(build: BuildRef): string;    // throws on any URL outside the allowlist
  export function downloadVerified(build: BuildRef, fetch?: typeof fetch): Promise<Blob>;  // throws UpdateFailure
  export function runUpdate(plan: UpdatePlan, deps: UpdaterDeps, session?: BackupSession): Promise<UpdateResult>;
  ```

- [ ] **Step 1: Write failing tests** (memory folder, stub fetch serving bytes whose SHA-512/SHA-1 the test computes with Node `crypto`):
  - `downloadUrlFor`: `https://cdn.modrinth.com/data/x/a.jar` is OK. `http://cdn.modrinth.com/…`, `https://evil.com/a.jar` and `https://cdn.modrinth.com.evil.com/a.jar` throw. A CF build with `downloadUrl: '/api/cf/download?fileId=123'` is OK, and `'/api/cf/download?fileId=1&x=2'` throws. `downloadUrl: null` throws.
  - The happy path for 3 updates and 1 disable leaves the expected folder: new jars present, old jars absent, backup folder containing the 3 old jars and the disabled jar. The manifest has 4 changes. `onProgress` emits `downloading` → `done` per jar.
  - Size mismatch, or hash mismatch for a single jar: that row fails with `hash_mismatch`, its old jar is untouched, and the other rows succeed.
  - **Spec §8 fault injection:** for each of the steps (1) download throws, (2) backup write fails, (3) new-jar write fails, (4) old-jar remove fails, run a single-mod update with `failOn`. In each case the old jar still exists in `mods/` or in the backup, and `restoreLatest` brings the folder's top-level `.jar` set back to the original.
  - **Review Focus 4:** 3 updates where the third mod's new-jar write fails. Afterwards, `findLatestBackup().manifest.changes` contains entries for all mods that reached step 2. `restoreLatest` returns the top-level jar set to the original.
  - **Review Focus 5:** the upstream `fileName` equals another existing top-level jar that isn't the one being replaced. That row fails with `name_conflict`, and no file changes for that row.
  - `concurrency` defaults to 6: with 10 updates and a fetch that blocks, there are at most 6 fetches in flight.
  - Passing `session` from a previous result appends to the same backup folder (the Retry path).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Per update: `downloadVerified`, then `session.backupFile(old)`, then `session.record(change)`, then `folder.write([build.fileName], blob)`, then `folder.remove([old])` (skipped when the names match). Per disable: `backupFile`, `record({action:'disabled', new:null, source:null})`, `remove`. Downloads run with concurrency 6. File writes are serialized through one promise chain, so manifest rewrites never interleave. The name-conflict check runs against the folder's listing taken once at the start, plus the names written during the run.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: verified update swap with incremental backups`.

### Task 12: Fallback zip output

**Files:** Modify `src/files/fallback.ts`. Test `src/files/fallback.test.ts`.

**Interfaces:**
- Consumes: `downloadVerified`, `UpdatePlan`, `UpdateResult`, `ModProgress` (T11), `backupFolderName` (T10).
- Produces: `buildUpdatedZip(plan: UpdatePlan, files: File[], deps: { fetch?: typeof fetch; onProgress?: (p: ModProgress) => void; now?: () => Date }): Promise<{ zip: Blob; fileName: string; result: UpdateResult }>`. Here `result.session` is always `null`, and `fileName` is `mods-updated-<backupFolderName(now)>.zip`.

- [ ] **Step 1: Write failing tests:**
  - Zip entries are `{unchanged jars} ∪ {new jars} ∪ {CHANGES.txt}`, with no old jars of updated mods and no disabled jars. Each entry's bytes equal the source bytes (unzip with `fflate.unzipSync`).
  - `CHANGES.txt` has one line per change, `Updated sodium-0.6.0.jar → sodium-0.6.5.jar (Modrinth)` or `Disabled continuity-3.0.0.jar`, followed by a failure line per failed row, `Failed lithium-0.13.0.jar: hash mismatch (kept old version)`.
  - A failed download keeps the old jar in the zip.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** with `fflate.Zip` and `ZipPassThrough` entries (jars are already compressed). Collect chunks into a `Blob`. Downloads run with concurrency 6.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: build updated folder zip for fallback browsers`.

---

# Milestone 3: The app (Modrinth-only release)

### Task 13: State machine, pipeline, controller

**Files:** Create `src/state/store.ts`, `src/state/pipeline.ts`, `src/state/controller.tsx`. Test `src/state/store.test.ts`, `src/state/pipeline.test.ts`.

**Interfaces:**
- Consumes: everything from T5–T12.
- Produces (in `store.ts`):
  ```ts
  export type Phase = 'idle' | 'scanning' | 'review' | 'updating' | 'done';
  export type BlockState = 'queued' | 'hashing' | 'hashed';
  export type Tab = 'all' | 'updates' | 'not-ported' | 'current' | 'unknown';
  export interface State {
    phase: Phase; runId: number;
    folder: FolderAccess | null; emptyFolder: boolean;
    order: JarId[]; blocks: Record<JarId, BlockState>; jars: ScannedJar[];
    env: DetectedEnv | null; target: Target | null; versions: GameVersion[]; showSnapshots: boolean;
    mods: ResolvedMod[] | null;
    selected: Record<JarId, boolean>; disableNotPorted: boolean; keep: Record<string, JarId>;   // duplicateKey → kept jar
    progress: Record<JarId, ModProgress['state']>; failed: Record<JarId, UpdateError>;
    result: UpdateResult | null; zip: { blob: Blob; fileName: string } | null;
    cf: 'unknown' | 'enabled' | 'disabled' | 'failed'; needsPermission: boolean;
    hasBackup: boolean; restored: number | null; error: string | null;
  }
  export type Action =
    | { type: 'folderPicked'; folder: FolderAccess; files: File[] }               // runId++, phase scanning (idle + emptyFolder if no files)
    | { type: 'jarStarted'; runId: number; id: JarId }
    | { type: 'jarHashed'; runId: number; jar: ScannedJar }
    | { type: 'identified'; runId: number; env: DetectedEnv; versions: GameVersion[] } // target = { ...env, channel:'release' }
    | { type: 'resolved'; runId: number; mods: ResolvedMod[]; cf: State['cf']; hasBackup: boolean }
    | { type: 'targetChanged'; target: Target }                                  // runId++, phase scanning, mods null
    | { type: 'toggleSnapshots' } | { type: 'toggle'; id: JarId } | { type: 'setDisableNotPorted'; value: boolean }
    | { type: 'keep'; key: string; id: JarId }
    | { type: 'updateStarted' } | { type: 'progress'; p: ModProgress }
    | { type: 'updateFinished'; result: UpdateResult; zip?: { blob: Blob; fileName: string } }
    | { type: 'needsPermission'; value: boolean } | { type: 'restored'; count: number }
    | { type: 'cfStatus'; cf: State['cf'] } | { type: 'failed'; runId: number; message: string } | { type: 'reset' };
  export const initialState: State;
  export function reducer(s: State, a: Action): State;
  export function isMigration(s: State): boolean;               // target.minecraft !== env.minecraft
  export function selectUpdatePlan(s: State): UpdatePlan;
  export function selectCounts(s: State): Record<Tab, number>;
  export function filterByTab(mods: ResolvedMod[], tab: Tab): ResolvedMod[];
  ```
- Produces (in `pipeline.ts`):
  ```ts
  export interface Services { modrinth: ModSource; curseforge: ModSource | null }
  export interface Identification { mr: Map<JarId, Identified>; cf: Map<JarId, Identified> | null; cfFailed: boolean }
  export function identifyAll(jars: ScannedJar[], s: Services): Promise<Identification>;
  export function lookupAll(jars: ScannedJar[], ids: Identification, target: Target, s: Services): Promise<{ mods: ResolvedMod[]; cfFailed: boolean }>;
  ```
- Produces (in `controller.tsx`): `ModsyncProvider` and `useModsync(): { state: State; actions: { pick(): void; drop(dt: DataTransfer): void; pickFiles(files: File[], name: string): void; setTarget(t: Target): void; toggleSnapshots(): void; toggle(id: JarId): void; setDisableNotPorted(v: boolean): void; keep(key: string, id: JarId): void; update(): void; retry(id: JarId): void; restore(): void; grantAccess(): void; reset(): void } }`.

- [ ] **Step 1: Write failing reducer tests:**
  - **Run-ID guard:** after `folderPicked` (runId 1) and then `targetChanged` (runId 2), a `resolved` action with runId 1 leaves the state unchanged.
  - **Review Focus 2:** `folderPicked` with `files: []` gives `phase:'idle'`, `emptyFolder:true`.
  - `jarStarted`/`jarHashed` move `blocks[id]` from `queued` to `hashing` to `hashed`.
  - `resolved` sets `phase:'review'`. `selected` defaults to true for every `update` row whose `latest.downloadUrl !== null`, and is false or absent for the rest.
  - `targetChanged` keeps `jars` and `order`, sets every block to `hashed`, `mods:null`, `phase:'scanning'`.
  - `selectUpdatePlan`: includes selected updates. With `isMigration` and `disableNotPorted` (default true) it adds `not_ported` jars to `disable`. When not migrating, `not_ported` is never disabled. For a `duplicate` group with `keep[key] = X`, the other jars in the group go to `disable`. A duplicate group without a `keep` entry disables nothing.
  - `selectCounts` and `filterByTab` agree, and `all` equals `mods.length`.
- [ ] **Step 2: Write failing pipeline tests** with fake `ModSource`s:
  - `identifyAll` runs MR and CF in parallel. A CF throw gives `cf:null`, `cfFailed:true`, and MR results are still returned. `curseforge: null` gives `cf:null`, `cfFailed:false`.
  - `lookupAll` passes the target to both `latest` calls and returns `resolve(...)` output. A CF `latest` throw gives `cfFailed:true` with MR-only results.
- [ ] **Step 3: Run.** Expected: FAIL.
- [ ] **Step 4: Implement** `store.ts` and `pipeline.ts`. Then `controller.tsx`: `useReducer` plus context. Its async actions capture `runId` and dispatch tagged actions. `pick`/`drop`/`pickFiles` list the jars, dispatch `folderPicked`, then run `scanFiles` (dispatching `jarStarted`/`jarHashed`), `identifyAll`, `fetchGameVersions` (cached), `detectEnvironment` + `identified`, `lookupAll`, `findLatestBackup` (writable folders only), and `resolved`. `setTarget` re-runs only `lookupAll` with the cached `Identification`. `update` first calls `folder.ensurePermission()` (false dispatches `needsPermission`), then `runUpdate`, or `buildUpdatedZip` for read-only folders. `retry(id)` runs a one-item plan with the stored `result.session`. `restore` calls `restoreLatest`, dispatches `restored`, then re-scans. A `beforeunload` listener calls `preventDefault()` while `phase === 'updating'`. `services.curseforge` is `null` until T22. Errors from Modrinth dispatch `failed` with the message `Couldn't reach Modrinth. Check your connection and try again.`
- [ ] **Step 5: Run.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: app state machine and scan/lookup pipeline`.

### Task 14: App shell, Idle, Unsupported, Banner, Playwright setup

**Files:** Create `src/ui/Idle.tsx`, `src/ui/Unsupported.tsx`, `src/ui/Banner.tsx` (+ `.module.css` each), `playwright.config.ts`, `e2e/support/opfs.ts`, `e2e/support/mocks.ts`, `e2e/idle.spec.ts`. Modify `src/App.tsx`.

**Interfaces:**
- Consumes: `useModsync` (T13), `isSupportedBrowser` (T9), `makeJar` (T4).
- Produces:
  - `e2e/support/opfs.ts`: `installFolder(page, jars: Record<string, Uint8Array>)`, an init script that writes the jars into an OPFS directory `mods` and replaces `window.showDirectoryPicker` with an async function returning that handle; `readFolder(page): Promise<Record<string, string>>` (path → sha1), which recursively lists the OPFS `mods` paths.
  - `e2e/support/mocks.ts`: `mockModrinth(page, opts: { scenario: 'basic' | 'variety'; corruptDownload?: string })` returns `{ jars: Record<string, Uint8Array> }` to pass to `installFolder`. It routes `api.modrinth.com/**` and `cdn.modrinth.com/**` with responses built from synthetic jars (sha1/sha512 computed in Node), and routes `/api/cf/status` to `{enabled:false}`. `corruptDownload` names a jar whose download bytes are altered.
    - `basic` (7 jars, Fabric 1.21.1): 3 updates (one with `0.6.0 → 0.6.5`), 1 not ported for 1.21.4, 2 current, 1 unknown. One of the updates `requires` a project titled `Fabric API` that isn't in the folder.
    - `variety`: 7 Fabric + 3 Forge jars (mixed), two copies of one mod (duplicate), and one mod whose only newer build is `beta`.

- [ ] **Step 1: Write the failing e2e** `e2e/idle.spec.ts`:
  - The heading `Update your Minecraft mods` is visible. The buttons `Choose Mods Folder` and `Drop .jar Files` are visible. The text `Your jars never leave this computer. Only file fingerprints are sent.` is visible.
  - **Review Focus 2:** `installFolder(page, {})`, then clicking Choose Mods Folder shows `No .jar files in this folder. Choose the mods folder inside your Minecraft instance.` with the Choose Mods Folder button still available.
  - With `Worker` deleted in an init script, the page shows `This browser isn't supported` and the text `Use a current version of Chrome, Edge, Firefox or Safari.`
  - At a 375×812 viewport, `document.documentElement.scrollWidth <= 375`.
- [ ] **Step 2: Run** `npx playwright test e2e/idle.spec.ts`. Expected: FAIL. `playwright.config.ts`: a Chromium project, `webServer: { command: 'npm run build && npm run preview -- --port 4173', port: 4173 }`, `use.baseURL`.
- [ ] **Step 3: Implement.** `App` renders `Unsupported` when `!isSupportedBrowser()`, and otherwise a top bar (wordmark) plus a screen chosen by `phase`. Idle is a two-column layout per §6.3 (1). The secondary sentence reads `Pick your mods folder to see which mods have newer builds on Modrinth and CurseForge.` The right side is a drop zone with a faint 16 px grid background and the label `Drop your mods folder here`. `Drop .jar Files` opens a hidden `<input type="file" multiple accept=".jar">`. In browsers without `showDirectoryPicker`, `Choose Mods Folder` opens a hidden `<input type="file" webkitdirectory>`. `Banner` (`role="status"`) shows `CurseForge unavailable, showing Modrinth only.` when `cf === 'failed'`, and shows `state.error` as an error banner with a `Try Again` button. The layout stacks to one column below 720 px.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: idle screen, unsupported page and e2e harness`.

### Task 15: Toolbar

**Files:** Create `src/ui/Toolbar.tsx` (+ css), `src/ui/format.ts`. Test `src/ui/format.test.ts`, `e2e/toolbar.spec.ts`.

**Interfaces:**
- Consumes: `useModsync` (T13).
- Produces (in `format.ts`): `loaderLabel(l: Loader): string` (`Fabric`, `Quilt`, `Forge`, `NeoForge`), `versionOptions(versions: GameVersion[], showSnapshots: boolean, current: string): string[]` (releases only unless the toggle is on, always including `current`, order preserved), `formatCount(n: number): string` (`Intl.NumberFormat`).

- [ ] **Step 1: Write failing tests.**
  - Unit: `versionOptions` with snapshots off drops `type:'snapshot'` entries but keeps a `current` that happens to be a snapshot. `loaderLabel('neoforge') === 'NeoForge'`.
  - E2E (`basic`), after scanning: the toolbar shows the folder name `mods` (Geist Mono, `translate="no"`), the select `Loader` with value `fabric`, the select `Current version` (disabled, showing `1.21.1`), and the select `Target version`.
  - Choosing target `1.21.4` puts the status line back to `Looking up 7 mods…` and then back into review. The mocked `version_files/update` route receives `game_versions:['1.21.4']`.
  - The `Include Beta and Alpha` checkbox re-runs the lookup with `version_types` of length 3.
  - E2E (`variety`): the chip `Mixed Folder` is visible, with `title="Fewer than 80% of mods agree on the loader or Minecraft version. Check both menus."`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Labelled `<select>`s with `background-color: var(--bg-2)`. Changing the loader, target or channel calls `setTarget`. A `Show Snapshots` checkbox drives `toggleSnapshots`. The toolbar wraps on narrow widths.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: toolbar with loader, version and channel controls`.

### Task 16: Scan grid

**Files:** Create `src/ui/ScanGrid.tsx` (+ css), `src/ui/wave.ts`. Test `src/ui/wave.test.ts`, `e2e/scan.spec.ts`.

**Interfaces:**
- Consumes: `State` (T13).
- Produces: `GRID_COLS = 21`, `waveDelay(index: number, cols = GRID_COLS): number` (`(row + col) * 40` where `row = floor(i / cols)`, `col = i % cols`), `statusClass(s: Status): 'up' | 'np' | 'ok' | 'unk'`, `scanStatusLine(state: State): string`.

- [ ] **Step 1: Write failing tests.**
  - Unit: `waveDelay(0) === 0`, `waveDelay(1) === 40`, `waveDelay(21) === 40`, `waveDelay(22) === 80`.
  - `scanStatusLine`: `Reading jars…` while any block isn't hashed. `Looking up 42 mods…` once all are hashed and `mods === null`. `9 updates · 4 not ported · 29 current` once resolved, with an `· N unknown` segment only when N > 0.
  - E2E (`basic`): `[data-block]` count is 7. The counter reads `SCANNED 7/7` (Silkscreen) at the end. The status line has `aria-live="polite"`. Every block ends with `data-status` set. With `reducedMotion: 'reduce'`, the computed `animation-name` of the sweep layer is `none`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** by porting the three block layers from `scan-animation-v3.html` exactly (sweep 1150 ms linear; hashed `scale(.82)→1`, 520 ms `--ease-out`, sweep fading over 280 ms; result `scale(.6)→1`, 680 ms `--ease-pop` with `--d: waveDelay(i)ms`). The status colors are `up` grass, `np` amber, `ok` `var(--block-current)`, `unk` `var(--dirt)`. `will-change: transform, opacity` goes on the three layers. The reduced-motion block comes from the mockup. All results are applied in one render so the wave plays together. Because the grid is keyed by `runId`, a target change or reset restarts it cleanly.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: block-grid scan animation`.

### Task 17: Summary strip and mod table

**Files:** Create `src/ui/SummaryStrip.tsx`, `src/ui/ModTable.tsx`, `src/ui/ModRow.tsx` (+ css), `src/ui/tab-url.ts`. Test `src/ui/tab-url.test.ts`, `e2e/review.spec.ts`.

**Interfaces:**
- Consumes: `selectCounts`, `filterByTab`, `Tab` (T13), `waveDelay`/`statusClass` (T16).
- Produces: `readTab(search: string): Tab` (unknown values give `'all'`), `writeTab(tab: Tab): void` (`history.replaceState` with `?tab=`; `all` removes the param).

- [ ] **Step 1: Write failing tests.**
  - Unit: `readTab('?tab=updates') === 'updates'`, `readTab('?tab=zzz') === 'all'`, `readTab('') === 'all'`.
  - E2E (`basic`), about 2.1 s after the wave ends: the grid is hidden and the strip is visible. The strip has one 6 px bar per jar, plus tabs `All 7`, `Updates 3`, `Not ported 0`, `Current 3`, `Unknown 1` at 1.21.1. (The not-ported mod still has its current build, so it's Current until the target moves.) Clicking `Updates` sets the URL to `?tab=updates` and shows 3 rows. Loading `/?tab=updates` and picking the folder opens on that tab.
  - An update row shows a checkbox (checked), the icon `img` with `width`/`height`/`loading="lazy"`, the name with `translate="no"`, the versions `0.6.0 → 0.6.5` in Geist Mono, `Modrinth`, `Update`, and a `Changelog` link to `changelogUrl` (`target="_blank" rel="noreferrer"`).
  - The row with a missing dependency shows `Requires Fabric API`. Unknown rows have a disabled checkbox.
  - E2E (`variety`) with `Include Beta and Alpha` on: the beta row shows a `Beta` badge. Both duplicate rows show `Duplicate` and a `Keep This One` button. Clicking it on one row adds the other to the plan's disable list (the footer reads `1 mod will be disabled`).
  - A long mod name truncates with an ellipsis, and the row doesn't overflow at 375 px.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** The collapse runs `waveDuration + 2100` ms after `resolved`: the grid fades and shrinks (480 ms opacity, 640 ms transform), then the strip appears (values from the mockup). Rows fade and rise with a 90 ms stagger (`--d`), capped at the first 20 rows. Above 50 rows the table renders through `virtua`'s `VList` without the stagger. Icons fall back to a 22 px tile showing the title's first letter. Version text gets `min-width: 0` plus ellipsis. The footer line `N mods will be disabled` (`1 mod will be disabled`) appears whenever `selectUpdatePlan(state).disable.length > 0`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: summary strip, tabs and mod table`.

### Task 18: Update bar, progress, Done, Restore, Grant Access

**Files:** Create `src/ui/UpdateBar.tsx`, `src/ui/Done.tsx`, `src/ui/GrantAccess.tsx` (+ css). Modify `src/ui/format.ts`, `src/ui/format.test.ts`. Test `e2e/update.spec.ts`.

**Interfaces:**
- Consumes: `useModsync`, `selectUpdatePlan`, `isMigration` (T13), `loaderLabel` (T15).
- Produces (in `format.ts`): `updateLabel(n: number): string` (`Update 1 Mod` / `Update 9 Mods`), `doneSummary(r: UpdateResult): string` (`9 updated · 4 disabled`, adding `· 1 failed` only when > 0, numbers through `formatCount`).

- [ ] **Step 1: Write failing tests.**
  - Unit: `updateLabel(1)`, `updateLabel(9)`, and `doneSummary` with 0 or 1 failures.
  - E2E (`basic`, OPFS):
    - The review footer shows `Backups go to mods/.modsync-backup/`. The primary button reads `Update 3 Mods`.
    - Clicking it changes the button to `Updating…` (disabled). Rows show progress, and strip bars go solid as each completes.
    - Done shows `3 updated · 0 disabled` and a `Restore Previous Versions` button. `readFolder` shows the new jars at the top level and the old jars under `.modsync-backup/<ts>/` with `manifest.json`.
    - `Restore Previous Versions` returns `readFolder`'s top-level jars to the original set, and shows `Restored 3 files from the last update.`
    - **Migration:** setting the target to `1.21.4` shows the checkbox `Disable mods that aren't ported` (checked by default), and the Not ported tab counts 1. After updating, the not-ported jar is in the backup folder, and Done shows `Install Fabric for Minecraft 1.21.4 in your launcher before you play.`
    - With `queryPermission`/`requestPermission` stubbed to `'denied'`, clicking Update shows `modsync needs permission to change files in this folder.` and a `Grant Access` button. No crash.
    - `corruptDownload` set: the row shows `Failed` with a `Retry` button, and the old jar is still present. Retry, after the mock is fixed, succeeds, and its backup lands in the same backup folder.
    - After a reload, picking the same folder makes `Restore Previous Versions` available in the review footer (`hasBackup`).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** The fallback branch's Done screen shows `Download Updated Folder (.zip)` (an `<a download>` with an object URL) and `Replace your mods folder with the contents of this zip.` instead of Restore. Use `APP_NAME` in the permission copy.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: update flow, done screen, restore and permission prompt`.

### Task 19: End-to-end journeys

**Files:** Create `e2e/flow.spec.ts`.

**Interfaces:** Consumes `installFolder`, `readFolder`, `mockModrinth` (T14).

- [ ] **Step 1: Write the specs.** Write them as three full journeys, separate from the per-feature specs:
  - `scan → review → update → restore` on the `basic` scenario, asserting the final `readFolder` top-level map (name → sha1) equals the starting one.
  - The same journey with `test.use({ reducedMotion: 'reduce' })`, which must also reach Done within 5 s of clicking Update (no long stagger).
  - **Fallback:** an init script deletes `window.showDirectoryPicker`. `setInputFiles` on the `webkitdirectory` input with a fixture folder written to a temp dir (`mods/` containing the `basic` jars plus `mods/sub/ignored.jar` and `mods/x.jar.disabled`). Update ends with a download. Unzip it in Node and assert the entries are `{unchanged} ∪ {new} ∪ CHANGES.txt`, with no `ignored.jar` and no `.disabled` file.
- [ ] **Step 2: Run** `npx playwright test`. Expected: all specs PASS. If a journey fails, fix the owning task's code, not the spec.
- [ ] **Step 3: Commit** `test: end-to-end update, restore and fallback journeys`.

> **Milestone 3 complete.** The app is fully usable with Modrinth only. It can deploy now (Task 23, Steps 1–4, without `CF_API_KEY`).

---

# Milestone 4: CurseForge

### Task 20: Edge Function, API routes

**Files:** Create `api/_lib/cf-proxy.ts`, `api/cf/[...path].ts`. Test `api/_lib/cf-proxy.test.ts`.

**Interfaces:**
- Produces:
  ```ts
  export const CF_API = 'https://api.curseforge.com';
  export const UPSTREAM_UA = 'modsync/1.0 (+https://mc-mod-updater.vercel.app)';
  export interface ProxyEnv { apiKey: string | undefined; fetch: typeof fetch; vercelEnv: string | undefined; timeoutMs?: number; log: (e: { route: string; status: number; ms: number }) => void }
  export function isAllowedOrigin(origin: string | null, secFetchSite: string | null, vercelEnv: string | undefined): boolean;
  export function createCfHandler(env: ProxyEnv): (req: Request) => Promise<Response>;
  ```
  The entry file: `export const config = { runtime: 'edge' }; export default createCfHandler({ apiKey: process.env.CF_API_KEY, fetch, vercelEnv: process.env.VERCEL_ENV, log: e => console.log(JSON.stringify(e)) })`.

- [ ] **Step 1: Write failing tests** (stub upstream `fetch` that records requests):
  - `GET /api/cf/status` gives `{enabled:true}` with a key, and `{enabled:false}` without one. Other routes without a key give 503 `{error:'not_configured'}`.
  - `POST /api/cf/fingerprints` `{fingerprints:[1,4294967295]}` produces exactly one upstream `POST https://api.curseforge.com/v1/fingerprints/432` whose headers are **only** `x-api-key`, `content-type: application/json`, `accept: application/json`, `user-agent: UPSTREAM_UA`. Its body is `{"fingerprints":[1,4294967295]}`. A client `cookie` and `x-forwarded-for` aren't forwarded.
  - `POST /api/cf/mods` `{modIds:[238222]}` goes upstream to `/v1/mods` with body `{"modIds":[238222],"filterPcOnly":true}`. `POST /api/cf/files` `{fileIds:[1]}` goes to `/v1/mods/files`.
  - Validation returns 400 for `{fingerprints:[1.5]}`, `[-1]`, `[4294967296]`, `[]`, 1,001 items, `{fingerprints:[1], extra:1}`, `{modIds:[0]}`, `{modIds:['1']}`, and invalid JSON.
  - A body over 65,536 bytes returns 413. A wrong or missing `content-type` returns 415.
  - `GET /api/cf/fingerprints`, `/api/cf/anything`, and `/api/cf/../x` return 404.
  - **Origin:** `https://evil.com` returns 403. `https://mc-mod-updater.vercel.app` passes. `https://mc-mod-updater-git-feat-x-raager.vercel.app` passes only when `vercelEnv !== 'production'`. `Sec-Fetch-Site: same-origin` with no `Origin` passes. `http://localhost:5173` passes only when `vercelEnv` is `undefined` or `'development'`. `/status` skips the origin check.
  - **Response hygiene:** an upstream 500 with body `secret stack` returns 502 `{"error":"upstream_unavailable"}`, and the body doesn't contain `secret`. Upstream headers (e.g. `set-cookie`) are dropped. Every response has `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. The key string never appears in any response body or header across all the tests (scan every response).
  - An upstream that never resolves returns 504 `{error:'upstream_timeout'}` after `timeoutMs` (tests pass `50`; the default is 10 000).
  - `log` receives only `{route, status, ms}`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Origin pattern: `^https://mc-mod-updater(-[a-z0-9-]+)?\.vercel\.app$`. Exact production match always passes. Upstream 2xx and 4xx pass through as `{status, JSON body}`. 5xx and network errors become 502 `upstream_unavailable`. The timeout uses `AbortSignal.timeout(timeoutMs)`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: curseforge proxy edge function`.

### Task 21: Edge Function, download relay

**Files:** Create `api/_lib/cf-download.ts`. Modify `api/_lib/cf-proxy.ts` (route `GET /api/cf/download`). Test `api/_lib/cf-download.test.ts`.

**Interfaces:**
- Consumes: `ProxyEnv`, `CF_API`, `UPSTREAM_UA` (T20).
- Produces: `ALLOWED_CDN_HOSTS = ['mediafilez.forgecdn.net', 'edge.forgecdn.net']`, `MAX_DOWNLOAD = 256 * 1024 * 1024`, `sanitizeFileName(name: string): string` (`[^A-Za-z0-9._+-]` → `_`, max 200 chars, empty → `mod.jar`), `relayDownload(fileId: number, env: ProxyEnv): Promise<Response>`.

- [ ] **Step 1: Write failing tests:**
  - `?fileId=abc`, `?fileId=0` and a missing fileId return 400. Extra query params return 400. A foreign `Origin` returns 403.
  - Upstream file `downloadUrl: null` returns 403 `{error:'distribution_disallowed'}`, and the CDN isn't fetched.
  - **SSRF:** a `downloadUrl` of `http://edge.forgecdn.net/…`, `https://evil.com/…`, or `https://edge.forgecdn.net.evil.com/…` returns 502, and nothing is fetched beyond the API call.
  - Redirect handling: `edge` → 302 → `mediafilez` → 200 streams the body. A 302 to `https://evil.com` returns 502. Three chained redirects return 502. All CDN fetches use `redirect: 'manual'`.
  - A successful response has `Content-Type: application/java-archive`, `Content-Disposition: attachment; filename="<sanitized>"`, `X-Content-Type-Options: nosniff`, and `Cache-Control: public, max-age=31536000, s-maxage=31536000, immutable`. The body bytes are unchanged.
  - A body exceeding `Content-Length` (or `MAX_DOWNLOAD`) errors the stream. The test reads the response and expects a rejection.
  - `sanitizeFileName('a b/../c".jar') === 'a_b_.._c_.jar'`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** with a `TransformStream` byte counter. Origin handling is the same as T20.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: curseforge download relay with ssrf guard`.

### Task 22: CurseForge source and wiring

**Files:** Create `src/sources/curseforge.ts`, `tests/fixtures/api/curseforge/{fingerprints,mods,files}.json`, `e2e/curseforge.spec.ts`. Modify `src/state/controller.tsx`, `src/ui/ModRow.tsx`, `src/scan/murmur2.test.ts`, `e2e/support/mocks.ts`. Test `src/sources/curseforge.test.ts`.

**Interfaces:**
- Consumes: `fetchJson` (T2), proxy routes (T20/T21).
- Produces: `CF_LOADER = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 } as const`, `createCurseForgeSource(opts?: { fetch?: typeof fetch; base?: string /* default '/api/cf' */ }): ModSource`, `fetchCfStatus(fetch?: typeof fetch): Promise<boolean>` (false on any error). In `mocks.ts`: `mockCurseForge(page, opts: { enabled: boolean; failFingerprints?: boolean })`.

- [ ] **Step 1: Write fixtures.** Until the key is approved, hand-build the three JSON files with the documented CurseForge response shapes. The fields used are:
  - `exactMatches[].{id, file:{id, modId, displayName, fileName, fileDate, fileLength, releaseType, gameVersions, hashes:[{value, algo}], fileFingerprint, downloadUrl}}`
  - `data[].{id, name, slug, links:{websiteUrl}, logo:{thumbnailUrl}, allowModDistribution, latestFilesIndexes:[{gameVersion, fileId, filename, releaseType, modLoader}]}`
  - `files data[]`, the same as `file`, plus `dependencies:[{modId, relationType}]`

  Once the key exists, replace them with recorded responses. The tests read their expected values from the fixtures, so they don't change.
- [ ] **Step 2: Write failing tests** (MSW against `/api/cf/*`):
  - `identify` maps each jar by `file.fileFingerprint === jar.cfFingerprint`. `project.pageUrl` is `links.websiteUrl`, `iconUrl` is `logo.thumbnailUrl`, `current.hash` is `{algo:'sha1', value: hashes.find(h => h.algo === 1).value}`, `changelogUrl` is `websiteUrl + '/files/' + file.id`, and `releaseType` maps 1/2/3 to release/beta/alpha. `POST /api/cf/fingerprints` is called once, `/mods` once. Jars with `cfFingerprint: 0` and `sha1: ''` aren't sent.
  - `latest` for `{minecraft:'1.21.4', loader:'fabric', channel:'release'}` picks the highest `fileId` among `latestFilesIndexes` with `gameVersion === '1.21.4'`, `modLoader === 4`, `releaseType === 1`. `loader:'quilt'` accepts `modLoader` 5 or 4. `channel:'all'` accepts 1–3. With no match it gives `null`. Exactly one `POST /api/cf/files` call covers all chosen files.
  - `downloadUrl` is `'/api/cf/download?fileId=<id>'` when the upstream `downloadUrl` is non-null **and** `allowModDistribution !== false`, and `null` otherwise.
  - `fetchCfStatus` returns false for a 404, a network error, or `{enabled:false}`.
  - **murmur2 real-jar assertion** (add to `murmur2.test.ts` once the key is available, in T23 Step 5): a committed small real jar's `cfFingerprint` equals its recorded `fileFingerprint`.
  - E2E: with `mockCurseForge({enabled:true})` and one CF-only mod, the row shows `CurseForge`. A disallowed CF mod's row has a disabled checkbox and an `Open on CurseForge` link. With `failFingerprints`, the banner `CurseForge unavailable, showing Modrinth only.` appears and Modrinth rows still work.
- [ ] **Step 3: Run.** Expected: FAIL.
- [ ] **Step 4: Implement.** In the controller, call `fetchCfStatus()` on mount and dispatch `cfStatus`. Only when it's enabled, pass `createCurseForgeSource()` as `services.curseforge`. A pipeline `cfFailed` result sets `cf:'failed'`.
- [ ] **Step 5: Run** `npx vitest run && npx playwright test`. Expected: PASS.
- [ ] **Step 6: Commit** `feat: curseforge source behind status flag`.

---

# Milestone 5: Launch

### Task 23: Deploy and pre-launch checks

**Files:** Create `README.md` (what it is, local dev with `npx vercel dev` for `/api`, test commands, how to add `CF_API_KEY`).

- [ ] **Step 1: Link and deploy.** Run `npx vercel link`, choosing project name `mc-mod-updater`. Then `npx vercel deploy --prod`. Expected: `https://mc-mod-updater.vercel.app` serves the Idle screen, and `GET /api/cf/status` returns `{"enabled":false}`.
- [ ] **Step 2: Firewall rule (§4, risk 4).** In the Vercel dashboard (Firewall, then Rules), add a rate limit on path prefix `/api/cf/`: 120 requests per 60 s per IP, fixed window, action 429. Verify by sending 130 requests with curl in a loop; the tail should return 429. **If rate limiting isn't available on the plan**, add `@upstash/ratelimit` + `@upstash/redis` as server-only dependencies in `api/_lib/cf-proxy.ts`, with the same limit and a unit test that the 121st call returns 429, and record the change in the spec.
- [ ] **Step 3: Usage alerts.** Turn on Vercel usage notifications for function invocations and data transfer.
- [ ] **Step 4: Live check (§8 "Before launch").** In Chrome, against production, with a real Fabric folder of 40 or more mods:
  - Results appear in **under 3 s**. Time it from the picker closing to the review strip with the DevTools Performance panel, and note the number in the commit message.
  - A 1.21.1 → 1.21.4 migration completes.
  - The game launches with the updated folder.
  - Restore returns the original files.
  - Repeat the scan in Firefox (fallback zip path).
- [ ] **Step 5: When the CurseForge key arrives.** Run `npx vercel env add CF_API_KEY production` (and preview), redeploy, re-record the T22 fixtures, add the real-jar murmur2 assertion, and run the full suites. Then confirm that `/api/cf/status` returns `{"enabled":true}` and that a CurseForge-only mod updates in production.
- [ ] **Step 6: Commit** `docs: readme and launch checklist results`.
