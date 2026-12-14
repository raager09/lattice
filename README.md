# lattice

A browser-only Minecraft mod updater. Pick your `mods` folder, review what can be updated, and apply it in place, with one-click Restore to the original files.

> **Where lattice is headed.** lattice is being reworked into an automation platform for server management, covering game servers, homelabs and managed enterprise environments. The rework is private for now.

**Privacy.** Jars never leave your computer. Scanning runs locally in the browser. Only hashes, fingerprints, project/version/file IDs, the loader and the Minecraft version are sent to Modrinth and, through a small proxy, CurseForge. Nothing is written outside the picked folder except `.lattice-backup` inside it.

## Stack

Vite + React + TypeScript SPA, plus one Vercel Edge Function that proxies CurseForge so the API key stays server-side.

| Path | Contents |
| --- | --- |
| `src/files/` | File System Access API and zip fallback |
| `src/scan/` | Jar metadata, hashing, worker pool |
| `src/sources/` | Modrinth and CurseForge clients |
| `src/update/`, `src/state/`, `src/ui/` | Update engine, state, interface |
| `src/brand.ts` | App name and origin |
| `api/cf/[...path].ts`, `api/_lib/` | CurseForge proxy, origin check, download relay |
| `e2e/` | Playwright journeys |
| `tests/fixtures/api/` | Recorded API responses |
| `scripts/record-modrinth.ts` | Fixture recorder |

Branding lives in `src/brand.ts` and the SEO tags in `index.html`, `public/robots.txt` and `public/sitemap.xml`. A test checks they match.

## How it works

1. **Scan.** Each top-level `.jar` is read once in a Web Worker pool, producing a SHA-1 (Modrinth), a murmur2 fingerprint (CurseForge) and metadata from `fabric.mod.json`, `quilt.mod.json`, `mods.toml` or `neoforge.mods.toml`. Loader and Minecraft version default to the folder majority and can be overridden.
2. **Look up.** A handful of bulk requests per scan. Modrinth is called directly (`version_files`, `version_files/update`, `projects`); CurseForge goes through `/api/cf` (`fingerprints`, `mods`, `files`).
3. **Review.** Each jar is marked Update, Current, Not ported or Unknown, with duplicates and missing required dependencies flagged. Changing the target version turns the run into a migration, and unported mods can be moved aside so the game still starts.
4. **Update.** Downloads come only from `cdn.modrinth.com` or `/api/cf/download` and must match the expected size and hash (SHA-512 Modrinth, SHA-1 CurseForge) before the folder changes. Per mod: back up the old jar, write the new one, remove the old one. Any failure leaves the old jar in place or in the backup.
5. **Restore.** Reads the newest backup manifest from disk (works after a reload), deletes the written jars and moves the originals back.

### Backups

Each run writes `mods/.lattice-backup/<UTC time>/` (e.g. `2026-10-11T21-04-33`, `-` instead of `:` for Windows) with the replaced jars and a `manifest.json`:

```json
{
  "app": "lattice",
  "created": "2026-10-11T21:04:33.120Z",
  "from": { "minecraft": "1.21.1", "loader": "fabric" },
  "to":   { "minecraft": "1.21.4", "loader": "fabric" },
  "changes": [
    { "action": "updated",  "old": "sodium-0.6.0.jar",     "new": "sodium-0.6.5.jar", "source": "modrinth" },
    { "action": "disabled", "old": "continuity-3.0.0.jar", "new": null,               "source": null }
  ]
}
```

Loaders ignore subfolders, so the game never picks up the backup.

### Firefox and Safari

These can't write to a folder, so lattice runs read-only and downloads `mods-updated-<time>.zip`: the full updated folder plus `CHANGES.txt`.

### CurseForge proxy

Not a general proxy. It exposes fixed routes (`fingerprints`, `mods`, `files`, `download`, `status`), checks the origin, rebuilds every upstream request from validated values and adds the key server-side. No client headers are forwarded and no request or response bodies are logged. The download relay exists because CurseForge's CDN sends no CORS headers; it fetches only API-provided URLs on forgecdn hosts and refuses files whose author disabled third-party distribution.

## Development

```sh
npm install
npm run dev
```

Plain Vite doesn't serve `/api`, so CurseForge reports itself disabled. To run the Edge Function, put `CF_API_KEY` in `.env.local` (or `npx vercel env pull`) and run:

```sh
npx vercel dev
```

The origin check accepts `http://localhost:<port>` only when `VERCEL_ENV=development`, which `vercel dev` sets.

## Tests

```sh
npm test                          # Vitest unit and API tests
npx playwright install chromium   # once, before the first e2e run
npm run e2e                       # Playwright, builds and previews the app
npx tsc -b                        # type check
npx tsx scripts/record-modrinth.ts  # re-record Modrinth fixtures
```

## Deploying

1. **Link and deploy.** `npx vercel link` with project name `lattice` (preview URLs `lattice-*.vercel.app` match the origin check), then `npx vercel deploy --prod`.
2. **Domain.** Add `lattice.wtf` and a `www.lattice.wtf` redirect to it in Settings → Domains. The proxy only accepts `https://lattice.wtf` in production, so CurseForge won't work on `lattice.vercel.app`. Confirm the Idle screen loads and `GET /api/cf/status` returns `{"enabled":false}`.
3. **Environment.** Keep "Automatically expose System Environment Variables" on. A missing `VERCEL_ENV` is treated as production.
4. **Rate limit.** Firewall rule on `/api/cf/`: 120 requests per 60 s per IP, fixed window, 429. Verify with ~130 curl requests. If the plan lacks rate limiting, add `@upstash/ratelimit` and `@upstash/redis` in `api/_lib/cf-proxy.ts` with the same limit and a test that the 121st call returns 429, then update this README.
5. **Search.** Verify `https://lattice.wtf` in Google Search Console via DNS TXT, submit `/sitemap.xml`, and check the share preview.
6. **Usage alerts.** Enable Vercel notifications for function invocations and data transfer.
7. **CurseForge key.**
   - `npx vercel env add CF_API_KEY production` and `preview`, then redeploy.
   - Re-record `tests/fixtures/api/curseforge/`.
   - Add the real-jar murmur2 assertion in `src/scan/murmur2.test.ts`.
   - Run `npm test` and `npm run e2e`.
   - Confirm `/api/cf/status` returns `{"enabled":true}` and a CurseForge-only mod updates in production.

### Pre-launch check

In Chrome against production, with a real Fabric folder of 40+ mods:

- [ ] Results start in under 3 s (picker close to result wave, measured in DevTools Performance; the grid holds ~2 s by design before the review strip)
- [ ] A 1.21.1 → 1.21.4 migration completes
- [ ] The game launches with the updated folder
- [ ] Restore returns the original files
- [ ] The scan works in Firefox (zip fallback)
