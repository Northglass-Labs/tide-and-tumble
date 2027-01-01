# Progress

The shared, public handoff record for this repository. Operations detail
(accounts, DNS, the cutover steps, monitoring) belongs in the private
operations record, never here (the 2026-08-10 boundary).

## Where things stand (2027-01-01)

- **Australia's South Coast:** 413 beaches, tides predicted on the device, NOAA's
  offshore conditions, metric, no warnings and the page says so. The reasons are in
  `docs/specs/2026-12-26-australia-south-coast.md`. Live since 2026-12-26 (#40).
- **Their UV index** (`feat/australia-uv-index`): from MET Norway, whose terms the owner accepted on 2026-12-26 (design
  note, A7). Merging it does not put it live: releases are by hand (below).
- **January's security update:** Next.js 16.5.3, hono 4.13.28, Wrangler 4.173.1, and every tool with a known advisory on a fixed
  release. npm's majors have no Dependabot group any more: its open request had held back every other new update.
- **Live:** `GET /api/health` shows the running `version.tag`.
- **Module:** the repository carries copies of some release-module files from the template's round 13 (`71c05b2`,
  #33), with headers naming it, and the names scan's list as of 2026-12-26. It is not a full module sync.
- **Releases are not automatic yet.** Deploy needs the owner to add the app's Cloudflare deploy token. No token
  exists, so a green Deploy run that lasts seconds released nothing.
- **Automation that runs:** CI, Dependabot, the merge job (it merges a passing patch or minor update only after a
  Deploy run has really released, so it holds everything today), the daily strict audit and the lockfile command check.
- **Not running:** the estate's daily run, which takes majors, toolchain and indirect updates. It waits for the
  owner's alert tokens, so held updates accumulate until somebody
  reviews them.
- **Waiting on the owner:**
  - a real-iPhone spot check (calendar wheel, hero swipe, safe area).
- **Hosting facts** stay in the private operations record, never here.

## History

Everything below was written at the time it is dated and is not the current state. "Active", "Next" and "Known
issues" in an old section mean then. Merged work is not pending; the station time-zone and NDBC fixes listed as
known issues were done in #20.

## Earlier objective (2026-12-03): commands packages install, and the reviews' small fixes

On `fix/command-shadowing`, from main (`f93fa2d`); the reader, the pins command, the command check and their tests
copied from the template's `cbc1d4b` (#27, round 12). Test first:
- `scripts/lib/commands.mjs` (a copy): `node`, the package managers, the shells, `env`, `git` and Python from no
  package; each command `scripts/command-owners.json` lists from its owners only, a package known by its path's name
  and its recorded name; `test/scripts/commands.test.ts` holds the owners file to every command a package script runs,
  and every tracked lockfile to it. CI runs that test with node directly.
- The merge job holds an update that adds a command (`bin`) or changes what one runs (re-pinned, a credentials change for the owner).
- An action listed twice in the pins fails; per-test timeouts on the workflow tests that run a step's script.
- Round 9 (the round-8 bypass review's HOLD): an action's identity is its lower-cased name (duplicates, minimums,
  the one-commit rule); a `uses` not in lower case or with an empty, `.` or `..` part fails; advisories are asked
  under the lower-cased name and GitHub's `full_name`; a package script that could hide a command fails the
  owners file's test; the command check runs from `scripts/check-commands.mjs` in CI.
- The round-8 correctness review, folded in: the copied module files name no private repository (their headers
  drop the template's repository name; `name-rules.test.ts` holds it, names as SHA-256); `find -exec` refused;
  "adds a command or changes what one runs"; this public repository's own mentions of a private app reworded.
- Round 10 (the round-9 reviews): each package script says only what the template's allowlist lets it
  (`scriptProblems`), in this repository's own commands test and in `scripts/check-commands.mjs`, which reads
  every package directory's scripts before npm runs one; the copied name scan rebuilt (canonical text, distinctive
  names found inside other words, a staleness check where GitHub lists the private repositories).
- Round 11 (the round-10 bypass review's HOLD): no `%`, no data: URL, no option Node takes that loads or runs
  code on any command, no `execArgv`; an owned `tsx` held to node's rule; the owners file refuses the shell's own words,
  and the reader all but the five builtins; `scripts/check-commands.mjs` applies it before npm runs a script. `typecheck` now writes
  `tsc --project` for `tsc -p`.
- Round 12 (the round-11 bypass review, the last round that holds the set): an `npm-shrinkwrap.json` refused;
  Vitest's `--typecheck.checker` only as an owned `tsc` or `vue-tsc`; `printf` left the builtins; the commands test pins
  CI's check step (exactly `{ run: node scripts/check-commands.mjs }`, no `uses:` step between the installs and it).
- For review; not merged.

## Done (2026-12-03): privileged jobs, permissions, triggers, the pins file, a refused token

On `fix/privileged-jobs`, from main (`8272069`); the reader, its test and the pins command copied from the template's `e4471ea` (#26). Test first:
- A job whose token can write is privileged and pinned whole: `ci.yml merge-dependabot` gets its pin (a credentials
  change the owner approved on 2026-12-03 for this round). Every workflow declares permissions that read at most;
  only `ci.yml`'s `merge-dependabot` writes, its scopes written out.
- Triggers: only `pull_request`, `push`, `schedule` and `workflow_dispatch`; a job a pull request starts declares no
  environment.
- The pins file is canonical JSON, read strictly (no key twice, no `__proto__`, no job twice).
- A token GitHub refuses is dropped for the public data the online checks read, the answer judged the same.
- DELIVERY.md, AGENTS.md: the same. DELIVERY.md's "Turning it on" says what GitHub showed on 2026-12-03: the ruleset,
  the environment, the account id as its secret and security updates are there; the token and step 5 are left.
- For review; not merged.

## Done (2026-12-02): the second review's three changes (app template, ADR-012)

On `fix/accepted-advisory-review`, from main after #27 merged as `0874a3f`. Test first:
- The reader, its test and the pins command copied from the template's `7a1807d`: an entry whose expiry is its approval day is refused (a test that kills the one surviving
  mutation); an advisory whose own `type` is malware is malware, whatever kind was asked for.
- The workflow test holds the pins' accepted list to its rules instead of requiring it empty: a valid owner-dated
  entry passes, an invalid one fails (shown with a valid entry added for the run, then removed).
- DELIVERY.md: the same. For review; not merged.

## The follow-up's review round (2026-12-02, app template #24, ADR-012)

On `fix/token-rule-followup` (#27), after both reviews held the follow-up. Test first:
- The reader, its test and the pins command copied again from the template's #24: the accepted list is never
  consulted for a malware advisory, and `verify` refuses an entry whose reason says malware; `AGENTS.override.md` and
  the other agents' variants are read wherever they sit but under `fixtures/`; approval today and expiry today
  accept, exactly 30 days is valid; one 6 min budget for the online run, the 1/2/4 s backoff as a floor, the primary
  rate limit named with its reset; an expired entry is a loud warning in `verify`, not a failure; a list that is not a
  list fails.
- The pins CLI tests: a primary rate limit, the budget against the job's 10 min, an expired entry's warning, a list
  that is not a list, and malware never accepted, in a copy of the repository's scripts and workflows.
- DELIVERY.md and AGENTS.md: the same.
- For review; not merged.

## The follow-up (2026-12-02): the token-step rule, follow-up (app template #24, ADR-012)

#23 merged as `1d8c078`; on `fix/token-rule-followup` from `main`. Test first:
- The reader, its test and the pins command copied from the template's `467c2ff`: a file named for instructions (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`,
  `README*`, `SKILL.md`, `*.instructions.md`, `*.prompt.md`) is read wherever it sits but under `fixtures/`, and
  `.agents/`, `.codex/` and `.gemini/` always; `action-tags` asks GitHub again on a rate limit, a server error or a
  network error (four tries, Retry-After honoured) before it fails closed; the pins' `acceptedAdvisories` (empty) takes
  an owner-approved, dated entry for one advisory and one action, 30 days at most, and an expired or malformed entry
  fails `verify`.
- The pins CLI test: a 503 asked again passes, four 502s in a row fail the check; the accepted list is empty.
- DELIVERY.md and AGENTS.md: the same, and that the list is the owner's.
- For review; not merged.

## Round 6 (2026-12-02): the token-step rule, round 6 (app template #22, ADR-012)

The review found the token's controls holding; its holes were in the instruction layer, now closed with whole rules
and left as best effort. Same branch, test first:
- The reader, its test and the pins command re-copied from the template's `9e3e186`: a package script that names Wrangler in any form is exactly one command of `WRANGLER_SCRIPTS`; a package
  that names Wrangler holds no `$`, backslash, backtick or eval in any script; dated records are read with
  `git diff --text`, their names from `--name-only -z`; the instruction checks read every tracked file but an explicit
  exclusion list (`.claude/`, `.cursor/`, `.vscode/`, `.devcontainer/` always).
- DELIVERY.md: the package-script sentence, and the instruction layer's residual.
- package.json: `preview` runs the build, then `preview:worker` (Wrangler's `dev` alone). "Turning it on" says what the ruleset does not stop (a self-merged pull request), and gives the second identity's CODEOWNERS and ruleset update for when the owner says yes; no CODEOWNERS now.

## Round 5 (2026-11-30, night): the token-step rule, round 5 (app template #22, ADR-012)

The bypass review's downgrade (download-artifact v8.0.2 to v4.1.2, a zip-slip advisory) passed the tests, the pins and
the tag check. Same branch, test first:
- The reader, its test and the pins command re-copied from the template's `57e9367`: each action has a minimum version in `.github/workflow-pins.json` (a pin below it fails offline), and
  `action-tags` asks GitHub's advisory database about each pinned version; a job that can see a secret runs only on a
  push to main, schedule or workflow_dispatch; the pull-request rule holds through `uses:`; proxy and certificate
  variables are refused; no package script runs Wrangler through npx or with a command that changes production; in CI
  on a pull request the lines a change adds to a dated record are read (verify fetches two commits deep).
- `ci.yml`: the tag check's step also asks the advisories (re-pinned), and the merge job waits for `action-tags`.
- Tide is public, so it can set a ruleset: no residual here (the step below closes a direct push to main).
- DELIVERY.md "Turning it on" starts with a ruleset on main (no bypass; pull requests and the verify and action-tags checks required), the exact gh api call checked against GitHub's rulesets REST docs; this public repository can set one.

## Round 4 (2026-11-30, evening): the token-step rule, round 4 (app template #22, ADR-012)

The coordinator's E1 and E2. Same branch, test first:
- The reader re-copied from the template's `fe5c2c3`: a job that can see a secret declares `environment: production`,
  and no workflow a pull request starts (`pull_request` too) has such a job or declares that environment.
- `deploy.yml`'s `gate` and `release` declare it. `audit.yml`'s production job no longer reads whether the secret is
  set: it reads the Deploy runs on `main` (push, dispatch and the nightly schedule) with its own read-only token, and
  a run whose Released step succeeded makes releases automatic. It names no secret, so it is no longer pinned.
  Re-pinned.
- DELIVERY.md "Turning it on": make `production` deploy from `main` only (the `Production` environment a hosting
  service made is the same one: names are not case sensitive), put the token and the account id in it, delete the
  account id's repository secret. "Where the release credential reaches" names branch runs.

## Round 3 (2026-11-30, later): the token-step rule, round 3 (app template #22, ADR-012)

Both round-2 reviews held. Same branch, test first:
- `scripts/lib/workflows.mjs`, `test/scripts/workflow-rules.test.ts` and `scripts/workflow-pins.mjs`: copies of the
  template's at `b1bb4f7`: every job that can see a secret pinned whole in `.github/workflow-pins.json`, `ci.yml`'s
  new `action-tags` job (each action's version tag is its commit, online), and the new refusals.
- `scripts/health.mjs --expect-head` and `scripts/take-build.mjs --from-runner-temp build` read the commit and the
  runner's folder themselves, so their lines are literal; the `promote`, `rollback` and `health` npm scripts are
  gone; `npm run check:workflows` in `verify`. The spec round 1 and 2 reworded is restored as written.

## Round 2 (2026-11-30): the token-step rule (app template #22 revised, ADR-012)

Both reviewers held the first round: its reader read workflow YAML as text. Same branch, test first:
- `scripts/lib/workflows.mjs` and `test/scripts/workflow-rules.test.ts`: copies of the template's new reader and its
  test at `5a2c6c3` (parsed with `yaml` 2.9.1, now a pinned development dependency; a whole-line allow-list in jobs
  that can see a secret; reviewed scripts pinned by SHA-256; listed actions only). `secret-env.mjs` is already the
  template's current copy.
- `test/scripts/workflows.test.ts`: `TOKEN_JOB_RULES` (three actions, six reviewed scripts, each read first) and the
  review's cases on the real `deploy.yml`; the docs check over every tracked file but tests (13 hints reworded).
- The token jobs' setup-node write `package-manager-cache: false`.

## Round 1 (2026-11-29, late): the token-step rule's four gaps (app template #22, ADR-012)

Branch `fix/token-step-rule` from `origin/main` `0563a08`; a pull request, merged by the coordinator. No release. The
review of a private app's #7 and this repository's #21 found the step check a list of npm subcommands (`npm -s run`, `node --run` passed),
token jobs found by the text `secrets.CLOUDFLARE` (`toJSON(secrets)`, and here a workflow-level `env`, passed), the
docs check two spellings, and the printed path to Wrangler's link in the `.bin` folder takeable.

- `scripts/lib/workflows.mjs` and `secret-env.mjs`: copies of the app template's module files at `c674013`, with their
  tests (`test/scripts/workflow-rules.test.ts`, `secret-env.test.ts`), until this repository adopts the module.
- `test/scripts/workflows.test.ts`: the jobs that can see a secret, found however a workflow names one; every step of
  them held to the rule; the existing docs check now also refuses every launcher with flags and any `.bin` path.
- The release scripts and the docs print `node node_modules/wrangler/bin/wrangler.js` and `node scripts/health.mjs`;
  `public/.assetsignore`'s comment no longer names npm's promote script.

## Done (2026-11-29): the app template's toolchain hold, merged as #21

Port the Dependabot merge-job protections of the app template's `main`
(`4730387`, its #14) into `ci.yml` and `dependabot.yml`, so a merge never
runs an unreviewed package beside the release token (branch
`dependabot-toolchain-hold`, draft pull request; the coordinator gets it
reviewed and merges it). The release credential waits for it.

Done:
- The toolchain step (`id: toolchain`), the template's as it is: both
  lockfiles read through `gh api`, the closure of the toolchain roots (179 of
  616 packages here), indirect updates, `resolved` counted, `@types/*` never
  held, any file but the root package files held. The `daily-run` label step,
  the merge condition, the summary's lines.
- The template's "Check that main has not moved" step, which the merge
  condition now needs: the lockfile comparison is what a merge puts on
  `main` only while `main` is still the tested merge's first parent.
- Kept as this repository's own: `needs: verify`, the paginated releases
  check with the production check, the release step's parent check, the
  below-1.0 step, Node 26, a five-minute job.
- `dependabot.yml`: daily, three-day cooldown, the `cloudflare` group first,
  the estate-wide TypeScript 7 hold (dated, in this repository's form).
- Tests first: 25 failed before the change; all pass after. The opsec test
  passes (no private names; the template's wording adapted).
- Docs: `docs/DELIVERY.md` (the toolchain hold), the design note (D6, a
  decision on the hold).
- After review: the design note gives the real reason Next is no toolchain
  root (neither it nor React runs beside the token), and a real-lockfile test
  pins Next and React patches to merge.
- After review: every command that holds a credential runs, is printed and
  is documented with node itself (`node scripts/promote.mjs`,
  `node scripts/rollback.mjs`, then the link to Wrangler in the `.bin` folder), never through
  `npm run` or `npx`, which put `node_modules/.bin` first on PATH; the daily
  production check runs `node scripts/health.mjs`. Tests first (6 failed).

Next: review and merge (coordinator).

## Earlier objective (2026-11-27, merged as #18 and #20)

Move Tide & Tumble from a Next.js server deployment to Cloudflare Workers on
the free plan, and bring the repository to the Northglass app standard
(branch `feat/workers-hosting`, draft pull request). The release and the
cutover are the operator's, after an adversarial review.

## Plan and state (2026-11-27)

1. Design note with its Decisions section: done
   (`docs/specs/2026-11-27-workers-hosting.md`; no `docs/adr`, by the
   repository's boundary).
2. Dependencies: done. Node 26; lottie-react 3, motion 14, @types/node 26,
   jsdom 31, vitest 5 taken; TypeScript held below 6.1 (6.0 taken) and
   ESLint 10 held, both pinned in `dependabot.yml` with the reason; the
   minimatch alert (GHSA-g3hv-75wg-m249) cleared by typescript-eslint 8.74;
   `npm audit` reports nothing.
3. API Worker: done (`src/worker/`): tides, marine, alerts by station id,
   Cache API per station, data only at `APP_ORIGIN`, per-client limits.
4. Static export: done. No live data baked into pages; the tide table is
   rebuilt in the browser; the nearest station is computed on the device;
   the privacy page says so.
5. Release commands, headers, build check: done (from the app template, with
   Version URLs off and production checked only once confirmed).
6. `.github/`: done (CI with the audit and the Dependabot merge job, Deploy
   with a nightly release, the daily Audit, grouped Dependabot).
7. Docs: done (`AGENTS.md`, `CLAUDE.md`, `docs/DELIVERY.md`, README).
   `DEPLOYMENT.md` is folded into `docs/DELIVERY.md`.
8. Review fixes (2026-11-27): done. The 2026-08-10 boundary kept (no
   `docs/adr`; decisions in the design note), operator detail out of the
   public docs; alerts say when NWS did not answer in full; the account id is
   a secret; the build runs in `prepare-release` without the token and
   `promote` runs only Wrangler; the nightly run only refreshes what
   production runs; the release check asks the data API; the limiter, the
   merge gate, the FAQ, the Lottie chunk, `/_not-found` and single-flight
   refreshes fixed; weak tests pinned. Not done here: one API request per
   beach view (a follow-up, in the design note).
9. Round-2 fixes (2026-11-27): done. Deploy is three jobs (gate; build with
   no secret; release on a fresh runner with the build as an artifact); the
   merge gate passes over runs that released nothing and merges only while
   production runs main's head; the page says it is checking NWS warnings
   (also without JavaScript) and gives up after ten seconds; old Surf Zone
   Forecasts are ignored; unknown stations are refused before counting and
   only upstream calls take the shared cap; the opsec scan reads tracked
   files with high-signal patterns everywhere; the daily check fails when
   the beach pages are more than two days old.
10. Round-3 fixes (2026-11-27): done. The release job downloads the build
    into an empty temporary folder and takes only out/'s regular files and
    the record (scripts/take-build.mjs); it checks main's head again just
    before Release; the merge job starts a release only when the merge
    commit's parent is the head it checked; the opsec canaries are made-up
    text, and the git comparison is skipped in an export; the page says when
    NWS has no rip-current forecast for today; the shared cap's 429 carries
    Retry-After; the checking line is hidden without JavaScript.
11. Before merge (2026-11-27): done. The root vercel.json sets
    git.deploymentEnabled to false, so no push or merge deploys to the
    previous host (checked: no Vercel status or deployment on the heads that
    carry it); its last production deployment stays as the hosting
    rollback. The docs describe the release token as scoped to this one
    Worker with the Editor role; the first release, which creates the
    Worker, needs product-level Admin once.

## Verification

- `npm run verify` passes locally after the review fixes (see the pull
  request for the count), and in a clean detached copy of the commit
  installed with `npm ci --ignore-scripts`: no install script is needed.
- Headless Chrome against `npm run preview`, fresh profile: home, a beach
  page, a region hub and the privacy page load with no console message (no
  CSP refusal, hydration error or failed fetch); the beach page rendered the
  live tide state, buoy conditions and the 30-day table.
- `npm audit`, all dependencies and production only: no advisories.
- `npm run preview` (Wrangler's `dev`): pages, headers, the 404 page and the API
  against the real NOAA, NDBC and NWS answer as expected; a path matching no
  file never runs the Worker.

## Next (as of 2026-11-27)

- The coordinator's re-review of the fixes.
- The operator's first release to the Worker's `workers.dev` address
  (`node scripts/prepare-release.mjs`, then
  `node scripts/promote.mjs --origin <address>`), the cutover, the hold, then
  turning on releases from GitHub (`docs/DELIVERY.md`, "Turning it on").
- Follow-ups: one API request per beach view; `workers_dev: false` after the
  cutover; the station time-zone and NDBC fixes below.

## Known issues (as of 2026-11-27; fixed in #20)

- Every station uses `America/New_York` for "now", so Gulf and Pacific beaches
  show the live tide state one to three hours off.
- NDBC coastal stations with lettered ids are requested in lower case and
  answer 404, so they never contribute conditions; their files also exceed
  the 256 KB read cap, so the reader should stop at the first data row.
- From before: the owner's real-iPhone spot check (calendar wheel, hero swipe,
  safe area) is still open.

## Follow-up (2026-11-27, after the merge of #18 at 52a7f98)

Branch `fix/stations-ndbc-rip`, from origin/main:

1. Station time zones (src/lib/time-zones.ts): done.
2. NDBC: upper-case ids, first data row only, wave buoys among candidates: done.
3. Rip forecast: "today" only for the zone's own risk, "none" otherwise, Low shown: done.
4. A merge's release carries the head the merge job checked and refuses if production moved: done.
5. workers.dev stays on, for releasing or rolling back while production's health check is broken (design note, "Decided after the cutover").

