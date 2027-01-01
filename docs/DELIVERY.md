# Delivery

How Tide & Tumble is checked, released and rolled back, what the free plan
allows, and how contributions reach production. The commands and their
logic come from the Northglass app template; the differences for this app are
in `docs/specs/2026-11-27-workers-hosting.md` ("Release").

This file is public. Accounts, identifiers, DNS, the zone's settings, how the
release credentials are made and kept, and the operator's cutover and
hosting-rollback steps are kept in the private operations record.

## The commands

| Command | What it does | What a pass proves |
|---|---|---|
| `npm run verify` | The steps in package.json's `verify`, in order | The code type-checks and lints, every test passes, the site exports, and the export can be uploaded |
| `npm run audit [-- --strict]` | Asks npm for known vulnerabilities in the dependencies (needs the network) | No production dependency and no high or critical development tool has a known advisory; with `--strict`, no dependency has any |
| `npm run build` | `next build`: the static export in `out/` | The site can be built from this commit |
| `npm run check` | Holds `out/` to what may be uploaded | No dotfile, key or link; the files the checks need are there; every page the sitemap names was exported; within the free plan's file limits |
| `npm run preview` | Builds, then serves the export and the Worker on `localhost:4183` in the Workers runtime | What will be deployed can be tried locally, with the real headers, routing and upstreams |
| `node scripts/prepare-release.mjs` | Builds and checks a clean copy of main's commit with no Cloudflare credential in reach, and records it for `promote` (steps below) | `out/` is exactly the verified build of this commit |
| `node scripts/promote.mjs [--origin <address>]` | Releases what `prepare-release` built (steps below) | Production is serving this commit and is healthy; otherwise it is back on the previous version |
| `node scripts/health.mjs <url>` | Checks a running site | The API is up, the expected version answers, the page is this app's with its security headers, an unknown path is a 404, the data API answers a known station, and the API is fast enough |
| `node scripts/rollback.mjs [versionId] [--origin <address>]` | Sends all traffic back to an earlier version | Production is serving that version and is healthy |

`audit`, `health`, `promote` and `rollback` print one JSON line per check
on stdout and exit 1 on failure; progress goes to stderr. What they print is
scrubbed of email addresses, account ids and the `workers.dev` subdomain,
because this repository's Actions logs are public.

### `npm run verify`

Runs the checks in package.json's `verify` in order and stops at the first failure. `typecheck`
covers the app (`tsconfig.json`), the Worker (`tsconfig.worker.json`, with
the types Wrangler's `types` generates) and the scripts (`tsconfig.node.json`).
The build calls NOAA once per US beach page for its tide table (three tries
each); a beach NOAA cannot answer for gets the "temporarily unavailable" note
and the browser fills the table in. An Australian beach's table is worked out,
with no call.

There is no size or Lighthouse budget yet (the template's `budget`); it is
listed in the design note under "Not in this change".

### `npm run audit [-- --strict]`

Runs `npm audit --json` for all dependencies and again for production ones
only (`--omit=dev`), and prints one JSON line: `ok`, `blocking` and `noted`.
It exits 1 when anything blocks:

- any advisory in a production dependency;
- a high or critical advisory in a development tool;
- with `--strict`, any advisory at all (the daily check).

Moderate, low and info advisories in development tools are listed under
`noted` without failing, because a gate on them can block every pull
request, the fix included; the daily strict check still reports them. It
never passes on no information: it tells npm to ask the registry and which
dependencies to look at, and fails with npm's reason when there is no report.

**The overrides of Wrangler's tools.** miniflare asks for ws 8.23.1, which
has four high advisories (GHSA-25qv-j4h4-x525 and GHSA-8862-65x6-997w are
fixed in 8.23.4, the other two in 8.23.2), and Wrangler, miniflare and
`@cloudflare/workers-utils` ask for undici 8.13.1, which has several that
only undici's own repository lists (fixed in 8.14.1). So `package.json`
overrides miniflare's ws with `^8.23.4` and undici 8.13.1 with 8.14.1 (read
on 2027-01-01). Remove an override when they ask for a fixed release
themselves: delete it, run `npm install`, and check with `npm ls ws undici`
that nothing older is left.

### `node scripts/health.mjs <baseUrl> [--expect-tag <sha>] [--samples 20] [--p95-ms 300]`

1. `GET /api/health` answers 200 with `ok: true`.
2. With `--expect-tag`, the version answering has that git tag
   (`--expect-version <id>` expects a Worker version id instead).
3. `GET /` answers 200, is this app's page, and carries its
   Content-Security-Policy and HSTS headers (from `public/_headers`).
4. `GET /health-check-not-a-page` answers 404.
5. `GET /api/tides?station=8651370`, asked as the site's own pages ask it,
   answers a tide table, or 502
   `upstream_unavailable` (NOAA did not answer the Worker, which is not the
   release's fault); anything else fails. At the `workers.dev` address, where
   the data routes never answer, it must be their 404.
6. The 95th percentile of 20 timed requests to `/api/health` is under the
   limit: one slow outlier is forgiven, two are not.

`--built-within-days <n>` also asks one beach page for its build date
(`<meta name="tide-table-built">`, which `npm run check` requires on every
beach page) and fails when it is older than `n` days.

`--wait-ms <ms>` keeps retrying the first check while a release reaches every
Cloudflare location. A check that Cloudflare's bot protection answers with a
challenge (`cf-mitigated: challenge`) is reported as `"blocked": true`: it
fails, but says nothing about the site's health, and it is not retried.

`/api/health` asks no upstream, and the data check accepts NOAA's outage
passed on: NOAA being down is never a reason to roll a release back.

### `node scripts/prepare-release.mjs`

The build runs project and dependency code, so it runs before, and apart
from, anything that holds the Cloudflare token:

1. Refuses to run while a Cloudflare token or key is in its environment. A
   saved Wrangler sign-in on the machine is a file the build could still
   read, so run `node node_modules/wrangler/bin/wrangler.js logout` before a workstation release, and give
   the token to `promote` alone.
2. Refuses a working tree with uncommitted changes or with files git does
   not fully see (marked assume-unchanged or skip-worktree), and a commit
   that is not main's: on a workstation it fetches GitHub's `main` and needs
   `HEAD` to be it; on GitHub Actions it needs the commit the run is for, on
   `refs/heads/main`. Refuses a commit holding symbolic links.
3. Removes `out/`, makes a clean copy of the commit (a detached worktree in a
   temporary folder), and there runs `npm ci --ignore-scripts` and
   `npm run verify`; no package's install script runs, and nothing in the
   working tree but the commit (an ignored file, an old `out/`) can reach the
   build.
4. Refuses a build with a dotfile, a key-like file or a symbolic link in
   `out/` (`public/.assetsignore` keeps them out of the upload too), copies
   that `out/` here, removes the clean copy, and checks the copy is the same.
5. Runs `npm ci --ignore-scripts` here for the Wrangler `promote` runs, and
   records the commit and a digest of `out/` under `node_modules/.cache/`.

### `node scripts/promote.mjs [--origin <address>]`

`promote` holds the token and runs no build and no npm: Wrangler is the only
package code it runs.

Run it, `rollback` and Wrangler with node itself, as written here: `node
scripts/promote.mjs`, `node scripts/rollback.mjs` and
`node node_modules/wrangler/bin/wrangler.js`, the file the release scripts
themselves run, never through `npm run`, `npx` or the link in
`node_modules/.bin` (after `npm ci --ignore-scripts`, a package whose folder
name sorts before `wrangler`, declaring a program of that name, takes that
link: the review of a private app's #7 and this repository's #21). npm and npx
put `node_modules/.bin` first on `PATH`, and `npm ci --ignore-scripts` still
links every installed package's bins there, a nested dependency's included.
`promote` calls `git` and `gh` by name, and npm starts it as `node`, so a
package's `node`, `git` or `gh` bin would run in their place with the token
in reach. The merge job's lockfile check does not look at bins, so this holds
for every release. `deploy.yml`'s Release step runs the same way (and the
daily check of production, though it names no secret), and
`test/scripts/workflows.test.ts` fails if a step of a workflow job that
names the token, a script or a document gives such a command through npm or
npx.

1. Refuses what `prepare-release` refuses in step 2, and a commit
   `prepare-release` did not record, or an `out/` whose digest changed since.
2. On a scheduled run (the nightly refresh), releases nothing unless
   production runs this commit already, and nothing whose build lacks a
   beach page's tide table; it says why ([The nightly
   release](#releasing-from-github)).
3. Reads the live version, then confirms the address it will check
   (["Where production is checked"](#where-production-is-checked)) before
   anything changes.
4. Uploads a new Worker version, with the export, tagged with the
   12-character commit. If Wrangler names an address for it, Version URLs are
   on in Cloudflare although `wrangler.jsonc` turns them off: it stops, and
   production is unchanged. It stops too if `out/` changed during the upload.
5. Reads production again and, if it changed since step 3 (another release
   is under way), stops; otherwise sends all traffic to the new version.
6. Checks production (`health`), expecting the new version and the commit's
   tag, waiting up to 90 seconds for the release to arrive; if it fails,
   checks once more.
7. If it fails again, rolls back to the version that was live before and
   exits 1, but only while production is still on this release's version.
   A blocked check never causes a rollback: it stops and prints the commands
   to check the new version and to go back.

Version URLs are off (the design note, "Decisions", D3), so production is a new version's first
check: a broken build can serve for up to about three minutes before its
rollback lands.

Each Wrangler call is stopped after two minutes and each request a check
makes after ten seconds, so a stalled API fails the release with the step
named. Every Wrangler call passes `--config wrangler.jsonc`; `promote` and
`rollback` refuse to run while a `wrangler.json` or `wrangler.toml` exists in
the repository or above it. When Wrangler reports a failed deploy, `promote`
asks what is live rather than assume, and says plainly when a version "may be
live and unchecked", with the commands to check it and to go back.

The **first release** is different: Wrangler cannot upload a version of a
Worker that does not exist, so it is one run of Wrangler's `deploy`, checked at the
Worker's `workers.dev` address, which must be named with `--origin`.

`promote` never changes routes, custom domains or DNS, and `wrangler.jsonc`
declares none (a test refuses them).

### Where production is checked

By default at `https://tideandtumble.app`, but only after `promote` has seen
that address answer with the live version, which shows the zone route is
attached and this account serves it. If it answers anything else (the
previous host before the cutover or after a hosting rollback, or nothing
because production is down), `promote` refuses before changing anything.

Then name the Worker's own address: `--origin
https://tide-and-tumble.<account subdomain>.workers.dev`. There the version it
answers with must be one Wrangler can find for this Worker, which it only
can in the right account; when it cannot say (the Worker is down), the
release goes on, since a fix must stay releasable and production's own check
after it would fail in another account. The subdomain is never written into
this repository; the person releasing knows it.

## Rolling back

**Code and pages.** `node scripts/rollback.mjs` sends all traffic back to the newest
version of an earlier commit than the live one, past the live commit's
nightly refreshes (marked "Nightly refresh:"); `node scripts/rollback.mjs <versionId>` to a
named one (`node node_modules/wrangler/bin/wrangler.js versions list --config wrangler.jsonc`). Each
version carries the static export it was uploaded with, so the pages go back
too. It confirms the address first, as `promote` does, then checks the
rollback. When the address answers with another version, it refuses and
prints the commands to roll back by hand once `node node_modules/wrangler/bin/wrangler.js whoami` shows the
right account. When it cannot say which version answers (a release that
broke `/api/health`, which is what a rollback is for), it rolls back the live
version Wrangler reads, with a warning. A rollback is itself a deployment: running it twice returns to
where you started. Without a version it looks only at the 10 most recent
deployments, which is all Wrangler's `deployments list` returns: about a week
of nightly refreshes. To go further back, name the version: `node node_modules/wrangler/bin/wrangler.js
versions list --config wrangler.jsonc` shows the 10 most recent versions and
the dashboard more. Cloudflare keeps the 100 most recent versions; with the
nightly release that is about three months.

There is no data to roll back: the API keeps nothing but caches of public
data, which expire within 75 minutes.

**A bad commit is fixed by a revert on `main`.** A rollback puts an earlier
version live, but `main` still holds the bad commit, and the next push to
`main`, a Dependabot merge or Deploy run by hand, releases it again. The
nightly run never does: it changes nothing while production runs another
commit than `main`'s head, and says so. The daily check fails until
production runs `main`'s head again. So after rolling back, revert the bad
commit on `main` (`git revert`, through a pull request); its release puts
production on `main`'s head again.

**Hosting.** Going back to the previous host is the operator's; the steps are
in the private operations record. That host's Git deployments are off: the
root `vercel.json` sets `git.deploymentEnabled` to false, which it reads from
each pushed commit, so no push or merge deploys there; its last production
deployment stays as the hosting rollback, and removing the file would turn
them on again.

## What the free plan allows

Read from Cloudflare's documentation on November 27, 2026. All Workers in
the account share the Workers limits.

| | Free allowance |
|---|---|
| Static files | Unlimited requests at no cost; 20,000 files per version, 25 MiB each; 100 `_headers` rules |
| Worker requests | 100,000 a day for the whole account, reset at midnight UTC |
| Worker CPU | 10 ms per request |
| Subrequests | 50 per request |
| Worker logs | 200,000 log events a day, kept 3 days (moving to new pricing on December 1, 2026) |

How the app stays inside them:

- Pages, scripts, images and unknown paths are static files: only `/api/*`
  runs the Worker (checked in Wrangler's `dev`; the export holds about 2,700 files,
  80 MB, most of them the 413 Australian beaches').
- A US beach view makes three Worker requests: tides, marine, alerts. An
  Australian one makes one, marine. Caches per
  station keep NOAA, NDBC and NWS calls to one per station per cache period per
  Cloudflare location.
- The heaviest handler work measured is parsing the 300 KB station list once
  per Worker instance (1.3 ms) and a buoy file's newest row, the only part
  read. `marine` makes at most 10 subrequests (up to eight NDBC stations, two
  at the tide gauge; three to PacIOOS for an Australian beach, whose answer all
  the beaches of its stretch of coast share for half an hour), `alerts` 4,
  `tides` 1, plus a cache read and write.
- Per-client limits slow a noisy client (60 tide, 30 marine, 30 alert
  requests a minute, an IPv6 client counted by its /64); a request for an
  unknown station is refused before it counts, and the per-instance cap
  counts only requests that would ask NOAA, NDBC or NWS, not answers from the
  cache. Every request that reaches the Worker still counts against the
  daily allowance, refused or not. Only rules on the zone can
  keep requests from reaching it, and those are the operator's. A patient
  client can still spend the account's allowance, here as through any public
  Worker.
- When the daily allowance is spent, Cloudflare answers `/api/*` with an
  error until midnight UTC (429, or its 1027 page), and the app shows its
  "unavailable" states. Cloudflare's documentation says static files are
  free and unlimited, but does not say outright what a route does with page
  requests once the account's allowance is spent; that is the route's fail
  mode, which the operator sets.
- Invocation logs are off, so a request is not logged; the Worker logs only
  fixed failure labels.
- Workers Cache (`"cache"` in `wrangler.jsonc`) is refused: it would count every
  static file against the daily limit.

## Releasing from GitHub

Three workflows, as in the app template. Each asks for read access to the
repository and no more, except the merge job. Actions are pinned to a commit
with the version in a comment.

**Every pull request and every push to `main` (`ci.yml`).** `npm ci --ignore-scripts`,
`npm run verify`, `npm run audit`. Its second job, `merge-dependabot`, merges a
passing patch or minor npm update that Dependabot opened and pushed, once
releases are automatic, and starts the release with a dispatch (a merge made
with a workflow's token starts no push workflow). Majors, Actions updates, a
minor update below 1.0, an update whose maintainers changed, or one whose
description was cut short wait for review, and so does an update tested on a
`main` that has moved since (it waits for a rebase, whose checks run again);
the run's summary says why. An update that moves the build and deploy
toolchain, what it runs, or an indirect dependency never merges by itself
(the toolchain hold, below).

**The toolchain hold.** As in the app template every Northglass site shares
(its merge job at 4730387), the merge job labels such an update `daily-run`,
making the label if it is missing, and leaves it to the estate's daily run,
which reviews it. It decides from `package-lock.json`, read twice through
GitHub's API as data, with nothing checked out or run: as `main` had it (the
first parent of the commit the checks ran on) and as that commit has it. A
copy whose version, integrity or download source (`resolved`) differs, or
that is added or removed, has moved, and the update is held when what moved
is:

- a toolchain package, at any depth: Wrangler, `@cloudflare/*` (here
  `@cloudflare/vitest-plugin` too), esbuild, workerd, miniflare, Vite,
  Rolldown and Rollup. Wrangler uploads the release in the Release step, with
  the token in reach;
- anything a toolchain package runs: the closure of `wrangler`,
  `@cloudflare/vite-plugin`, `vite`, `esbuild`, `workerd`, `miniflare`,
  `rollup` and `rolldown`, through dependencies, optional dependencies and
  peers, optional peers included: `node-fetch` loads `encoding`, and
  miniflare's `ws` loads `bufferutil` and `utf-8-validate`, whenever they are
  installed, inside the Wrangler upload. The one edge passed over is
  `@cloudflare/workers-utils` to `vitest` (its test helpers alone import it).
  Here the closure is 179 of the lockfile's 616 packages, `ms` and
  `node-fetch` among them. A security update skips the three-day wait and
  names only the package it bumps, so without the closure a bump of `ms`
  would merge and run inside Wrangler, next to the token;
- an indirect update, whatever its name: anything outside the trees of
  `package.json`'s own dependencies that moved;
- a package the update gives a command (`bin`), or whose command it points
  at other code, at any depth: a command
  named like `node` would run in its place in every npm script, with no
  install script, so a person reads what it installs ("Commands packages
  install").

A type package (`@types/*`) is never held. So a direct update merges only
with what its own tree gains or loses, outside the toolchain's: Hono,
Leaflet, Next, React, Vitest and the type packages merge when nothing they
move is the toolchain's. Only the root lockfile is read, so the merge may
change no file but `package.json` and `package-lock.json` (GitHub's
comparison of the two commits, a rename by both its names). The comparison
is what a merge puts on `main` only while `main` is still the first parent
of the commit the checks ran on, so the job merges only then
(`--match-head-commit` pins the pull request's head, not `main`). Each held
package is named in the run's summary, with why: nothing for a toolchain
package, "run by the toolchain", "indirect", "a new or changed command", or "outside the root package
files". A lockfile or comparison that cannot be read leaves the update for
review. `test/scripts/workflows.test.ts` runs the step against stand-in
lockfiles and against this repository's own.

**The release (`deploy.yml`).** On a push to `main`, a dispatch, and every
night at 08:17 UTC, in three jobs, each on a fresh runner. `gate` checks that
the token is set and that the run is for `main`'s head (a run for an older
commit builds and releases nothing). `build`, with no secret, runs
`npm run audit` and `node scripts/prepare-release.mjs` and keeps `out/` and
its record as an artifact. `release` checks out the same commit, installs
with `npm ci --ignore-scripts` and no npm cache, downloads the build into an
empty folder of its own and takes from it only regular files under `out/`
and the one record (`node scripts/take-build.mjs`: a link, a package, a
script or any other path refuses the whole artifact), checks `main`'s head
again (a re-run of a failed release job reuses the gate's answer), and runs
`node scripts/promote.mjs`, the only step that sees the token; promote
re-checks that the record names this commit and that `out/` still has its
digest, and bundles the Worker from this checkout, so the artifact can only
carry static files. Its `Released` step runs only when a version was
released. Releases queue one at a time and are never cancelled halfway.
Without the secret `CLOUDFLARE_API_TOKEN` it prints a notice and does
nothing. Every workflow installs with `npm ci --ignore-scripts`: nothing here
needs an install script.

**Commands packages install.** A package needs no install script to run in
the build: npm links each package's `bin` into `node_modules/.bin` and puts
that folder first on `PATH` for every npm script, so a dependency whose only
feature is `bin: { node: "shim.sh" }` would run in Node's place in every npm
script (the app template's ADR-012, round 8). `test/scripts/commands.test.ts` fails when a
package in any tracked lockfile, at any depth, installs `node`, `nodejs`,
`npm`, `npx`, `pnpm`, `yarn`, `corepack`, `sh`, `bash`, `zsh`, `dash`, `env`,
`git`, `python`, `python3` or `pip`, or a command `scripts/command-owners.json`
lists from a package it does not name as an owner: `next`, `vitest`, `tsc` (`typescript`), `eslint`, `wrangler` and
`esbuild`. A name
counts as npm links it and as `PATH` finds it, in any letter case and without
a Windows launcher's extension; a package is known by its path's name and the
name the lockfile records, and each must be an owner. CI runs the check from a plain node script, `node scripts/check-commands.mjs`,
before `npm run verify`, so a `node` a package installed never runs it. The check is
a copy of the app template's (`scripts/lib/commands.mjs`); the owners file is
a reviewed decision the merge job never merges, and the merge job holds any
update that adds a command a package installs, or changes what one runs.

**The nightly release.** The beach pages carry a tide table built with them.
Visitors' browsers rebuild it for today, but crawlers and readers without
JavaScript see the built one, so the nightly run rebuilds `main`'s head and
releases it through the same checks and rollback: the baked table is at most
a day old (the FAQ states nothing as today's). It only refreshes: when
production runs another commit (a rollback, a failed release) it changes
nothing and says why, so a rollback stays in place until `main` is fixed,
and when NOAA missed a beach during the build it releases nothing, keeping
the tables production has. Its versions and deployments are marked
"Nightly refresh:". If it fails or is turned off, nothing breaks; only the
baked table ages. GitHub disables a public repository's scheduled workflows
after 60 days without activity; Dependabot's daily updates keep it active.

**Every day (`audit.yml`).** At 11:41 UTC: `npm run audit -- --strict`, and,
once releases are automatic, a check that production runs the head of `main`
and that its beach pages were built within two days
(`node scripts/health.mjs https://tideandtumble.app --expect-head
--built-within-days 2`, with node itself): three nightly refreshes in a row
that released nothing fail it. Whether releases are automatic it reads from
the Deploy runs on `main` (a push, a dispatch or the nightly schedule) with
its own read-only token: once any run's Released step has succeeded, they
are. It names no secret. GitHub
emails a failed scheduled run to the person who last changed its `cron` line.
If the zone's bot protection challenges GitHub's runners, the check reports
itself blocked and fails.

**Dependabot (`dependabot.yml`).** Daily, for releases at least three days
old (security updates do not wait). npm's minor and patch updates come in three
groups, `cloudflare` (the deploy toolchain as the app template groups it:
`wrangler`, `@cloudflare/*`, `esbuild`, `workerd`, `miniflare`), `below-one`
(a package below 1.0, whose minor updates wait for review) and the rest. The
Actions updates come together, majors included. npm's majors are not
proposed since January 1, 2027: they had a group of their own, and while its
pull request waited for a person, Dependabot proposed nothing new for any
other package. Once a month, list them with `npm outdated` and take each on
its own branch, with its release notes. Three more holds, each with
its date and reason in the file: the estate-wide TypeScript 7 hold, until the
toolchain supports it; TypeScript from 6.1; and ESLint 10. The 6.1 hold
covers 7 today but goes when typescript-eslint supports 6.1; the estate's
stays until the toolchain supports 7.

### Turning it on

**Where things stand (December 3, 2026).** Steps 1, 2 and 4 below are
done, and the account id's half of step 3, as GitHub's API showed that
day: `main` has the ruleset of step 1, active, with no bypass and the same
rules and checks; the `production` environment deploys from `main` only
and holds the account id as its secret `CLOUDFLARE_ACCOUNT_ID`; the
repository holds no secret of its own; and Dependabot security updates are
on. What is left is the owner's: the token, as the environment's secret
`CLOUDFLARE_API_TOKEN` (made and set as the private operations record
says), then step 5. The steps stay below as the record of how it was set
up.

Until it is done, CI and the daily audit run, the merge job leaves every
update for review, and nothing is released from GitHub. It is the owner's,
done once, after production is reached through the zone route (the release
checks `https://tideandtumble.app`). How the credentials are made and kept
is in the private operations record; the steps on GitHub, in your own
terminal (the arguments with brackets quoted for zsh), are:

1. Protect `main` with a ruleset, before anything else: no bypass, a pull
   request required, and CI's checks required (`verify` and `action-tags`,
   from GitHub Actions). An environment that deploys from `main` refuses a
   branch's job, but not a push to `main` itself, on which Deploy runs with
   the token and with whatever workflow the push brings; this ruleset
   refuses that push.

   ```sh
   gh api -X POST repos/Northglass-Labs/tide-and-tumble/rulesets --input - <<'EOF'
   {
     "name": "main",
     "target": "branch",
     "enforcement": "active",
     "bypass_actors": [],
     "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
     "rules": [
       { "type": "deletion" },
       { "type": "non_fast_forward" },
       {
         "type": "pull_request",
         "parameters": {
           "required_approving_review_count": 0,
           "dismiss_stale_reviews_on_push": false,
           "require_code_owner_review": false,
           "require_last_push_approval": false,
           "required_review_thread_resolution": false
         }
       },
       {
         "type": "required_status_checks",
         "parameters": {
           "strict_required_status_checks_policy": false,
           "required_status_checks": [
             { "context": "verify", "integration_id": 15368 },
             { "context": "action-tags", "integration_id": 15368 }
           ]
         }
       }
     ]
   }
   EOF
   ```

   GitHub's rulesets API (read on 2026-11-30): `name` and `enforcement` are
   required, `~DEFAULT_BRANCH` names `main`, and no `bypass_actors` means
   no one pushes to `main` past it. The `pull_request` rule's five
   parameters are all required (no approval is required: the owner is the
   only reviewer); each check is a job of `ci.yml`, by its name, from
   GitHub Actions (app 15368), so no other app can post a check of that
   name. Check with
   `gh api repos/Northglass-Labs/tide-and-tumble/rules/branches/main --jq '.[].type'`, which lists
   the four rules. The merge job waits for `verify` and `action-tags`
   before it merges, so the ruleset never refuses its merge.

   **What the ruleset does not stop.** It stops a direct push to `main`, not
   a pull request. A pull request runs its own `ci.yml`, so one opened with
   the owner's credentials (every agent's today) can redefine the required
   checks, pass them, and merge itself with no approval. The fix is a
   second identity, and it is the owner's decision: agents open pull
   requests as their own GitHub identity, a bot account or a GitHub App,
   and a CODEOWNERS file requires the owner's review of what releases.
   Adding CODEOWNERS now would hold every agent's pull request, so this
   repository has none yet.

   **A second identity, once the owner says yes.** Commit this as
   `.github/CODEOWNERS`, with `OWNER-LOGIN` replaced by the owner's GitHub login:

   ```text
   # What releases or holds the token needs the owner's review (docs/DELIVERY.md, "Turning it on").
   /.github/ @OWNER-LOGIN
   /.github/workflow-pins.json @OWNER-LOGIN
   /scripts/ @OWNER-LOGIN
   /package.json @OWNER-LOGIN
   /wrangler.* @OWNER-LOGIN
   ```

   Then update the ruleset to require that review, with approval of the
   last push by someone other than its pusher and stale approvals
   dismissed: find its id with
   `gh api repos/Northglass-Labs/tide-and-tumble/rulesets --jq '.[] | select(.name == "main") | .id'`,
   then:

   ```sh
   gh api -X PUT repos/Northglass-Labs/tide-and-tumble/rulesets/<id> --input - <<'EOF'
   {
     "name": "main",
     "target": "branch",
     "enforcement": "active",
     "bypass_actors": [],
     "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
     "rules": [
       { "type": "deletion" },
       { "type": "non_fast_forward" },
       {
         "type": "pull_request",
         "parameters": {
           "required_approving_review_count": 1,
           "dismiss_stale_reviews_on_push": true,
           "require_code_owner_review": true,
           "require_last_push_approval": true,
           "required_review_thread_resolution": false
         }
       },
       {
         "type": "required_status_checks",
         "parameters": {
           "strict_required_status_checks_policy": false,
           "required_status_checks": [
             { "context": "verify", "integration_id": 15368 },
             { "context": "action-tags", "integration_id": 15368 }
           ]
         }
       }
     ]
   }
   EOF
   ```

   GitHub's rulesets API (read on 2026-12-02): `PUT .../rulesets/<id>`
   updates a ruleset with the same fields. Dependabot's npm updates change
   `package.json`, so the merge job's merges would wait for the owner's
   review too, until the owner chooses otherwise.
2. Make the `production` environment deploy from `main` only:
   `gh api -X PUT repos/Northglass-Labs/tide-and-tumble/environments/production -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'`,
   then
   `gh api -X POST repos/Northglass-Labs/tide-and-tumble/environments/production/deployment-branch-policies -f name=main -f type=branch`
   (GitHub's REST API, read on 2026-11-30: the first creates or updates the
   environment, the second names the branch). Check with
   `gh api repos/Northglass-Labs/tide-and-tumble/environments/production/deployment-branch-policies --jq '.branch_policies[].name'`,
   which prints `main` alone. Environment names are not case sensitive: the
   `Production` environment a hosting service made earlier is this one, and
   the `PUT` sets its rules.
3. Put the release credentials in it, as the environment's secrets
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, never repository
   secrets (the commands that set them are in the private operations
   record, as this repository publishes none); then delete the repository
   secret the account id was until now, which any branch's run can read:
   `gh secret delete CLOUDFLARE_ACCOUNT_ID -R Northglass-Labs/tide-and-tumble`.
4. Turn on Dependabot security updates:
   `gh api -X PUT repos/Northglass-Labs/tide-and-tumble/automated-security-fixes`.
5. Run Deploy once on `main`. The merge job merges only once a Deploy run on
   `main` has released, starts the release only when the merge commit's
   parent is the head production was checked against, and passes that head
   to the release, which changes nothing unless production still runs it.

The release credential is an account-owned API token scoped to this one
Worker with the Workers Editor role: it can upload, deploy and roll back
this Worker, and it cannot create or delete a Worker, touch any other
Worker, or change DNS, routes or custom domains. Creating the Worker needs
product-level Workers Admin, so the first release, which creates it, is
made once with a broader credential; every release after it uses the
scoped token. A Wrangler login session cannot be scoped this way.

To undo: first stop merges (`gh workflow disable ci.yml -R Northglass-Labs/tide-and-tumble`, or remove
the merge job in a pull request), then delete the secret
(`gh secret delete CLOUDFLARE_API_TOKEN --env production -R Northglass-Labs/tide-and-tumble`) and revoke
the token.

### Where the release credential reaches

The build runs the code of every package in the lockfile, so it runs in
`prepare-release`, which refuses to start with a Cloudflare credential in its
environment, and installs with install scripts off. `promote` holds the
credential and runs only Wrangler, on the `out/` that was checked. Release
with the token scoped to this Worker (Editor), given to that one command,
never with a Wrangler login session, which cannot be scoped and can change
DNS or routes. Changing a route, a custom domain or DNS needs a zone
permission and is done by hand, never by `promote`.

**Branch runs.** A repository secret is read by every run on every branch:
anyone with write access (the owner, or an agent working with the owner's
credentials) can push a branch whose workflow reads it, and that run starts
before any check can fail it. The pins guard what runs from `main`; the
environment guards the credentials. They are the `production` environment's
secrets, deploying from `main` only, so GitHub refuses a job on any other
branch that names the environment before a runner starts. Only `deploy.yml`'s
`gate` and `release` jobs declare it, and no workflow a pull request starts
names a secret or the environment (the app template's ADR-012).

**Action versions, triggers and scripts.** The pins set each action's
minimum version, and a pin below it fails offline: a downgrade keeps the
job's pin, and an old version's tag is its commit. `ci.yml`'s
`action-tags` job also asks GitHub's advisory database about each pinned
version and fails on any advisory, or any answer it cannot read after
asking again (on a rate limit, a server error or a network error: four
tries, honouring Retry-After, within one 6 min budget for the run, so the
job's own timeout never ends it). An advisory with no fixed version can
be accepted only by the owner, for one action and 30 days at most
(exactly 30 is valid), never malware (by the kind asked for or the advisory's own `type`), in the
pins' `acceptedAdvisories`
(empty; this repository's test holds it to the rules, so a valid entry
needs no change there; a malformed entry, or an expiry on the approval
day, fails `verify`, and an expired one accepts nothing and is a loud
warning there: whoever sees it removes it); the merge
job waits for it. A job that can see a secret runs only on a push to
`main`, a schedule or `workflow_dispatch`: never on `issue_comment`, with
which, in this public repository, anyone who can comment could start a run
on main's ref, nor on `workflow_call` or another trigger. It sets no proxy
or certificate variable (`HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS` and the
like), and no workflow a pull request starts, nor one it calls, names a
secret or the environment. A package script that names Wrangler in any form is exactly one command
of a fixed list (Wrangler's `dev` and `types`, D1's migrations with a bare
`--local`, and one dry-run build), and in a package that names Wrangler no
script holds `$`, a backslash, a backtick or eval. In CI on a pull request, the lines a change adds to a dated record are
read too (a push to `main` is not), and the instruction checks read every
tracked file but an explicit exclusion list, a file named for
instructions (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md` and their variants
such as `AGENTS.override.md`, `README*`, `SKILL.md`, `*.instructions.md`,
`*.prompt.md`) wherever it sits but
under `fixtures/`, and everything under `.claude/`, `.cursor/`,
`.vscode/`, `.devcontainer/`, `.agents/`, `.codex/` and `.gemini/`. That layer is best effort: a
command built at run time, a file named as an image or an archive, and a
push to `main` are not read (the app template's DELIVERY.md and ADR-012,
rounds 5 and 6, and the follow-up). The token rests on the pins, the environment and the tag
and advisory checks, not on it. A job whose token can write is privileged
too, and pinned whole (the merge job); every workflow declares permissions
that read at most, and only `ci.yml`'s `merge-dependabot` writes; a
workflow runs only on `pull_request`, `push`, `schedule` and
`workflow_dispatch`, and a job a pull request starts declares no
environment; the pins file is canonical JSON, read strictly; and a token
GitHub refuses is dropped for the public data the online checks read
(the app template's ADR-012, December 3, 2026). An action listed twice in
the pins' `actions` fails too: a later entry could lower its minimum (round 8). An action is written in lower case, with no empty, `.` or `..` part, and
listed once (its identity is its lower-cased name); its advisories are asked
for under that name and under GitHub's own for its repository (round 9).
Each package script says only what the app template's allowlist lets it
(its ADR-012, rounds 10 to 12): owned commands, the shell builtins `echo`,
`false`, `test` and `true`, `node` with a repository file straight
after it (an owned `tsx` the same way), and npm as `npm run <script>`,
`npm test`, `npm ci --ignore-scripts` or `npm --prefix <package directory>
run <script>`; no variable, no path in `node_modules`, no data: URL, no
option Node takes that loads or runs code (`--import`, `--require`, `-r`,
`--eval`, `-e`, `-p`, `--inspect`, `--execArgv` and the like) on any
command, Vitest's `--typecheck.checker` only as an owned `tsc` or
`vue-tsc`, and nothing but a word's characters (no `%`) and `&&`, `||`,
`;` and `|`. No package directory holds an `npm-shrinkwrap.json`, which
`npm ci` would install from instead of `package-lock.json`. CI's verify job runs the check as exactly
`{ run: node scripts/check-commands.mjs }`, after the installs and before
`npm run verify`, with no `uses:` step between, as the commands test holds
it. So `typecheck` writes `tsc --project`, not
`tsc -p`. `scripts/check-commands.mjs`, run with node in CI, reads every package directory's scripts, so CI
refuses one before npm runs it. The copies of the module's files name no private repository
of the estate (`name-rules.test.ts`, the app template's ADR-012, rounds 9 and
10): the text made canonical, a distinctive name found even inside another word.

## Version URLs and the workers.dev address

Version URLs are off (`"preview_urls": false`, written out; the design note, D3): no
version answers at an address of its own, so no superseded version stays
callable. The Worker's own `workers.dev` address stays on: the first release,
and a release while production cannot answer, are checked there. It serves
the same pages with `X-Robots-Tag: noindex`, and its API answers only
`GET /api/health`; the data routes answer only at `APP_ORIGIN`
(`https://tideandtumble.app`), behind the zone's security settings and cache.

## Reaching production

Production is reached through a Workers route on the site's own zone, and
`www` redirects to the apex. The operator sets both up outside this
repository. Nothing here can attach, move or remove them: `wrangler.jsonc`
declares no route or domain, and the release credential has no zone
permission. The cutover and hosting-rollback steps are in the private
operations record.

## Contributing and the release gate

1. Work on a branch and open a pull request into `main`.
2. Keep third-party assets limited to CC0, MIT, Apache, or public-domain
   material and update the relevant `CREDITS.md`.
3. `npm run verify` and `npm run audit` must pass on the reviewed commit; CI
   runs both.
4. Try the changed flows with `npm run preview`: accessibility, responsive
   layout, reduced-motion behaviour, and source attribution.
5. Merge only the reviewed commit. A merge to `main` is a release once
   releases are automatic.

Contributors do not need production access. Questions and suspected security
issues go to [hello@northglass.io](mailto:hello@northglass.io).

## What stays out of this repository

Safe public facts: the framework, the Node version, the site's address, the
public data providers, the commands and checks, and the decisions in
the design note's Decisions section. Never commit or publish:

- provider account, zone, route, team, project or tenant identifiers, or the
  account's `workers.dev` subdomain;
- tokens, session material, or where credentials are kept;
- DNS, registrar, nameserver, zone record or certificate administration;
- hostnames or paths used only for administration;
- incident notes, the cutover and hosting-rollback steps, recovery procedures
  and operator workarounds.

`test/app/opsec.test.ts` scans every tracked file (or, in an exported copy,
every file git would not ignore) for what these look like when they leak:
32-character ids, the `workers.dev` subdomain, commands that store a
credential, zone settings, rule syntax and request thresholds. It cannot read
prose: a sentence that describes the private record in other words passes,
so review holds the rest of the boundary.

## Known issues

- **ESLint 9** is out of upstream support; ESLint 10 is held until
  `eslint-config-next`'s plugins support it.
