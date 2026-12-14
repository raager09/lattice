# lattice

lattice is a browser-only Minecraft mod updater. Pick your `mods` folder, review what can be updated, and apply the update in place, with a one-click Restore back to the original files.

> **Where lattice is headed.** lattice is being reworked into an automation platform for server management, covering game servers, homelabs and possibly managed enterprise environments. The rework is happening privately for now. The mod updater described below stays available in the meantime.

Privacy: your jars never leave your computer. Scanning happens locally in the browser, and only hashes, fingerprints and project/version IDs are sent to Modrinth and (through a small proxy) CurseForge.

## Stack and layout

Vite + React + TypeScript single-page app, plus one Vercel Edge Function that proxies CurseForge so the API key stays server-side. See [How it works](#how-it-works) below.

- `src/` app code: `files/` (File System Access API and zip fallback), `scan/` (jar metadata, hashing, worker pool), `sources/` (Modrinth, CurseForge), `update/`, `state/`, `ui/`
- `api/cf/[...path].ts` and `api/_lib/` the CurseForge Edge Function (proxy, origin check, download relay)
- `e2e/` Playwright journeys; `tests/fixtures/api/` recorded API responses
- `scripts/record-modrinth.ts` fixture recorder
- `src/brand.ts` app name and origin (change branding here, and in the SEO tags in `index.html`, `public/robots.txt` and `public/sitemap.xml`; a test checks they match)

## How it works

1. **Scan.** Every top-level `.jar` in the folder is read once in a pool of Web Workers. Each jar gets a SHA-1 hash (Modrinth), a murmur2 fingerprint (CurseForge) and its metadata from `fabric.mod.json`, `quilt.mod.json` or `mods.toml` / `neoforge.mods.toml`. The loader and Minecraft version are the majority across the folder, and you can override both.
2. **Look up.** A scan costs a handful of bulk requests, not one per mod. Modrinth is called directly from the browser (`version_files`, `version_files/update`, `projects`). CurseForge goes through `/api/cf` (`fingerprints`, `mods`, `files`).
3. **Review.** Each jar comes out as Update, Current, Not ported or Unknown, with duplicates and missing required dependencies flagged. Changing the target version turns the run into a migration. Mods that aren't ported to the target can be moved aside so the game still starts.
4. **Update.** Jars are downloaded only from `cdn.modrinth.com` or `/api/cf/download`. Each one has to match the expected size and hash (SHA-512 for Modrinth, SHA-1 for CurseForge) before anything in the folder changes. Then, per mod: copy the old jar into the backup, write the new jar, remove the old one. A failure at any point leaves the old jar in place or in the backup.
5. **Restore.** Restore Previous Versions reads the newest backup manifest from disk (so it works after a reload), deletes the jars it wrote and moves the originals back.

**What leaves your computer.** Only hashes, fingerprints, project/version/file IDs, the loader and the Minecraft version. Jars are never uploaded. Nothing is written outside the folder you picked, apart from the `.lattice-backup` folder inside it.

**Backups.** Each update run writes `mods/.lattice-backup/<UTC time>/` (for example `2026-10-11T21-04-33`, with `-` instead of `:` for Windows) holding copies of the replaced jars and a `manifest.json`:

```json
{
  "app": "lattice",
  "created": "2026-10-11T21:04:33.120Z",
  "from": { "minecraft": "1.21.1", "loader": "fabric" },
  "to":   { "minecraft": "1.21.4", "loader": "fabric" },
  "changes": [
    { "action": "updated",  "old": "sodium-0.6.0.jar",    "new": "sodium-0.6.5.jar", "source": "modrinth" },
    { "action": "disabled", "old": "continuity-3.0.0.jar", "new": null,               "source": null }
  ]
}
```

Loaders don't load jars from subfolders, so the backup is never picked up by the game.

**Firefox and Safari** can't write to a folder, so there lattice works read-only and hands you `mods-updated-<time>.zip`: the full updated folder plus a `CHANGES.txt`.

**The CurseForge proxy** is not a general proxy. It exposes a fixed set of routes (`fingerprints`, `mods`, `files`, `download`, `status`), checks the origin, rebuilds every upstream request from validated values and adds the API key server-side. No client header is forwarded and nothing from a request or response body is logged. The download relay exists because CurseForge's CDN sends no CORS headers. It fetches only URLs that come from the CurseForge API, only on the forgecdn hosts, and refuses files whose author has turned off third-party distribution.

## Local development

```sh
npm install
npm run dev
```

Plain Vite does not serve `/api`, so Modrinth works but CurseForge reports itself as disabled.

To run the Edge Function locally, put `CF_API_KEY` in `.env.local` (or run `npx vercel env pull`), then:

```sh
npx vercel dev
```

The origin check accepts `http://localhost:<port>` only when `VERCEL_ENV=development`, which `vercel dev` sets.

## Tests

```sh
npm test                          # Vitest (unit and API tests)
npx playwright install chromium   # once, before the first e2e run
npm run e2e                       # Playwright (builds and previews the app)
npx tsc -b                        # type check
```

### Re-recording Modrinth fixtures

```sh
npx tsx scripts/record-modrinth.ts
```

## Deploying

Maintainer checklist.

1. **Link and deploy.** `npx vercel link` (project name `lattice`, so preview URLs are `lattice-*.vercel.app`, which the origin check expects), then `npx vercel deploy --prod`.
2. **Domain.** Add `lattice.wtf` in the project's Settings → Domains and set the DNS records Vercel shows. Add `www.lattice.wtf` as a redirect to `lattice.wtf`. The proxy only accepts the exact origin `https://lattice.wtf` in production, so CurseForge works only on the apex domain, not on `lattice.vercel.app`. Confirm `https://lattice.wtf` shows the Idle screen and `GET /api/cf/status` returns `{"enabled":false}`.
3. **Environment variables.** In the Vercel project settings, confirm "Automatically expose System Environment Variables" is ON. The origin check reads `VERCEL_ENV`, and treats a missing value as production.
4. **Rate limit.** Dashboard, Firewall, Rules: rate limit on path prefix `/api/cf/`, 120 requests per 60 s per IP, fixed window, action 429. Verify with ~130 curl requests in a loop; the tail should return 429. If rate limiting is not available on the plan, add `@upstash/ratelimit` and `@upstash/redis` (server-only) in `api/_lib/cf-proxy.ts` with the same limit, a unit test that the 121st call returns 429, and note the change in this README.
5. **Search.** Add `https://lattice.wtf` as a property in Google Search Console, verify it with the DNS TXT record, and submit `https://lattice.wtf/sitemap.xml`. Check the share preview with a link-preview tool after deploy.
6. **Usage alerts.** Enable Vercel usage notifications for function invocations and data transfer.
7. **When the CurseForge key arrives.**
   - `npx vercel env add CF_API_KEY production`, then the same for `preview`, and redeploy.
   - Re-record the fixtures in `tests/fixtures/api/curseforge/`.
   - Add the real-jar murmur2 assertion in `src/scan/murmur2.test.ts`.
   - Run `npm test` and `npm run e2e`.
   - Confirm `/api/cf/status` returns `{"enabled":true}` and a CurseForge-only mod updates in production.

### Pre-launch live check

In Chrome, against production, with a real Fabric folder of 40 or more mods:

- [ ] Results appear in under 3 s (from the picker closing to the result wave starting, when the blocks turn to status colors; timed in the DevTools Performance panel. The grid then holds about 2 s by design before the review strip)
- [ ] A 1.21.1 to 1.21.4 migration completes
- [ ] The game launches with the updated folder
- [ ] Restore returns the original files
- [ ] Repeat the scan in Firefox (zip fallback path)
