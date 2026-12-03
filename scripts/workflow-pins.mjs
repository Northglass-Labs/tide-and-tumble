#!/usr/bin/env node
/**
 * node scripts/workflow-pins.mjs [--print | --online]
 *
 * A copy of the app template's scripts/release/workflow-pins.mjs at 7a1807d, with this repository's paths. Checks the
 * workflows against the token rule and the pins in .github/workflow-pins.json (the app template's ADR-012), offline, and
 * prints one JSON line. Exits 1 with every problem, one sentence each, if anything is wrong. An accepted advisory past
 * its expiry is a warning, not a problem: on stderr, and as an annotation in GitHub Actions.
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
 *              acceptedAdvisories, through its expiry day (30 days at most), and never a malware advisory. Each
 *              request is made again on a rate limit, a server error or a network error, four tries at most, and all
 *              of them share one budget of 6 min (`retrying`): giving up, the check fails, naming what GitHub last
 *              answered.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  acceptedAdvisoryWarnings,
  acceptingEntries,
  actionAdvisoryProblems,
  actionRefs,
  actionTagProblems,
  GITHUB_API_TIMEOUT_MS,
  printablePins,
  readPins,
  readWorkflows,
  retrying,
  workflowProblems,
} from "./lib/workflows.mjs";

/** The repository this script is in: one folder up. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * GET on GitHub's REST API, with the job's token when one is set, once: its answer, with the headers that say when to
 * ask again (Retry-After, and the primary rate limit's x-ratelimit-remaining and x-ratelimit-reset).
 *
 * @param {string} path
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<import("./lib/workflows.mjs").ApiAnswer>}
 */
async function githubApiOnce(path, options = {}) {
  /** @type {Record<string, string>} */
  const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "workflow-pins" };
  if (process.env.GH_TOKEN) {
    headers.authorization = `Bearer ${process.env.GH_TOKEN}`;
  }
  const signal = AbortSignal.timeout(options.timeoutMs ?? GITHUB_API_TIMEOUT_MS);
  const response = await fetch(`https://api.github.com${path}`, { headers, redirect: "error", signal });
  const text = await response.text();
  const limits = {
    retryAfter: response.headers.get("retry-after"),
    rateLimitRemaining: response.headers.get("x-ratelimit-remaining"),
    rateLimitReset: response.headers.get("x-ratelimit-reset"),
  };
  try {
    return { status: response.status, json: JSON.parse(text), ...limits };
  } catch {
    return { status: response.status, ...limits };
  }
}

/** GET on GitHub's REST API, asked again on a rate limit, a server error or a network error: one budget for the run. */
const githubApi = retrying(githubApiOnce);

/**
 * A workflow command's message, escaped as GitHub reads one: a newline or a % in it cannot start another command.
 *
 * @param {string} text
 */
const commandText = (text) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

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
    // An expired accepted entry: loud, never a failure here (it accepts nothing online).
    const warnings = acceptedAdvisoryWarnings(pins.acceptedAdvisories, { actions: pins.actions });
    for (const warning of warnings) {
      process.stderr.write(`workflow-pins: warning: ${warning}\n`);
      if (process.env.GITHUB_ACTIONS === "true") {
        console.log(`::warning title=An accepted advisory has expired::${commandText(warning)}`);
      }
    }
    const accepting = acceptingEntries(pins.acceptedAdvisories);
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
              ? `no advisory in GitHub's database affects any pinned version${accepting.length > 0 ? ", but those the owner has accepted until a date (accepted)" : ""}`
              : "not checked here: CI's action-tags job asks GitHub's advisory database about each pinned version (--online)",
          // What the owner has accepted, each through its expiry day: none by default (ADR-012).
          accepted: accepting.map(({ advisory, action, expires }) => `${advisory} for ${action} until ${expires}`),
          warnings,
          pins: join(".github", "workflow-pins.json"),
        }),
      );
    }
  }
} catch (error) {
  fail([error instanceof Error ? error.message : String(error)]);
}
