# lattice

lattice is a browser-only Minecraft mod updater. Pick your `mods` folder, review what can be updated, and apply the update in place, with a one-click Restore back to the original files.

Privacy: your jars never leave your computer. Scanning happens locally in the browser, and only hashes, fingerprints and project/version IDs are sent to Modrinth and (through a small proxy) CurseForge.

## Stack and layout

Vite + React + TypeScript single-page app, plus one Vercel Edge Function that proxies CurseForge so the API key stays server-side. Design details are in [`docs/superpowers/specs/2026-10-11-mod-updater-design.md`](docs/superpowers/specs/2026-10-11-mod-updater-design.md).

- `src/` app code: `files/` (File System Access API and zip fallback), `scan/` (jar metadata, hashing, worker pool), `sources/` (Modrinth, CurseForge), `update/`, `state/`, `ui/`
- `api/cf/[...path].ts` and `api/_lib/` the CurseForge Edge Function (proxy, origin check, download relay)
- `e2e/` Playwright journeys; `tests/fixtures/api/` recorded API responses
- `scripts/record-modrinth.ts` fixture recorder
- `src/brand.ts` app name and origin (change branding here, and in the SEO tags in `index.html`, `public/robots.txt` and `public/sitemap.xml`; a test checks they match)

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
4. **Rate limit.** Dashboard, Firewall, Rules: rate limit on path prefix `/api/cf/`, 120 requests per 60 s per IP, fixed window, action 429. Verify with ~130 curl requests in a loop; the tail should return 429. If rate limiting is not available on the plan, add `@upstash/ratelimit` and `@upstash/redis` (server-only) in `api/_lib/cf-proxy.ts` with the same limit, a unit test that the 121st call returns 429, and record the change in the spec.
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
