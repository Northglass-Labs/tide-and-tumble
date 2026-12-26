<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Tide & Tumble: instructions for agents

Tide & Tumble is a public, whimsical tide chart for US beaches and Australia's
South Coast at https://tideandtumble.app, a Northglass product. The pages are a
Next.js 16 static export (React 19, Tailwind CSS v4) served by Cloudflare
Workers static assets; one small Hono
Worker answers `/api/*` with NOAA tide predictions, NDBC and NOAA marine
conditions and National Weather Service beach safety data. No accounts, no
database, no secrets. It runs on Cloudflare's free plan.

An Australian beach (its id starts with `au-`) has no NOAA station and no
weather-service warnings: its tides are predicted in the browser, its heights
are shown in metres, and its page says it has no warnings. Read
`docs/specs/2026-12-26-australia-south-coast.md` before changing any of that.

Read `README.md` for the tour, `docs/DELIVERY.md` before releasing, and
`docs/specs/2026-11-27-workers-hosting.md` (its Decisions section) for why it
is built this way.

## Rules that do not bend

- **Free plan only.** No paid Cloudflare feature and no other paid service.
  The limits are in `docs/DELIVERY.md`. Every Worker in the account shares
  100,000 requests a day.
- **Pages are static files.** Only `/api/*` runs the Worker. A page that would
  need a server at request time cannot be exported; `next build` refuses it.
  Never add a route that makes a page view cost a Worker request.
- **Nothing live is baked into a page.** Alerts, the rip-current risk, the UV
  index and buoy conditions are fetched by the page; a static page must never
  show a stale warning or a stale all-clear. The tide table is baked with
  dates and rebuilt in the browser.
- **A precise location never leaves the device.** The nearest station is
  computed in the browser from the bundled list.
- **An Australian beach never seems safe for want of a warning.** Its notice is
  always shown, in the static page too. Do not call the National Weather
  Service, NOAA's stations or `/api/alerts` for one.
- **The API takes station ids, never coordinates**, and its data routes answer
  only at `APP_ORIGIN`. Upstream hosts are fixed; redirects are never
  followed, but for one to MET Norway's own host, which its terms ask for;
  every call has a timeout and every body a size limit.
- **MET Norway's terms are an agreement the owner accepted.** The app keeps
  them in `src/lib/uv-australia.ts` (who is asking, the credit) and
  `src/worker/lib/uv-forecast.ts` (how seldom): see the design note, A7. Do not
  ask its service anything by hand or from a test, and do not loosen any of it.
- **Keep the Worker light.** 10 ms of CPU and 50 subrequests per request. Do
  not rewrite the tide maths in `src/lib/tides.ts` without tests from real
  NOAA data. Heights are kept in feet everywhere; `src/lib/units.ts` alone
  turns them into metres, where they are shown.
- **Write the failing test first**, see it fail, then write the code.
- **Every API answer is JSON.** Errors are
  `{ "error": "<code>", "message": "<plain sentence>" }`, never an upstream's
  own text.
- **This repository is public.** The only contact address is
  `hello@northglass.io`. Never commit a personal email or name, a private
  path, a provider account identifier (account, zone or route ids, the
  account's `workers.dev` subdomain), a credential or where one is kept, DNS
  administration, incident notes or recovery procedures. Those live in the
  private operations record. There is no `docs/adr` or `docs/runbooks` here;
  decisions go in the design note's Decisions section.
  `test/app/opsec.test.ts` scans every tracked file for what such detail
  looks like when it leaks (ids, the subdomain, credential commands, zone
  settings, rule syntax, thresholds); it cannot read prose, so review holds
  the rest of the boundary.
- **Never bypass a git hook.** If a commit or push is refused, fix the cause
  or stop and report.
- **Wrangler reads only `wrangler.jsonc`.** Give any Wrangler command
  `--config wrangler.jsonc`, and never add a `wrangler.json` or
  `wrangler.toml` here or above. Never declare a route, a custom domain or
  Workers Cache there; `test/scripts/project.test.ts` refuses them.
- **Look it up.** Before changing `wrangler.jsonc`, the Next.js config, the
  Vitest setup or the release commands, read the current Cloudflare and
  Next.js documentation. This tooling changes often.

## Engineering conventions

- The animated scene in `src/components/TideHero.tsx` is SVG plus CSS
  keyframes. Do not drive SVG group transforms with a JavaScript animation
  library; nest a static outer group and animated inner group.
- Every animation requires a `prefers-reduced-motion` static fallback.
- Keep one voice per status layer: the scene badge names direction, chips show
  numbers, and one headline carries personality.
- Theme styling belongs in CSS custom properties; keep SVG/JSX markup identical
  across palettes and use `bg-surface` for readable UI tint surfaces.
- Only add CC0, MIT, Apache, or public-domain assets and update the relevant
  `public/**/CREDITS.md`.
- Preserve NOAA/NWS/NDBC attribution, the credits page (its CC BY credits are a
  condition of using the Australian data), and the "not for navigation" warning.

## Layout

| Path | What it is |
|---|---|
| `src/app/` | The Next.js pages, all exported statically: home, `tides/[slug]` (88 US and 413 Australian beaches), `regions/[slug]` (11 and 4 hubs), privacy, credits, sitemap, robots, manifest |
| `src/components/` | The interactive app (`TideApp`), the animated scene, the picker, the beach page's table and date |
| `src/lib/` | Shared by the pages and the Worker: stations and slugs, the tide maths, NOAA/NDBC/NWS fetching (`upstream.ts` holds the limits), the API guard, the SEO builders, the bundled station lists |
| `src/worker/` | The API Worker: `index.ts` (guard, routes, security headers), `routes/`, `lib/cache.ts` (Cache API per station) |
| `public/` | Static files, `_headers` (security and cache headers), `.assetsignore`, the service worker |
| `scripts/` | The delivery commands; `scripts/lib/` holds their tested logic |
| `test/app`, `test/worker`, `test/scripts` | Tests: Node (jsdom by file), the Workers runtime, Node |
| `wrangler.jsonc` | The Worker's name, static assets, bindings and `APP_ORIGIN` |
| `docs/DELIVERY.md` | The delivery contract: commands, release, rollback, limits, releasing from GitHub |
| `docs/specs/` | The hosting design note, with the Decisions section |
| `.github/` | `ci.yml` (verify, audit, the Dependabot merge job), `deploy.yml` (push, dispatch, nightly), `audit.yml` (daily), `dependabot.yml` |

## Commands

| Command | Use it to |
|---|---|
| `npm run dev` | Work on pages with Next's dev server; the API is not served there |
| `npm run preview` | Build and serve everything, the API included, on `localhost:4183` in the Workers runtime |
| `npm test` | Run all tests once |
| `npm run verify` | Check everything CI checks before a merge: see package.json's `verify`. Run before every commit that changes code |
| `npm run audit [-- --strict]` | Check the dependencies for known vulnerabilities (needs the network) |
| `node scripts/prepare-release.mjs` | Build and check a clean copy of main's commit with no Cloudflare credential in reach, for `promote` |
| `node scripts/promote.mjs [--origin <address>]` | Release what `prepare-release` built and roll back if production is unhealthy; it runs no build |
| `node scripts/health.mjs <url>` | Check a running site |
| `node scripts/rollback.mjs [versionId] [--origin <address>]` | Go back to the previous version |

**A command that holds a Cloudflare credential runs with node itself:**
`node scripts/promote.mjs`, `node scripts/rollback.mjs`, and Wrangler as
`node node_modules/wrangler/bin/wrangler.js`, never through `npm run`, `npx`
or the link in `node_modules/.bin`. npm and npx put `node_modules/.bin`
first on `PATH`, where `npm ci --ignore-scripts` still links every installed
package's bins, so a package's `node`, `git` or `gh` would run in place of
the real one with the token in reach, and a package whose folder sorts
before `wrangler` can take Wrangler's own link. So a package may install a
command the scripts run by name only as its owner in
`scripts/command-owners.json`, and never `node`, a package manager, a shell,
`env`, `git` or Python (`test/scripts/commands.test.ts`; `docs/DELIVERY.md`,
"Commands packages install"). `test/scripts/workflows.test.ts`
holds every workflow job that can see a secret, however a workflow names
it, to this (with `scripts/lib/workflows.mjs`, a copy of the app template's
reader, which parses the workflows: every line of a `run` is
`npm ci --ignore-scripts` or `node scripts/<path>.mjs` with literal
arguments, or the script is reviewed by its SHA-256 and runs only the
runner's programs; only the listed actions; `environment: production`,
where the token lives, deploying from `main` only; no trigger a pull request
starts (`pull_request`, `pull_request_target`, `workflow_run`), and no
workflow so started declares that environment; no checkout but this run's
commit, no download outside
`${{ runner.temp }}`, no `cd`, `working-directory`, `SHELLOPTS`, `PS4`,
`NODE_OPTIONS` or the like, `container`, `services` or `defaults`), then
pins each such job whole by its digest in `.github/workflow-pins.json`
(re-pinning is the owner's approval, never a way to make a check pass; so is an entry in
its `acceptedAdvisories`, which lets `action-tags` pass over one advisory for
one action for up to 30 days, never malware (an expired one is a warning: remove it); a
job whose token can write is pinned whole too (the merge job), and only that
job writes;
`node scripts/workflow-pins.mjs --print` prints the digests, none while a
rule is broken), and holds every file git tracks but tests and dated
records to the node forms, with Wrangler named in prose as Wrangler's
`<command>`.

## How to

**Change the API.** Write the test in `test/worker/` first (`testApp()` and
`stubUpstream()` in `test/worker/helpers.ts` control the clock, the cache and
every upstream answer). Handlers live in `src/worker/routes/`; the upstream
logic stays in `src/lib/`.

**Change a page.** Pages must export statically: no request-time APIs, and a
dynamic route needs `generateStaticParams` and `dynamicParams = false`. Live
data comes from `/api/*` in a client component.

**Change the Australian beaches.** The two data files are built, never edited:
change `scripts/australia-beaches.mjs` (names, what is left out, bays, inlets)
or `scripts/australia-tides.mjs` (gauges), run it with node, and read the diff.
Both ask public services, and neither runs in CI. A slug, once published, is
permanent.

**Change a workflow.** Write the failing test in
`test/scripts/workflows.test.ts` first. Pin each action to a full commit with
its version in a comment.

**Release.** State the rollback first (`node scripts/rollback.mjs`), then, from a
clean checkout of `main` that matches GitHub's and after `node node_modules/wrangler/bin/wrangler.js
logout`, `node scripts/prepare-release.mjs` with no Cloudflare credential in
the environment, then `node scripts/promote.mjs` with the token, and read the JSON lines
they print (`docs/DELIVERY.md`). Once the owner has turned releases on, a
push to `main` releases by itself and the nightly run refreshes what
production runs. A bad commit is fixed by a revert on `main`, after a
rollback.

## Where facts live

- This repository: code, tests, the delivery contract and the engineering
  decisions (the design note).
- The private operations record: where the site is hosted, accounts, DNS, the
  zone route, monitoring, and the cutover and hosting-rollback steps. Do not
  copy those facts here.
- `.claude/context/progress.md`: what is being worked on now. Keep it current
  while you work.
