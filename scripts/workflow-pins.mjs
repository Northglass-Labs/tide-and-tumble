#!/usr/bin/env node
/**
 * node scripts/workflow-pins.mjs [--print | --online]
 *
 * A copy of the app template's scripts/release/workflow-pins.mjs at 2678f61, with this repository's paths. Checks the
 * workflows against the token rule and the pins in .github/workflow-pins.json (the app template's ADR-012), offline, and
 * prints one JSON line. Exits 1 with every problem, one sentence each, if anything is wrong.
 *
 *   (none)     The rule, every job's pin, and every action pinned to a commit with its full version in a comment, the
 *              same commit wherever it is used, at or above the minimum version the pins set for it. That each
 *              version's tag is that commit, and that no advisory affects it, is asked of GitHub online, in CI:
 *              ci.yml's action-tags job runs this with --online.
 *   --print    The digest of every job held to the rule, as the workflows now stand, for a person to review and pin:
 *              none while any rule is broken, so a re-pin cannot bless what the rule refuses. It writes nothing.
 *              Pinning again is a change the owner approves.
 *   --online   The offline check, then each action's tag asked of GitHub's API (GH_TOKEN, when set, is sent; a public
 *              action needs none): the tag must be the pinned commit, an annotated tag peeled. Then GitHub's advisory
 *              database, for each pinned version (GET /advisories, ecosystem actions, every kind of advisory): any
 *              advisory not withdrawn fails it, but one the owner has accepted for that action in the pins'
 *              acceptedAdvisories, until its expiry (30 days at most). Each request is made again on a rate limit, a
 *              server error or a network error, up to four times in all, waiting what Retry-After says (`retrying`);
 *              any answer it still cannot read fails it.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { actionAdvisoryProblems, actionRefs, actionTagProblems, printablePins, readPins, readWorkflows, retrying, workflowProblems } from "./lib/workflows.mjs";

/** The repository this script is in: one folder up. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * GET on GitHub's REST API, with the job's token when one is set, once: its answer, with its Retry-After header.
 *
 * @param {string} path
 * @returns {Promise<{ status: number, json?: unknown, retryAfter: string | null }>}
 */
async function githubApiOnce(path) {
  /** @type {Record<string, string>} */
  const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "workflow-pins" };
  if (process.env.GH_TOKEN) {
    headers.authorization = `Bearer ${process.env.GH_TOKEN}`;
  }
  const response = await fetch(`https://api.github.com${path}`, { headers, redirect: "error", signal: AbortSignal.timeout(30_000) });
  const text = await response.text();
  const retryAfter = response.headers.get("retry-after");
  try {
    return { status: response.status, json: JSON.parse(text), retryAfter };
  } catch {
    return { status: response.status, retryAfter };
  }
}

/** GET on GitHub's REST API, asked again on a rate limit, a server error or a network error (`retrying`). */
const githubApi = retrying(githubApiOnce);

/**
 * @param {string[]} problems
 */
function fail(problems) {
  console.log(JSON.stringify({ ok: false, problems }));
  for (const problem of problems) {
    process.stderr.write(`workflow-pins: ${problem}\n`);
  }
  process.exitCode = 1;
}

try {
  const [mode, ...rest] = process.argv.slice(2);
  if (rest.length > 0 || (mode !== undefined && mode !== "--print" && mode !== "--online")) {
    throw new Error("Usage: node scripts/workflow-pins.mjs [--print | --online]");
  }
  const workflows = readWorkflows(ROOT);
  const pins = readPins(ROOT);
  if (mode === "--print") {
    const printed = printablePins(workflows, pins);
    if (printed.problems.length > 0) {
      fail(printed.problems);
    } else {
      console.log(JSON.stringify({ ok: true, jobs: printed.jobs }));
    }
  } else {
    const problems = workflowProblems(workflows, pins);
    const refs = actionRefs(workflows);
    if (mode === "--online" && problems.length === 0) {
      problems.push(...(await actionTagProblems(refs, githubApi)), ...(await actionAdvisoryProblems(refs, githubApi, { accepted: pins.acceptedAdvisories })));
    }
    if (problems.length > 0) {
      fail(problems);
    } else {
      console.log(
        JSON.stringify({
          ok: true,
          workflows: workflows.length,
          jobs: Object.keys(pins.jobs).length,
          actions: refs.map(({ action, sha, version }) => `${action}@${sha} # ${version}`),
          tags:
            mode === "--online"
              ? "each version's tag is its pinned commit"
              : "not checked here: CI's action-tags job asks GitHub that each version's tag is its pinned commit (--online)",
          advisories:
            mode === "--online"
              ? `no advisory in GitHub's database affects any pinned version${pins.acceptedAdvisories.length > 0 ? ", but those the owner has accepted until a date (accepted)" : ""}`
              : "not checked here: CI's action-tags job asks GitHub's advisory database about each pinned version (--online)",
          // What the owner has accepted, each until its date: none by default (ADR-012).
          accepted: pins.acceptedAdvisories.map((entry) => {
            const { advisory, action, expires } = /** @type {Record<string, unknown>} */ (entry);
            return `${String(advisory)} for ${String(action)} until ${String(expires)}`;
          }),
          pins: join(".github", "workflow-pins.json"),
        }),
      );
    }
  }
} catch (error) {
  fail([error instanceof Error ? error.message : String(error)]);
}
