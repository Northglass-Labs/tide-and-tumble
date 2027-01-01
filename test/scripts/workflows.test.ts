import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { readProject } from "../../scripts/lib/project.mjs";
import { TAG_ARGS } from "../../scripts/lib/release.mjs";
import {
  acceptedAdvisoryProblems,
  actionRefs,
  actionTagProblems,
  datedAdditionProblems,
  GITHUB_API_BUDGET_MS,
  GITHUB_API_TIMEOUT_MS,
  hintProblems,
  instructionFiles,
  jobDigest,
  packageScriptProblems,
  permissionProblems,
  PINS_FILE,
  privilegedJobs,
  readPins,
  readWorkflow,
  readWorkflows,
  tokenJobs,
  workflowProblems,
  wranglerConfigProblems,
} from "../../scripts/lib/workflows.mjs";
import { removeScratch, scratch } from "./scratch";

afterEach(() => removeScratch());

const GITHUB = new URL("../../.github/", import.meta.url);
const workflows = readdirSync(new URL("workflows/", GITHUB)).map((name) => ({
  name,
  text: readFileSync(new URL(`workflows/${name}`, GITHUB), "utf8"),
}));

const workflow = (name: string) => workflows.find((candidate) => candidate.name === name)?.text ?? "";

/** One job's lines: from `  <job>:` to the next line at the jobs' indentation. */
function jobSection(text: string, job: string): string {
  const lines = text.split("\n");
  const start = lines.indexOf(`  ${job}:`);
  if (start === -1) {
    return "";
  }
  const end = lines.findIndex((line, index) => index > start && /^ {0,2}\S/.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

/** A job's steps, each as its text from the `- ` on. */
const stepsOf = (job: string) => job.split(/\n {6}- /).slice(1);

/** The value of a key at one indentation, with the lines of a block value (`|`, `>-`) joined to it. */
function keyValue(text: string, key: string, indent: number): string {
  const prefix = `${" ".repeat(indent)}${key}:`;
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.startsWith(prefix));
  if (start === -1) {
    return "";
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => new RegExp(`^ {0,${indent}}\\S`).test(line));
  return [lines[start]!.slice(prefix.length), ...rest.slice(0, end === -1 ? undefined : end)].join("\n").trim();
}

/** The value of one key of a step (as `stepsOf` returns it). */
const stepValue = (step: string, key: string) => keyValue(`        ${step}`, key, 8);

/** The value of one key of a job (as `jobSection` returns it). */
const jobValue = (job: string, key: string) => keyValue(job, key, 4);

/** A step's `run` script as the shell gets it: a block's indicator dropped and its indentation removed. */
function scriptOf(step: string): string {
  const value = stepValue(step, "run");
  if (!/^[|>]/.test(value)) {
    return value;
  }
  const lines = value.split("\n").slice(1);
  const indent = Math.min(...lines.filter((line) => line.trim() !== "").map((line) => /^ */.exec(line)![0].length));
  return lines.map((line) => line.slice(indent)).join("\n");
}

/** Runs a step's script as a runner does (`bash -e`), with only the given variables, and returns what it wrote. */
function runStep(step: string, env: Record<string, string>) {
  const dir = scratch("workflow-step-");
  const summary = join(dir, "summary");
  const output = join(dir, "output");
  writeFileSync(summary, "");
  writeFileSync(output, "");
  const result = spawnSync("bash", ["-e", "-c", scriptOf(step)], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", ...env, GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output },
  });
  return {
    status: result.status,
    stdout: result.stdout,
    summary: readFileSync(summary, "utf8"),
    output: readFileSync(output, "utf8"),
  };
}

/**
 * A PATH whose `gh` answers `answer` when called with exactly `expected` (and fails otherwise, or when
 * `answer` is null), ahead of everything else.
 */
function fakeGh(expected: string, answer: string | null) {
  const dir = scratch("fake-gh-");
  const gh = join(dir, "gh");
  writeFileSync(
    gh,
    answer === null
      ? '#!/bin/sh\necho "HTTP 502: Bad Gateway" >&2\nexit 1\n'
      : `#!/bin/sh\n[ "$*" = '${expected}' ] || { echo "unexpected: gh $*" >&2; exit 2; }\necho '${answer}'\n`,
  );
  chmodSync(gh, 0o755);
  return `${dir}:${process.env.PATH ?? ""}`;
}

/**
 * A PATH whose `gh` answers each call by its exact arguments: the routed text, or a failure for null or for a
 * call it does not know.
 */
function fakeGhRoutes(routes: Record<string, string | null>) {
  const dir = scratch("fake-gh-");
  const key = (args: string) => args.replace(/[^A-Za-z0-9]/g, "_");
  for (const [args, answer] of Object.entries(routes)) {
    if (answer !== null) writeFileSync(join(dir, `${key(args)}.json`), answer);
  }
  const gh = join(dir, "gh");
  writeFileSync(
    gh,
    `#!/bin/sh\nfile="${dir}/$(printf '%s' "$*" | tr -c 'A-Za-z0-9' '_').json"\n` +
      `[ -f "$file" ] || { echo "HTTP 502: Bad Gateway (gh $*)" >&2; exit 1; }\ncat "$file"\n`,
  );
  chmodSync(gh, 0o755);
  return `${dir}:${process.env.PATH ?? ""}`;
}

/** A PATH entry whose `curl` prints `body` (production's /api/health answer), or fails for null. */
function fakeCurl(body: string | null) {
  const dir = scratch("fake-curl-");
  const curl = join(dir, "curl");
  if (body !== null) writeFileSync(join(dir, "body.json"), body);
  writeFileSync(
    curl,
    body === null ? "#!/bin/sh\necho 'curl: (6) Could not resolve host' >&2\nexit 6\n" : `#!/bin/sh\ncat "${dir}/body.json"\n`,
  );
  chmodSync(curl, 0o755);
  return dir;
}

/** The step of a job whose `name` or `run` contains the text. */
const stepWith = (job: string, text: string) =>
  stepsOf(job).find((step) => stepValue(step, "name").includes(text) || stepValue(step, "run").includes(text)) ?? "";

/** The repository's root, as the reader takes it. */
const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/**
 * What this repository's workflows may use and run (the app template's ADR-012), from .github/workflow-pins.json: the actions by name
 * (Dependabot moves their commits; CI's action-tags job holds each to its version's tag), the scripts a person has
 * reviewed, by the SHA-256 of a step's whole `run`, and each job that can see a secret, pinned whole by its digest. A
 * changed job fails here with its new digest until a person reviews it and pins it again.
 */
const PINS = readPins(ROOT);

type Workflows = ReturnType<typeof readWorkflows>;

/** The pins, with every job that can see a secret pinned again as it stands: what the rules alone say of a change. */
const repinned = (list: Workflows) => ({
  ...PINS,
  jobs: { ...PINS.jobs, ...Object.fromEntries(tokenJobs(list).map(({ workflow: w, job: j }) => [`${w.name} ${j.name}`, jobDigest(w, j)])) },
});

describe("GitHub workflows", () => {
  it("pin every action to a commit, with the version in a comment", () => {
    const uses = workflows.flatMap(({ name, text }) =>
      text
        .split("\n")
        .filter((line) => /^\s*-?\s*uses:/.test(line))
        .map((line) => `${name}: ${line.trim()}`),
    );

    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses) {
      expect(line).toMatch(/uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+(\.\d+)*$/);
    }
  });

  it("give the Cloudflare token to the release step only", () => {
    const deploy = workflows.find((workflow) => workflow.name === "deploy.yml")?.text ?? "";
    const steps = deploy.split(/\n\s{6}- /).slice(1);
    const withToken = steps.filter((step) => step.includes("secrets.CLOUDFLARE_API_TOKEN"));

    // The step that checks whether the secret exists, and promote.
    expect(withToken).toHaveLength(2);
    expect(withToken[0]).toContain("Deploy skipped");
    expect(stepValue(withToken[1]!, "run")).toBe("node scripts/promote.mjs");
    // The account id is not a credential, but it is an identifier this public repository and its public logs never
    // show: as a secret, GitHub masks it in the logs; a variable is printed in the clear.
    expect(withToken[1]).toContain("CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}");
    for (const { text } of workflows) {
      expect(text).not.toMatch(/vars\.CLOUDFLARE/);
    }
    for (const step of steps.filter((candidate) => /npm (ci|run verify)|prepare-release/.test(candidate))) {
      expect(step).not.toContain("CLOUDFLARE_API_TOKEN");
    }
  });

  it("build on a runner with no secret, and release on a fresh one that ran no package code but Wrangler's", () => {
    // The build runs every package's code. On the runner that later held the token it could read it from a
    // leftover process, plant a program on the PATH, or rewrite the scripts promote runs; a job of its own, with
    // no secret, cannot.
    const deploy = workflow("deploy.yml");
    const build = jobSection(deploy, "build");
    const release = jobSection(deploy, "release");
    expect(build).not.toContain("secrets.");
    expect(jobValue(build, "needs")).toBe("gate");
    expect(jobValue(release, "needs")).toBe("build");

    // The build job: audit, prepare-release, then keep out/ and its record.
    const built = stepsOf(build);
    expect(built.map((step) => stepValue(step, "run")).filter(Boolean)).toEqual([
      "npm run audit",
      "node scripts/prepare-release.mjs",
    ]);
    const keep = built.find((step) => stepValue(step, "name") === "Keep the build")!;
    expect(keep).toMatch(/uses: actions\/upload-artifact@[0-9a-f]{40} # v/);
    expect(keep).toContain("out/");
    expect(keep).toContain("node_modules/.cache/tide-and-tumble-release.json");

    // The release job: the same commit, Wrangler installed with install scripts off and no npm cache from the
    // build, the build fetched, and promote, which re-checks the commit and out/'s digest before uploading.
    const steps = stepsOf(release);
    expect(steps.map((step) => stepValue(step, "name"))).toEqual([
      "Check out",
      "Set up Node",
      "Install Wrangler",
      "Fetch the build",
      "Take the build",
      "Check the head of main again",
      "Release",
      "Released",
    ]);
    expect(steps[1]).not.toMatch(/^\s*cache:/m);
    // setup-node v7 restores an npm cache by itself when package.json names a packageManager or devEngines.
    expect(steps[1]).toContain("package-manager-cache: false");
    expect(stepValue(steps[2]!, "run")).toBe("npm ci --ignore-scripts");
    // The build runner chose the artifact's contents: it goes to an empty folder of its own, never over this
    // workspace, and only out/'s regular files and the record are taken from it (scripts/lib/take-build.mjs).
    expect(steps[3]).toMatch(/uses: actions\/download-artifact@[0-9a-f]{40} # v/);
    expect(stepValue(steps[3]!, "with")).toContain("path: ${{ runner.temp }}/build");
    // Literal, so no shell fills anything into it: take-build reads RUNNER_TEMP itself.
    expect(stepValue(steps[4]!, "run")).toBe("node scripts/take-build.mjs --from-runner-temp build");
    expect(stepValue(steps[6]!, "run")).toBe("node scripts/promote.mjs");
    expect(stepValue(steps[6]!, "env")).toContain("CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}");
    // Read by the merge job: success only when a version was released.
    expect(stepValue(steps[7]!, "if")).toBe("steps.release.outputs.released == 'true'");
    for (const step of steps.slice(0, 6)) {
      expect(step).not.toContain("secrets.");
    }
  });

  it("run every job that can see a secret in the production environment, and none in a workflow a pull request starts", () => {
    // A repository secret is readable by any run on any branch: anyone with write access (the owner, or an agent with
    // the owner's credentials, the daily run's included) can push a branch whose new workflow reads the token, and it
    // runs before any check can fail it. Only an environment whose deployment branches are main refuses that run
    // before a runner starts, where the plan allows environments (docs/DELIVERY.md, "Turning it on"; the app template's ADR-012). CI and the
    // merge job run on pull requests: they never name the token or the environment.
    const all = readWorkflows(ROOT);
    const held = tokenJobs(all);
    expect(held.length).toBeGreaterThan(0);
    for (const { workflow: w, job: j } of held) {
      expect(j.value.environment, `${w.name} ${j.name}`).toBe("production");
    }
    const ci = workflow("ci.yml");
    expect(ci).toMatch(/\n {2}pull_request:/);
    expect(ci).not.toMatch(/environment:|secrets\./i);
    const judgedWith = (name: string, text: string) => {
      const list = [...all.filter((w) => w.name !== name), readWorkflow(name, text)];
      return workflowProblems(list, repinned(list));
    };
    const deploy = workflow("deploy.yml");
    const release = jobSection(deploy, "release");
    expect(release).toContain("    environment: production\n");
    expect(judgedWith("deploy.yml", deploy.replace(release, release.replace("    environment: production\n", "")))).not.toEqual([]);
    expect(judgedWith("ci.yml", ci.replace("  verify:\n", "  verify:\n    environment: production\n"))).not.toEqual([]);
    expect(judgedWith("ci.yml", ci.replace("  verify:\n", "  verify:\n    env:\n      CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n"))).not.toEqual([]);
  });

  it("pin every job that can see a secret whole, and the job that checks each action's tag, so any change is reviewed", () => {
    // A reviewed step keeps its run's digest whatever env it gains (SHELLOPTS with a PS4 that runs npm, a bash function
    // over echo or node: the review of the second round), and a job whatever trigger, checkout or download it gains. The
    // pin covers the whole job and its workflow's on, env, defaults, permissions and concurrency (the app template's ADR-012).
    const all = readWorkflows(ROOT);
    const pinned = Object.keys(PINS.jobs).sort();
    expect(pinned).toEqual(["ci.yml action-tags", "ci.yml merge-dependabot", "deploy.yml gate", "deploy.yml release"]);
    expect(tokenJobs(all).map(({ workflow: w, job: j }) => `${w.name} ${j.name}`).every((name) => pinned.includes(name))).toBe(true);
    // Every privileged job is pinned: those that can see a secret, and the merge job, whose token writes (this round).
    expect(privilegedJobs(all).every(({ workflow: w, job: j }) => pinned.includes(`${w.name} ${j.name}`))).toBe(true);
    expect(privilegedJobs(all).filter(({ secret }) => !secret).map(({ workflow: w, job: j }) => `${w.name} ${j.name}`)).toEqual(["ci.yml merge-dependabot"]);
    const deploy = workflow("deploy.yml");
    // The Release step's env: the build job's head check names the job's own token too.
    const env = "          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}\n";
    expect(deploy.split(env)).toHaveLength(2);
    for (const added of ["          SHELLOPTS: xtrace\n          PS4: \"$(npm run build >&2)+ \"\n", '          "BASH_FUNC_node%%": "() { npm run build; }"\n', "          RELEASE_NOTE: x\n"]) {
      const list = [...all.filter((w) => w.name !== "deploy.yml"), readWorkflow("deploy.yml", deploy.replace(env, `${env}${added}`))];
      expect(workflowProblems(list, PINS).join("\n"), added).toMatch(/deploy\.yml release: .*changed since it was pinned/);
    }
    // The tag check sees no secret, only the job's own read-only token, and is pinned all the same.
    const tags = jobSection(workflow("ci.yml"), "action-tags");
    expect(jobValue(tags, "permissions")).toBe("contents: read");
    expect(stepValue(stepWith(tags, "workflow-pins.mjs"), "run")).toBe("node scripts/workflow-pins.mjs --online");
    expect(stepValue(stepWith(tags, "workflow-pins.mjs"), "env")).toBe("GH_TOKEN: ${{ github.token }}");
    expect(tags).not.toMatch(/secrets/i);
  });

  it("set a minimum version for every action the workflows use, at or below the version pinned now: the review's downgrade fails", () => {
    // The review moved the release job's download-artifact from v8.0.2 to v4.1.2 (its tag really is that commit), which
    // has a zip-slip advisory: the build controls the artifact, and could write over scripts/release/promote.mjs, which
    // then runs with the token. The tests, the pins and the tag check all passed it.
    const all = readWorkflows(ROOT);
    const versionOf = (version: string) => version.slice(1).split(".").map(Number);
    const atLeast = (version: string, minimum: string) => {
      const [a, b] = [versionOf(version), versionOf(minimum)];
      const index = a.findIndex((part, at) => part !== b[at]);
      return index === -1 || a[index]! > b[index]!;
    };
    for (const { action, version } of actionRefs(all)) {
      expect(PINS.minimums[action], action).toMatch(/^v\d+\.\d+\.\d+$/);
      expect(atLeast(version, PINS.minimums[action]!), `${action} ${version}`).toBe(true);
    }
    const deploy = workflow("deploy.yml");
    const download = /actions\/download-artifact@[0-9a-f]{40} # v\d+\.\d+\.\d+/.exec(deploy)?.[0] ?? "";
    expect(download).not.toBe("");
    const downgraded = deploy.replace(download, "actions/download-artifact@eaceaf801fd36c7dee90939fad912460b18a1ffe # v4.1.2");
    const list = [...all.filter((w) => w.name !== "deploy.yml"), readWorkflow("deploy.yml", downgraded)];
    expect(workflowProblems(list, PINS).join("\n")).toMatch(/actions\/download-artifact.*v4\.1\.2.*below/);
  });

  // The pins command run with GitHub's API stood in for: each path's answer, or answers in turn, with the headers the
  // command reads; any other path is a 404. Waits pass at once: the module's own tests hold how long it waits.
  type Answer = { status: number; json?: unknown; retryAfter?: string; rateLimitRemaining?: string; rateLimitReset?: string };
  const STUB = [
    "const answers = JSON.parse(process.env.STUB_ANSWERS);",
    "const wait = globalThis.setTimeout;",
    "globalThis.setTimeout = (fn, ms, ...args) => wait(fn, 0, ...args);",
    "globalThis.fetch = async (url, init) => {",
    "  const { pathname, search } = new URL(url);",
    // GitHub refusing the job's own token, as it did for another organization's public tags (this round).
    "  if (process.env.STUB_REFUSE_TOKEN === '1' && init?.headers?.authorization) { return new Response('{\"message\":\"Resource not accessible by integration\"}', { status: 403 }); }",
    "  const given = answers[pathname + search];",
    "  const answer = Array.isArray(given) ? given.shift() : given;",
    "  if (!answer) { return new Response('{\"message\":\"Not Found\"}', { status: 404 }); }",
    "  const headers = {};",
    "  if (answer.retryAfter !== undefined) { headers['retry-after'] = answer.retryAfter; }",
    "  if (answer.rateLimitRemaining !== undefined) { headers['x-ratelimit-remaining'] = answer.rateLimitRemaining; }",
    "  if (answer.rateLimitReset !== undefined) { headers['x-ratelimit-reset'] = answer.rateLimitReset; }",
    "  return new Response(answer.json === undefined ? '' : JSON.stringify(answer.json), { status: answer.status, headers });",
    "};",
  ].join("\n");
  const pinsCommand = (cwd: string, given: Record<string, Answer | Answer[]>, args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(STUB)}`, "scripts/workflow-pins.mjs", ...args], {
      cwd,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", STUB_ANSWERS: JSON.stringify(given), ...env },
    });
  const advisoryPath = (action: string, version: string, type: string) =>
    `/advisories?ecosystem=actions&affects=${encodeURIComponent(`${action}@${version.slice(1)}`)}&type=${type}&per_page=100`;
  /** GitHub's answers when all is well: each tag its pinned commit, and no advisory of any kind. */
  const cleanAnswers = () => {
    const answers: Record<string, Answer | Answer[]> = {};
    for (const { action, sha, version } of actionRefs(readWorkflows(ROOT))) {
      answers[`/repos/${action}/git/ref/tags/${version}`] = { status: 200, json: { object: { type: "commit", sha } } };
      // GitHub's own name for the repository, which the advisory check asks under too (round 9).
      answers[`/repos/${action.split("/").slice(0, 2).join("/")}`] = { status: 200, json: { full_name: action.split("/").slice(0, 2).join("/") } };
      for (const type of ["reviewed", "malware", "unreviewed"]) {
        answers[advisoryPath(action, version, type)] = { status: 200, json: [] };
      }
    }
    return answers;
  };
  /** A copy of this repository's scripts and workflows, with its installed packages, whose pins a test changes. */
  const pinsCopy = (change: (pins: Record<string, unknown>) => void, edit: (text: string) => string = (text) => text) => {
    const dir = scratch("pins-cli-");
    cpSync(join(ROOT, "scripts"), join(dir, "scripts"), { recursive: true });
    cpSync(join(ROOT, ".github"), join(dir, ".github"), { recursive: true });
    symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
    const pins = JSON.parse(readFileSync(join(dir, PINS_FILE), "utf8")) as Record<string, unknown>;
    change(pins);
    writeFileSync(join(dir, PINS_FILE), edit(`${JSON.stringify(pins, null, 2)}\n`));
    return dir;
  };
  /** The UTC date `days` from today, as the pins write one. */
  const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

  it("ask GitHub's advisory database about each pinned version in the action-tags job, and fail on any advisory or any answer it cannot read", { timeout: 60_000 }, () => {
    const tags = jobSection(workflow("ci.yml"), "action-tags");
    expect(stepValue(stepWith(tags, "workflow-pins.mjs"), "name")).toBe("Check each action's tag, and GitHub's advisories for its version");
    const refs = actionRefs(readWorkflows(ROOT));
    const answers = cleanAnswers();
    const run = (given: typeof answers) => pinsCommand(ROOT, given, ["--online"]);
    const clean = run(answers);
    expect(clean.status, clean.stderr).toBe(0);
    expect(JSON.parse(clean.stdout)).toMatchObject({ ok: true, advisories: expect.stringMatching(/no advisory/) as unknown, warnings: [] });
    const checkout = refs.find((entry) => entry.action === "actions/checkout")!;
    const flagged = run({
      ...answers,
      [advisoryPath("actions/checkout", checkout.version, "reviewed")]: {
        status: 200,
        json: [{ ghsa_id: "GHSA-xxxx-xxxx-xxxx", severity: "high", summary: "a stand-in advisory", withdrawn_at: null, vulnerabilities: [] }],
      },
    });
    expect(flagged.status).toBe(1);
    expect(flagged.stderr).toMatch(/actions\/checkout@.*GHSA-xxxx-xxxx-xxxx/);
    // Asked again after a 503, it passes; an answer that stays 502 four times fails it closed, saying so.
    const tag = `/repos/actions/checkout/git/ref/tags/${checkout.version}`;
    const recovered = run({ ...answers, [tag]: [{ status: 503, retryAfter: "0" }, answers[tag] as Answer] });
    expect(recovered.status, recovered.stderr).toBe(0);
    const malware = advisoryPath("actions/checkout", checkout.version, "malware");
    const unreadable = run({ ...answers, [malware]: Array.from({ length: 4 }, () => ({ status: 502 })) });
    expect(unreadable.status).toBe(1);
    expect(unreadable.stderr).toMatch(/server error \(502\), gave up after 4 tries/);
    // A primary rate limit far from its reset fails at once, naming the limit and the reset (follow-up review).
    const limited = run({ ...answers, [tag]: { status: 403, rateLimitRemaining: "0", rateLimitReset: String(Math.floor(Date.now() / 1000) + 3600) } });
    expect(limited.status).toBe(1);
    expect(limited.stderr).toMatch(/rate limited \(403, x-ratelimit-remaining 0, resets at \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\), gave up/);
  });

  it("end the online checks within their budget, well inside the action-tags job's 10 min timeout (follow-up review)", () => {
    const tags = jobSection(workflow("ci.yml"), "action-tags");
    expect(/^\s+timeout-minutes: (\d+)$/m.exec(tags)?.[1]).toBe("10");
    // One budget for every request of a run, and one request's timeout past it at most: done by 6.5 min, which leaves
    // the job's checkout, setup and install more than 3 min.
    expect(GITHUB_API_BUDGET_MS + GITHUB_API_TIMEOUT_MS).toBeLessThanOrEqual(7 * 60_000);
  });

  it("hold the pins' accepted list to its rules: an owner-dated entry that keeps them passes, any other fails (second review)", () => {
    // The list is the owner's (docs/DELIVERY.md): adding a valid entry needs no change here; a malformed one, or a list
    // that is not a list, fails. An expired one is verify's warning.
    const written = JSON.parse(readFileSync(join(ROOT, PINS_FILE), "utf8")) as Record<string, unknown>;
    expect(Array.isArray(written.acceptedAdvisories)).toBe(true);
    expect(acceptedAdvisoryProblems(PINS.acceptedAdvisories, { actions: PINS.actions })).toEqual([]);
  });

  it("warn about an expired accepted entry, loudly, and pass: it accepts nothing (follow-up review)", { timeout: 60_000 }, () => {
    const dir = pinsCopy((pins) => {
      pins.acceptedAdvisories = [{ advisory: "GHSA-cxww-7g56-2vh6", action: "actions/checkout", approved: day(-40), expires: day(-11), why: "a stand-in" }];
    });
    try {
      const offline = pinsCommand(dir, {}, []);
      expect(offline.status, offline.stderr).toBe(0);
      expect(offline.stderr).toMatch(/workflow-pins: warning: .*GHSA-cxww-7g56-2vh6 for actions\/checkout\) expired on .* and accepts nothing/);
      expect(JSON.parse(offline.stdout)).toMatchObject({ ok: true, warnings: [expect.stringMatching(/expired/)] });
      // In GitHub Actions it is an annotation on the run as well.
      const annotated = pinsCommand(dir, {}, [], { GITHUB_ACTIONS: "true" });
      expect(annotated.status, annotated.stderr).toBe(0);
      expect(annotated.stdout).toMatch(/^::warning title=An accepted advisory has expired::.*GHSA-cxww-7g56-2vh6/m);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fail a pins file whose accepted list is not a list, such as one entry written alone (follow-up review)", { timeout: 60_000 }, () => {
    const dir = pinsCopy((pins) => {
      pins.acceptedAdvisories = { advisory: "GHSA-cxww-7g56-2vh6", action: "actions/checkout", approved: day(0), expires: day(29), why: "a stand-in" };
    });
    try {
      const offline = pinsCommand(dir, {}, []);
      expect(offline.status).toBe(1);
      expect(offline.stderr).toMatch(/acceptedAdvisories is not a list/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never accept a malware advisory online, whatever the accepted list says (follow-up review)", { timeout: 60_000 }, () => {
    const checkout = actionRefs(readWorkflows(ROOT)).find((entry) => entry.action === "actions/checkout")!;
    const dir = pinsCopy((pins) => {
      pins.acceptedAdvisories = [{ advisory: "GHSA-xxxx-xxxx-xxxx", action: "actions/checkout", approved: day(0), expires: day(29), why: "a stand-in" }];
    });
    try {
      const advisory = { ghsa_id: "GHSA-xxxx-xxxx-xxxx", severity: "critical", summary: "a stand-in", withdrawn_at: null, vulnerabilities: [] };
      // As a reviewed advisory, the entry accepts it, and the output says so; as malware, nothing does.
      const reviewed = pinsCommand(dir, { ...cleanAnswers(), [advisoryPath("actions/checkout", checkout.version, "reviewed")]: { status: 200, json: [advisory] } }, ["--online"]);
      expect(reviewed.status, reviewed.stderr).toBe(0);
      expect(JSON.parse(reviewed.stdout)).toMatchObject({ accepted: [`GHSA-xxxx-xxxx-xxxx for actions/checkout until ${day(29)}`] });
      const hostile = pinsCommand(dir, { ...cleanAnswers(), [advisoryPath("actions/checkout", checkout.version, "malware")]: { status: 200, json: [advisory] } }, ["--online"]);
      expect(hostile.status).toBe(1);
      expect(hostile.stderr).toMatch(/GHSA-xxxx-xxxx-xxxx \(critical, malware\).*never covers malware/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("drop a token GitHub refuses, for the public data the online checks read, and judge the answer the same (this round)", { timeout: 60_000 }, () => {
    // The stand-in refuses any request that carries the token (a 403 that is no rate limit), and answers without one.
    const refusing = { GH_TOKEN: "stand-in", STUB_REFUSE_TOKEN: "1" };
    const answers = cleanAnswers();
    const passed = pinsCommand(ROOT, answers, ["--online"], refusing);
    expect(passed.status, passed.stderr).toBe(0);
    const checkout = actionRefs(readWorkflows(ROOT)).find((entry) => entry.action === "actions/checkout")!;
    const advisory = { ghsa_id: "GHSA-xxxx-xxxx-xxxx", severity: "high", summary: "a stand-in advisory", withdrawn_at: null, vulnerabilities: [] };
    const flagged = pinsCommand(ROOT, { ...answers, [advisoryPath("actions/checkout", checkout.version, "reviewed")]: { status: 200, json: [advisory] } }, ["--online"], refusing);
    expect(flagged.status).toBe(1);
    expect(flagged.stderr).toMatch(/GHSA-xxxx-xxxx-xxxx/);
  });

  it("refuse a pins file with a key written twice, a job pinned twice, an action listed twice, or a __proto__", { timeout: 60_000 }, () => {
    const edits: [string, (pins: Record<string, unknown>) => void, (text: string) => string][] = [
      ["a digest written twice", () => undefined, (text) => text.replace(/("digest": "[0-9a-f]{64}")/, '$1,\n      "digest": "' + "0".repeat(64) + '"')],
      ["a second top-level jobs", () => undefined, (text) => text.replace(/\n}\n$/, ',\n  "jobs": []\n}\n')],
      ["a job named __proto__", (pins) => { pins.jobs = [...(pins.jobs as unknown[]), { job: "__proto__", digest: "0".repeat(64) }]; }, (text) => text],
      // The correctness review: a later entry for the same action could lower its minimum.
      ["an action listed twice", (pins) => { pins.actions = [...(pins.actions as unknown[]), { action: "actions/checkout", minimum: "v1.0.0" }]; }, (text) => text],
      // Round 9, the round-8 bypass review: in another case it is the same action, listed twice.
      ["an action listed twice in another case", (pins) => { pins.actions = [...(pins.actions as unknown[]), { action: "Actions/Checkout", minimum: "v1.0.0" }]; }, (text) => text],
    ];
    for (const [what, change, edit] of edits) {
      const dir = pinsCopy(change, edit);
      try {
        const offline = pinsCommand(dir, {}, []);
        expect(offline.status, what).toBe(1);
        expect(offline.stderr, what).toMatch(/workflow-pins\.json: /);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("pass Dependabot's bump of each action offline, with the same pins, and leave its commit to the tag check", async () => {
    const all = readWorkflows(ROOT);
    const refs = actionRefs(all);
    expect(refs.map((entry) => entry.action)).toEqual([...PINS.actions].sort());
    for (const action of ["actions/checkout", "actions/setup-node", "actions/download-artifact"]) {
      const { sha, version } = refs.find((entry) => entry.action === action)!;
      const moved = "f".repeat(40);
      const bumped = workflows.map(({ name, text }) => readWorkflow(name, text.replaceAll(`${action}@${sha} # ${version}`, `${action}@${moved} # v99.0.0`)));
      expect(workflowProblems(bumped, PINS), action).toEqual([]);
      const changed = actionRefs(bumped).filter((entry) => entry.action === action);
      expect(changed).toEqual([{ action, sha: moved, version: "v99.0.0" }]);
      const answer = (commit: string) => () => Promise.resolve({ status: 200, json: { object: { type: "commit", sha: commit } } });
      expect(await actionTagProblems(changed, answer(moved)), action).toEqual([]);
      expect(await actionTagProblems(changed, answer("0".repeat(40))), action).toHaveLength(1);
    }
  });

  it("read no configuration that runs code in a job that can see a secret: no Wrangler build, no release script through npm", () => {
    const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);
    const wranglerFiles = tracked.filter((file) => /(?:^|\/)wrangler[^/]*\.(?:jsonc?|toml)$/.test(file) && !/(?:^|\/)(?:node_modules|test|tests|fixtures)\//.test(file));
    expect(wranglerFiles).toContain("wrangler.jsonc");
    expect(wranglerFiles.flatMap((file) => wranglerConfigProblems(file, readFileSync(join(ROOT, file), "utf8")))).toEqual([]);
    const manifests = tracked.filter((file) => /(?:^|\/)package\.json$/.test(file) && !/(?:^|\/)(?:node_modules|test|tests|fixtures)\//.test(file));
    expect(manifests).toContain("package.json");
    expect(manifests.flatMap((file) => packageScriptProblems(file, readFileSync(join(ROOT, file), "utf8")))).toEqual([]);
    // promote, rollback and health are run with node (docs/DELIVERY.md, "The commands"): npm's scripts for them would
    // only invite npm run, which puts node_modules/.bin first beside the token.
    const { scripts } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(Object.keys(scripts).filter((name) => ["promote", "rollback", "health"].includes(name))).toEqual([]);
    expect(existsSync(join(ROOT, PINS_FILE))).toBe(true);
  });

  it("turn releases on in this order: main protected by a ruleset, then the environment, then the credentials", () => {
    // A main-only environment does not stop a direct push to an unprotected main: Deploy runs on that push with the
    // token, and with the workflow the push brings. A ruleset with no bypass that requires a pull request and CI's
    // checks (action-tags among them) does; this public repository can set one.
    const delivery = readFileSync(new URL("../../docs/DELIVERY.md", import.meta.url), "utf8");
    const section = delivery.slice(delivery.indexOf("### Turning it on"), delivery.indexOf("### Where the release credential reaches"));
    const ruleset = section.indexOf("/rulesets --input -");
    const environment = section.indexOf("/environments/production -F");
    const credentials = section.indexOf("Put the release credentials in it");
    expect(ruleset).toBeGreaterThan(-1);
    expect(environment).toBeGreaterThan(ruleset);
    expect(credentials).toBeGreaterThan(environment);
    const body = /--input - <<'EOF'\n([\s\S]*?)\n\s*EOF\n/.exec(section)?.[1] ?? "";
    const parsed = JSON.parse(body.replace(/^ {3}/gm, "")) as {
      enforcement: string;
      bypass_actors: unknown[];
      conditions: { ref_name: { include: string[] } };
      rules: { type: string; parameters?: { required_status_checks?: { context: string; integration_id: number }[] } }[];
    };
    expect(parsed.enforcement).toBe("active");
    expect(parsed.bypass_actors).toEqual([]);
    expect(parsed.conditions.ref_name.include).toEqual(["~DEFAULT_BRANCH"]);
    expect(parsed.rules.map((rule) => rule.type)).toEqual(["deletion", "non_fast_forward", "pull_request", "required_status_checks"]);
    const checks = parsed.rules.find((rule) => rule.type === "required_status_checks")?.parameters?.required_status_checks ?? [];
    // Each a job of ci.yml, by its name, from GitHub Actions.
    expect(checks.map((check) => check.context)).toEqual(["verify", "action-tags"]);
    for (const { context } of checks) {
      expect(jobSection(workflow("ci.yml"), context), context).not.toBe("");
    }
    expect(checks.every((check) => check.integration_id === 15368)).toBe(true);
  });

  it("say what the ruleset does not stop, and give the second identity's ruleset and CODEOWNERS for when the owner says yes", () => {
    // A pull request runs its own ci.yml, so one opened with the owner's credentials can redefine the required checks
    // and merge itself with no approval: the ruleset stops a direct push, not that. The fix is a second identity for
    // agents, and the owner's review of what releases; until the owner decides, no CODEOWNERS file, which would hold
    // every agent's pull request today.
    const delivery = readFileSync(new URL("../../docs/DELIVERY.md", import.meta.url), "utf8");
    const section = delivery.slice(delivery.indexOf("### Turning it on"), delivery.indexOf("### Where the release credential reaches"));
    expect(section.replace(/\s+/g, " ")).toMatch(/stops a direct push to `main`, not a pull request/);
    const later = section.slice(section.indexOf("**A second identity"));
    const owners = /```text\n([\s\S]*?)\n\s*```/.exec(later)?.[1] ?? "";
    for (const path of ["/.github/", "/.github/workflow-pins.json", "/scripts/", "/package.json", "/wrangler.*"]) {
      expect(owners, path).toMatch(new RegExp(`^\\s*${path.replace(/[.*/]/g, "\\$&")} @`, "m"));
    }
    const body = /--input - <<'EOF'\n([\s\S]*?)\n\s*EOF\n/.exec(later)?.[1] ?? "";
    const parsed = JSON.parse(body.replace(/^ {3}/gm, "")) as { rules: { type: string; parameters?: Record<string, unknown> }[] };
    const review = parsed.rules.find((rule) => rule.type === "pull_request")?.parameters ?? {};
    expect(review).toMatchObject({ required_approving_review_count: 1, require_code_owner_review: true, require_last_push_approval: true, dismiss_stale_reviews_on_push: true });
    expect(existsSync(new URL("../../.github/CODEOWNERS", import.meta.url))).toBe(false);
    expect(existsSync(new URL("../../CODEOWNERS", import.meta.url))).toBe(false);
  });

  it("read the lines a pull request adds to a dated record, against its base, in CI", () => {
    // Dated records (docs/**/YYYY-MM-DD-*) are history, kept as written, so the check above leaves them out; but a
    // change could append `npx wrangler deploy` to one. In CI on a pull request the checkout is the merge commit, whose
    // first parent is the base: verify fetches two commits deep, and the lines the pull request adds are read. Outside
    // CI the branch is read against origin/main, where there is one.
    const verify = jobSection(workflow("ci.yml"), "verify");
    expect(stepValue(stepsOf(verify)[0]!, "with").split("\n").map((line) => line.trim())).toEqual(["persist-credentials: false", "fetch-depth: 2"]);
    // In CI only this run's own checkout is read: a copy without its history (northglass.io's IONOS archive check runs
    // the tests again in one) has no base to read against.
    const inCi = process.env.GITHUB_ACTIONS === "true";
    const workspace = process.env.GITHUB_WORKSPACE ?? "";
    const checkout = inCi && workspace !== "" && realpathSync(workspace) === realpathSync(ROOT);
    const base = inCi ? (checkout && process.env.GITHUB_EVENT_NAME === "pull_request" ? "HEAD^1" : null) : localBase();
    if (base !== null) {
      expect(datedAdditionProblems(ROOT, base)).toEqual([]);
    }
  });

  it("install dependencies with their install scripts off, in every workflow", () => {
    // No package's own install script is needed (the safe ones are already denied in package.json), and one
    // that ran would run before any check.
    const installs = workflows.flatMap(({ name, text }) =>
      text
        .split("\n")
        .filter((line) => !/^\s*#/.test(line) && /\bnpm (?:ci|install|i)\b/.test(line))
        .map((line) => `${name}: ${line.trim()}`),
    );
    expect(installs).toEqual([
      "audit.yml: - run: npm ci --ignore-scripts",
      "ci.yml: - run: npm ci --ignore-scripts",
      "ci.yml: - run: npm ci --ignore-scripts",
      "deploy.yml: run: npm ci --ignore-scripts",
    ]);
  });

  it("ask for no more than read access to the repository", () => {
    for (const { text } of workflows) {
      expect(text).toMatch(/\npermissions:\n {2}contents: read\n/);
    }
  });

  it("check a release for known vulnerabilities before it is built and released, without the token", () => {
    const build = stepsOf(jobSection(workflow("deploy.yml"), "build"));
    const at = (command: string) => build.findIndex((step) => stepValue(step, "run") === command);
    const audit = at("npm run audit");
    expect(audit).toBeGreaterThan(-1);
    expect(audit).toBeLessThan(at("node scripts/prepare-release.mjs"));
    expect(build[audit]).not.toContain("CLOUDFLARE_API_TOKEN");
  });

  it("queue releases per branch, never cancelling one halfway", () => {
    // GitHub keeps one waiting run per concurrency group and cancels the one already waiting, so a dispatch on
    // another branch (which releases nothing) must not share main's group.
    const deploy = workflow("deploy.yml");
    expect(deploy).toMatch(/\nconcurrency:\n {2}group: deploy-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress: false\n/);
  });

  it("can be started by name, and release only from main", () => {
    // The merge job in ci.yml starts a release with a dispatch: a merge made with a workflow's own token starts
    // no push workflow.
    const deploy = workflow("deploy.yml");
    expect(deploy).toMatch(/\non:\n(?: {2}.*\n|\s*#.*\n|\s*\n)* {2}workflow_dispatch:/);
    expect(jobSection(deploy, "gate")).toMatch(/\n {4}if: github\.ref == 'refs\/heads\/main'\n/);
  });

  it("pass the head the merge job checked to the release, which refuses if production has moved since", () => {
    // Releases queue: another may go out between the merge job's check and this one.
    const deploy = workflow("deploy.yml");
    expect(deploy).toMatch(/\n {2}workflow_dispatch:\n {4}inputs:\n(?: {6}#.*\n)* {6}expected-live:\n/);
    const release = stepsOf(jobSection(deploy, "release")).find((step) => stepValue(step, "name") === "Release")!;
    expect(stepValue(release, "env")).toContain("EXPECTED_LIVE: ${{ inputs.expected-live }}");
    const start = stepWith(jobSection(workflow("ci.yml"), "merge-dependabot"), "gh workflow run");
    expect(stepValue(start, "run").trim().split("\n").at(-1)?.trim()).toBe(
      'gh workflow run deploy.yml --ref main -f expected-live="$CHECKED"',
    );
  });

  it("check main's head again just before the release: a re-run of the failed release job reuses the old gate", { timeout: 60_000 }, () => {
    // "Re-run failed jobs" keeps the gate's answer and the build, and main may have moved since.
    const deploy = workflow("deploy.yml");
    const gateHead = stepsOf(jobSection(deploy, "gate")).find((step) => stepValue(step, "name") === "Check the head of main")!;
    const steps = stepsOf(jobSection(deploy, "release"));
    const again = steps.findIndex((step) => stepValue(step, "name") === "Check the head of main again");
    expect(stepValue(steps[again + 1]!, "name")).toBe("Release");
    expect(stepValue(steps[again]!, "run")).toBe(stepValue(gateHead, "run"));
    expect(stepValue(steps[again + 1]!, "if")).toBe("steps.head.outputs.current == 'true'");

    const main = "0123456789abcdef0123456789abcdef01234567";
    const call = "api repos/example/app/commits/main --jq .sha";
    const stale = runStep(steps[again]!, {
      GITHUB_REPOSITORY: "example/app",
      PATH: fakeGh(call, main),
      GITHUB_SHA: "fedcba9876543210fedcba9876543210fedcba98",
    });
    expect(stale.output).toBe("current=false\n");
  });

  it("release only main's head, so a re-run of an old run cannot put its old commit over a newer one", { timeout: 60_000 }, () => {
    // A re-run runs for the commit it first ran for: GITHUB_SHA, which main may have left since.
    const deploy = workflow("deploy.yml");
    const gate = jobSection(deploy, "gate");
    const steps = stepsOf(gate);
    const head = steps.find((step) => stepValue(step, "run").includes("/commits/main"))!;
    expect(stepValue(head, "env")).toContain("GH_TOKEN: ${{ github.token }}");
    expect(stepValue(head, "if")).toBe("steps.token.outputs.present == 'true'");
    // Decided before the build, so a run for an old commit builds nothing either.
    expect(jobValue(gate, "outputs")).toContain(
      "release: ${{ steps.token.outputs.present == 'true' && steps.head.outputs.current == 'true' }}",
    );
    expect(jobValue(jobSection(deploy, "build"), "if")).toBe("needs.gate.outputs.release == 'true'");

    const main = "0123456789abcdef0123456789abcdef01234567";
    const old = "fedcba9876543210fedcba9876543210fedcba98";
    const call = "api repos/example/app/commits/main --jq .sha";
    const env = { GITHUB_REPOSITORY: "example/app" };

    const current = runStep(head, { ...env, PATH: fakeGh(call, main), GITHUB_SHA: main });
    expect(current.status).toBe(0);
    expect(current.output).toBe("current=true\n");

    const stale = runStep(head, { ...env, PATH: fakeGh(call, main), GITHUB_SHA: old });
    expect(stale.status).toBe(0);
    expect(stale.output).toBe("current=false\n");
    expect(stale.stdout).toMatch(/^::notice title=Deploy skipped::/);
    expect(stale.stdout).toContain(main);
    // A push to main with [skip ci] in its message starts no Deploy run, so none may be coming.
    expect(stale.stdout).toContain("if none is queued, run Deploy on main");

    // When main's head cannot be read, the run fails rather than releasing or skipping without a word.
    const unreadable = runStep(head, { ...env, PATH: fakeGh(call, null), GITHUB_SHA: main });
    expect(unreadable.status).not.toBe(0);
    expect(unreadable.output).toBe("");
  });

  it("run CI on every pull request and on every push to main", () => {
    // main itself is checked on GitHub's runners, not only the pull requests into it.
    expect(workflow("ci.yml")).toMatch(/\non:\n {2}pull_request:\n {2}push:\n {4}branches: \[main\]\n/);
  });

  it("check for known vulnerabilities after verify", () => {
    const ci = stepsOf(jobSection(workflow("ci.yml"), "verify"));
    const verify = ci.findIndex((step) => stepValue(step, "run") === "npm run verify");
    expect(verify).toBeGreaterThan(-1);
    expect(ci.findIndex((step) => stepValue(step, "run") === "npm run audit")).toBeGreaterThan(verify);
  });

  it("merge only Dependabot's own patch and minor updates, on its pull requests", () => {
    const job = jobSection(workflow("ci.yml"), "merge-dependabot");
    expect(job).toMatch(/\n {4}needs: \[verify, action-tags\]\n/);
    const jobIf = jobValue(job, "if");
    // A push to main runs this workflow too; the merge job is for pull requests only.
    expect(jobIf).toContain("github.event_name == 'pull_request'");
    expect(jobIf).toContain("github.event.pull_request.user.login == 'dependabot[bot]'");
    expect(jobIf).toContain("github.actor == 'dependabot[bot]'");
    expect(jobIf).not.toContain("||"); // all must hold

    const steps = stepsOf(job);
    expect(steps.some((step) => /uses: dependabot\/fetch-metadata@/.test(step))).toBe(true);
    const merge = steps.find((step) => stepValue(step, "run").includes("gh pr merge")) ?? "";
    const condition = stepValue(merge, "if");
    expect(condition).toContain("version-update:semver-patch");
    expect(condition).toContain("version-update:semver-minor");
    expect(condition).toMatch(/maintainer-changes != 'true'/);
    expect(condition).not.toContain("semver-major");

    const script = stepValue(merge, "run");
    expect(script).toMatch(/gh pr merge \S+ --squash --match-head-commit \S+/);
    // The pull request's values reach the scripts through env, never pasted into them.
    for (const step of steps) {
      expect(stepValue(step, "run")).not.toContain("${{");
    }
    // A merge or a dispatch GitHub refuses fails the job.
    expect(job).not.toContain("continue-on-error");
  });

  it("leave a minor update of a package below 1.0 for review, since there semver lets a minor change anything", { timeout: 60_000 }, () => {
    const job = jobSection(workflow("ci.yml"), "merge-dependabot");
    const steps = stepsOf(job);
    const look = steps.find((step) => stepValue(step, "name") === "Look for a minor update below 1.0") ?? "";
    expect(stepValue(look, "env")).toContain("UPDATES: ${{ steps.metadata.outputs.updated-dependencies-json }}");
    const merge = steps.find((step) => stepValue(step, "run").includes("gh pr merge")) ?? "";
    expect(stepValue(merge, "if")).toContain("steps.below_one.outputs.packages == ''");

    const packages = (updates: unknown) => runStep(look, { UPDATES: JSON.stringify(updates) });
    const update = (name: string, type: string, prevVersion?: string, newVersion?: string) => ({
      dependencyName: name,
      updateType: `version-update:semver-${type}`,
      ...(prevVersion ? { prevVersion } : {}),
      ...(newVersion ? { newVersion } : {}),
    });
    expect(packages([update("drizzle-orm", "minor", "0.45.1", "0.46.0")]).output).toBe("packages=drizzle-orm\n");
    expect(packages([update("drizzle-orm", "patch", "0.45.1", "0.45.2")]).output).toBe("packages=\n");
    expect(packages([update("react", "minor", "19.1.0", "19.2.0")]).output).toBe("packages=\n");
    // In a group, one such package is enough; and a version that cannot be read counts as below 1.0.
    expect(
      packages([update("react", "minor", "19.1.0", "19.2.0"), update("drizzle-kit", "minor", "0.31.4", "0.32.0")]).output,
    ).toBe("packages=drizzle-kit\n");
    expect(packages([update("mystery", "minor")]).output).toBe("packages=mystery\n");
    // A version that cannot be read could be 0.0.x, so even a patch waits.
    expect(packages([update("mystery", "patch")]).output).toBe("packages=mystery\n");
    expect(
      packages([{ dependencyName: "blank", updateType: "version-update:semver-patch", prevVersion: "", newVersion: "" }])
        .output,
    ).toBe("packages=blank\n");
    expect(
      packages([{ dependencyName: "blank", updateType: "version-update:semver-minor", prevVersion: "", newVersion: "" }])
        .output,
    ).toBe("packages=blank\n");
    // Below 0.1 even a patch may change anything: ^0.0.3 allows only 0.0.3. A "v" before the number is read too.
    expect(packages([update("tiny", "patch", "0.0.3", "0.0.4")]).output).toBe("packages=tiny\n");
    expect(packages([update("tiny", "patch", "v0.0.3", "v0.0.4")]).output).toBe("packages=tiny\n");
    expect(packages([update("small", "minor", "v0.4.0", "v0.5.0")]).output).toBe("packages=small\n");
    expect(packages([update("small", "patch", "0.4.0", "0.4.1")]).output).toBe("packages=\n");
    // A name that is not an npm name cannot add a line, and so an output, of its own.
    const odd = packages([update("evil\nautomatic=true", "minor", "0.1.0", "0.2.0")]).output;
    expect(odd).toBe("packages=evil?automatic?true\n");
    // With no list of packages, nothing can be said, so the step fails and nothing merges.
    for (const updates of ["", "[]", "not json"]) {
      const result = runStep(look, { UPDATES: updates });
      expect(result.status).not.toBe(0);
      expect(result.output).toBe("");
    }
  });

  it("leave build and deploy toolchain updates, what they run and indirect updates to the estate's daily run", () => {
    // Wrangler, @cloudflare/*, esbuild, workerd and miniflare upload the release with the token in reach, and Vite
    // with Rolldown builds what the app template uploads; a new version can change what they write. The bot merges no
    // such update, nothing they run, no indirect update and no file outside the root package files: the daily run
    // reviews them (docs/DELIVERY.md, "Releasing from GitHub").
    const job = jobSection(workflow("ci.yml"), "merge-dependabot");
    const steps = stepsOf(job);
    const check = steps.find((step) => stepValue(step, "id") === "toolchain") ?? "";
    const label = steps.find((step) => stepValue(step, "id") === "daily-run") ?? "";
    const merge = stepWith(job, "gh pr merge");
    expect(steps.indexOf(check)).toBeGreaterThan(-1);
    expect(steps.indexOf(check)).toBeLessThan(steps.indexOf(merge));
    expect(steps.indexOf(label)).toBe(steps.indexOf(check) + 1);
    expect(stepValue(merge, "if")).toContain("steps.toolchain.outcome == 'success'");
    expect(stepValue(merge, "if")).toContain("steps.toolchain.outputs.toolchain == ''");
    expect(stepValue(label, "if")).toBe("steps.toolchain.outputs.toolchain != ''");
    // Data only: the lockfiles come from GitHub's API, and nothing of the pull request is checked out or run.
    expect(job).not.toMatch(/uses: actions\/checkout@/);
    expect(stepValue(check, "env")).toContain("GH_TOKEN: ${{ github.token }}");
    expect(stepValue(check, "env")).toContain("GH_REPO: ${{ github.repository }}");
  });

  // From the app template's test/scripts/workflows.test.ts at 4730387 (its #14), as it is, then the same rules on this
  // repository's own lockfile.
  describe("the toolchain check, which reads package-lock.json as main had it and as the tested merge has it", { timeout: 60_000 }, () => {
    // The safety review: names alone miss what an update moves underneath. A vite update can move node_modules/esbuild,
    // which a release build runs; and Wrangler runs about 150 packages no toolchain name matches (ms, node-fetch,
    // agentkeepalive...). A security update skips the three-day wait and names only the indirect package it bumps:
    // with ms bumped, the merge would have released, and the new ms would have run inside Wrangler in the Release
    // step, with the token.
    const check = () => stepsOf(jobSection(workflow("ci.yml"), "merge-dependabot")).find((step) => stepValue(step, "id") === "toolchain") ?? "";
    const MAIN = "1".repeat(40);
    const MERGED = "2".repeat(40);
    type Entry = {
      version: string;
      integrity?: string;
      resolved?: string;
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, { optional?: boolean }>;
      bin?: Record<string, string>;
    };
    const at = (version: string, more: Partial<Entry> = {}): Entry => ({ version, integrity: `sha512-${version}`, ...more });
    const ROOT = {
      name: "app",
      dependencies: { hono: "^4.10.0", "react-router": "^7.9.0" },
      devDependencies: {
        "@cloudflare/vite-plugin": "1.70.1",
        "@types/node": "^24.0.0",
        "drizzle-kit": "^0.31.0",
        jsdom: "^27.0.0",
        lightningcss: "^1.30.0",
        terser: "^5.44.0",
        "tiny-lib": "^1.0.0",
        vite: "8.3.8",
        vitest: "^4.0.0",
        wrangler: "4.167.0",
      },
    };
    // Vite's peers as Vite 8 names them: every one optional. It loads its CSS and minify tools when they are there.
    const VITE_PEERS = {
      peerDependencies: { "@types/node": "*", jiti: "*", lightningcss: "^1.30.0", terser: "^5.16.0", tsx: "*" },
      peerDependenciesMeta: { "@types/node": { optional: true }, jiti: { optional: true }, lightningcss: { optional: true }, terser: { optional: true }, tsx: { optional: true } },
    };
    const BEFORE: Record<string, Entry> = {
      "node_modules/hono": at("4.10.0"),
      "node_modules/react-router": at("7.9.0", { dependencies: { cookie: "^1.0.0", ms: "^2.0.0" } }),
      "node_modules/react-router/node_modules/ms": at("2.0.0"),
      "node_modules/cookie": at("1.0.2"),
      "node_modules/vite": at("8.3.8", { dependencies: { esbuild: "^0.28.0", picomatch: "^4.0.0", rolldown: "1.2.19" }, ...VITE_PEERS }),
      "node_modules/picomatch": at("4.0.3"),
      "node_modules/terser": at("5.44.0"),
      "node_modules/@types/node": at("24.10.1", { dependencies: { "undici-types": "~7.16.0" } }),
      "node_modules/undici-types": at("7.16.0"),
      "node_modules/vitest": at("4.0.8", { dependencies: { tinyexec: "^1.0.0" }, peerDependencies: { jsdom: "*", "@types/node": "*" }, peerDependenciesMeta: { jsdom: { optional: true }, "@types/node": { optional: true } } }),
      "node_modules/tinyexec": at("1.0.2"),
      "node_modules/jsdom": at("27.2.0", { dependencies: { "whatwg-url": "^15.0.0" } }),
      "node_modules/whatwg-url": at("15.1.0"),
      "node_modules/@cloudflare/workers-utils": at("0.57.0", { peerDependencies: { vitest: "*" }, peerDependenciesMeta: { vitest: { optional: true } } }),
      "node_modules/lightningcss": at("1.30.1"),
      "node_modules/rolldown": at("1.2.19", { optionalDependencies: { "@rolldown/binding-linux-x64-gnu": "1.2.19" } }),
      "node_modules/@rolldown/binding-linux-x64-gnu": at("1.2.19"),
      "node_modules/esbuild": at("0.28.2", { optionalDependencies: { "@esbuild/linux-x64": "0.28.2" } }),
      "node_modules/@esbuild/linux-x64": at("0.28.2"),
      "node_modules/wrangler": at("4.167.0", {
        dependencies: { "@cloudflare/workers-utils": "0.57.0", agentkeepalive: "^4.5.0", esbuild: "0.28.2", miniflare: "4.20251120.0", "node-fetch": "^2.7.0" },
      }),
      "node_modules/node-fetch": at("2.7.0", { peerDependencies: { encoding: "^0.1.0" }, peerDependenciesMeta: { encoding: { optional: true } } }),
      "node_modules/miniflare": at("4.20251120.0", { dependencies: { ws: "^8.18.0" } }),
      "node_modules/ws": at("8.18.3", {
        peerDependencies: { bufferutil: "^4.0.1", "utf-8-validate": ">=5.0.2" },
        peerDependenciesMeta: { bufferutil: { optional: true }, "utf-8-validate": { optional: true } },
      }),
      "node_modules/jiti": at("2.6.1"),
      "node_modules/agentkeepalive": at("4.6.0", { dependencies: { "humanize-ms": "^1.2.1" } }),
      "node_modules/humanize-ms": at("1.2.1", { dependencies: { ms: "^2.0.0" } }),
      "node_modules/ms": at("2.1.3"),
      "node_modules/@cloudflare/vite-plugin": at("1.70.1", { dependencies: { wrangler: "4.164.0" } }),
      "node_modules/@cloudflare/vite-plugin/node_modules/wrangler": at("4.164.0"),
      "node_modules/drizzle-kit": at("0.31.4", { dependencies: { esbuild: "^0.25.0" } }),
      "node_modules/drizzle-kit/node_modules/esbuild": at("0.25.12"),
      "node_modules/tiny-lib": at("1.0.0", { dependencies: { ms: "^2.0.0" } }),
    };
    const lock = (packages: Record<string, Entry>) =>
      JSON.stringify({ name: "app", lockfileVersion: 3, requires: true, packages: { "": ROOT, ...packages } });
    const contents = (sha: string) => `api -H Accept: application/vnd.github.raw+json repos/example/app/contents/package-lock.json?ref=${sha}`;
    const commit = `api repos/example/app/commits/${MERGED}`;
    const merged = JSON.stringify({ sha: MERGED, parents: [{ sha: MAIN }, { sha: "3".repeat(40) }] });
    const compare = `api repos/example/app/compare/${MAIN}...${MERGED}`;
    const changed = (...names: string[]) => JSON.stringify({ files: names.map((filename) => ({ filename, status: "modified" })) });
    function heldBetween(before: string, after: string, routes: Record<string, string | null> = {}) {
      const PATH = fakeGhRoutes({
        [commit]: merged,
        [compare]: changed("package.json", "package-lock.json"),
        [contents(MAIN)]: before,
        [contents(MERGED)]: after,
        ...routes,
      });
      const result = runStep(check(), { GH_TOKEN: "stand-in", GH_REPO: "example/app", GITHUB_SHA: MERGED, PATH });
      return result.status === 0 ? result.output : `failed: ${result.status}`;
    }
    const found = (after: Record<string, Entry> | string, routes: Record<string, string | null> = {}) =>
      heldBetween(lock(BEFORE), typeof after === "string" ? after : lock(after), routes);

    it("holds an update that adds a command a package installs, or changes one: npm puts node_modules/.bin first on PATH", () => {
      // The bypass review: a patch that adds a dependency whose only feature is bin: { node: "shim.sh" } returned
      // toolchain= here, and the shim would run in Node's place in the build (Vite starts with `env node`), and in
      // every npm script, with no install script.
      const vitest = { ...BEFORE["node_modules/vitest"]!, version: "4.0.9", integrity: "sha512-4.0.9" };
      const shim = {
        ...BEFORE,
        "node_modules/vitest": { ...vitest, dependencies: { ...vitest.dependencies, innocent: "^1.0.0" } },
        "node_modules/innocent": at("1.0.0", { bin: { node: "shim.sh" } }),
      };
      expect(found(shim)).toBe("toolchain=innocent (a new or changed command)\n");
      // Any command at all, added, or changed in what it runs, at any depth: a person reads what it installs.
      expect(found({ ...BEFORE, "node_modules/hono": at("4.10.1", { bin: { hono: "cli.js" } }) })).toBe("toolchain=hono (a new or changed command)\n");
      expect(found({ ...BEFORE, "node_modules/hono/node_modules/helper": at("1.0.0", { bin: { helper: "cli.js" } }) })).toBe(
        "toolchain=helper (a new or changed command), helper (indirect)\n",
      );
      const listed = { ...BEFORE, "node_modules/tiny-lib": at("1.0.0", { dependencies: { ms: "^2.0.0" }, bin: { tiny: "bin.mjs" } }) };
      const moved = (bin?: Record<string, string>) => lock({ ...listed, "node_modules/tiny-lib": at("1.0.1", { dependencies: { ms: "^2.0.0" }, ...(bin ? { bin } : {}) }) });
      expect(heldBetween(lock(listed), moved({ tiny: "dist/bin.mjs" }))).toBe("toolchain=tiny-lib (a new or changed command)\n");
      expect(heldBetween(lock(listed), moved({ tiny: "bin.mjs", other: "bin.mjs" }))).toBe("toolchain=tiny-lib (a new or changed command)\n");
      // The same command at the same place, or one dropped, puts nothing new on PATH.
      expect(heldBetween(lock(listed), moved({ tiny: "bin.mjs" }))).toBe("toolchain=\n");
      expect(heldBetween(lock(listed), moved())).toBe("toolchain=\n");
    });

    it("passes a direct update that moves nothing the toolchain runs, with what its own tree gains or loses", () => {
      expect(found(BEFORE)).toBe("toolchain=\n");
      expect(found({ ...BEFORE, "node_modules/hono": at("4.10.1") })).toBe("toolchain=\n");
      // react-router's own new dependency, and its own copy of ms, which Wrangler does not resolve.
      const routerGains = {
        ...BEFORE,
        "node_modules/react-router": at("7.9.1", { dependencies: { cookie: "^1.0.0", ms: "^2.0.0", "set-cookie-parser": "^2.7.0" } }),
        "node_modules/react-router/node_modules/ms": at("2.0.1"),
        "node_modules/set-cookie-parser": at("2.7.1"),
      };
      expect(found(routerGains)).toBe("toolchain=\n");
      // A dependency it no longer needs, gone.
      const routerDrops: Record<string, Entry> = { ...BEFORE, "node_modules/react-router": at("7.9.2", { dependencies: { ms: "^2.0.0" } }) };
      const { ["node_modules/cookie"]: _cookie, ...routerLoses } = routerDrops;
      expect(_cookie).toBeDefined();
      expect(found(routerLoses)).toBe("toolchain=\n");
    });

    it("holds an ms bump inside Wrangler's tree, the review's case, and whatever else a toolchain package runs", () => {
      // A security update for ms alone: Wrangler resolves it through agentkeepalive and humanize-ms.
      expect(found({ ...BEFORE, "node_modules/ms": at("2.1.4") })).toBe("toolchain=ms (run by the toolchain)\n");
      // A direct update of the app's own that moves a copy Wrangler shares.
      expect(found({ ...BEFORE, "node_modules/tiny-lib": at("1.0.1", { dependencies: { ms: "^2.1.4" } }), "node_modules/ms": at("2.1.4") })).toBe(
        "toolchain=ms (run by the toolchain)\n",
      );
      // A peer vite loads when it is there: lightningcss, the app's own direct dependency, runs in the build.
      expect(found({ ...BEFORE, "node_modules/lightningcss": at("1.30.2") })).toBe("toolchain=lightningcss (run by the toolchain)\n");
      // Wrangler resolves a copy under it first: moving that one moves what it runs.
      const own = {
        ...BEFORE,
        "node_modules/wrangler": at("4.167.0", { dependencies: { "@cloudflare/workers-utils": "0.57.0", agentkeepalive: "^4.5.0", esbuild: "0.28.2", ms: "^3.0.0" } }),
        "node_modules/wrangler/node_modules/ms": at("3.0.0"),
      };
      expect(heldBetween(lock(own), lock({ ...own, "node_modules/wrangler/node_modules/ms": at("3.0.1") }))).toBe("toolchain=ms (run by the toolchain)\n");
    });

    it("holds what arrives where a toolchain package loads it as an optional peer: encoding, bufferutil (the review)", () => {
      // node-fetch loads encoding, and miniflare's ws loads bufferutil and utf-8-validate, whenever they are installed,
      // inside the Wrangler upload, where both read CLOUDFLARE_API_TOKEN.
      expect(found({ ...BEFORE, "node_modules/hono": at("4.10.1", { dependencies: { encoding: "^0.1.13" } }), "node_modules/encoding": at("0.1.13") })).toBe(
        "toolchain=encoding (run by the toolchain)\n",
      );
      expect(found({ ...BEFORE, "node_modules/tiny-lib": at("1.0.1", { dependencies: { bufferutil: "^4.0.9", ms: "^2.0.0" } }), "node_modules/bufferutil": at("4.0.9") })).toBe(
        "toolchain=bufferutil (run by the toolchain)\n",
      );
      expect(found({ ...BEFORE, "node_modules/tiny-lib": at("1.0.1", { dependencies: { ms: "^2.0.0", "utf-8-validate": "^6.0.5" } }), "node_modules/utf-8-validate": at("6.0.5") })).toBe(
        "toolchain=utf-8-validate (run by the toolchain)\n",
      );
    });

    it("follows every optional peer but the edges reviewed as never loaded at release: workers-utils to vitest", () => {
      // Wrangler's @cloudflare/workers-utils names vitest as an optional peer for its test helpers alone.
      expect(found({ ...BEFORE, "node_modules/vitest": at("4.0.9", { dependencies: { tinyexec: "^1.0.0" }, peerDependencies: { jsdom: "*", "@types/node": "*" }, peerDependenciesMeta: { jsdom: { optional: true }, "@types/node": { optional: true } } }), "node_modules/tinyexec": at("1.0.3") })).toBe(
        "toolchain=\n",
      );
      expect(found({ ...BEFORE, "node_modules/jsdom": at("27.2.1", { dependencies: { "whatwg-url": "^15.0.0" } }) })).toBe("toolchain=\n");
      // A type package is never held, not even as an indirect update: no code of it runs.
      expect(found({ ...BEFORE, "node_modules/@types/node": at("24.10.2", { dependencies: { "undici-types": "~7.16.0" } }) })).toBe("toolchain=\n");
      expect(found({ ...BEFORE, "node_modules/@types/estree": at("1.0.8") })).toBe("toolchain=\n");
      // What Vite and Wrangler run stays held: a Vite dependency, ms inside Wrangler, and Vite's optional peers.
      expect(found({ ...BEFORE, "node_modules/picomatch": at("4.0.4") })).toBe("toolchain=picomatch (run by the toolchain)\n");
      expect(found({ ...BEFORE, "node_modules/ms": at("2.1.4") })).toBe("toolchain=ms (run by the toolchain)\n");
      expect(found({ ...BEFORE, "node_modules/terser": at("5.44.1") })).toBe("toolchain=terser (run by the toolchain)\n");
      expect(found({ ...BEFORE, "node_modules/jiti": at("2.6.2") })).toBe("toolchain=jiti (run by the toolchain)\n");
      // An optional peer nobody has reviewed is held.
      const unheard = {
        ...BEFORE,
        "node_modules/vite": at("8.3.8", {
          dependencies: { esbuild: "^0.28.0", picomatch: "^4.0.0", rolldown: "1.2.19" },
          peerDependencies: { ...VITE_PEERS.peerDependencies, "unheard-of": "*" },
          peerDependenciesMeta: { ...VITE_PEERS.peerDependenciesMeta, "unheard-of": { optional: true } },
        }),
        "node_modules/unheard-of": at("1.0.0"),
      };
      expect(heldBetween(lock(unheard), lock({ ...unheard, "node_modules/unheard-of": at("1.0.1") }))).toBe("toolchain=unheard-of (run by the toolchain)\n");
      // The reviewed edge is an optional peer's alone: were vitest a peer workers-utils requires, it would be followed.
      const required = { ...BEFORE, "node_modules/@cloudflare/workers-utils": at("0.57.0", { peerDependencies: { vitest: "*" } }) };
      expect(heldBetween(lock(required), lock({ ...required, "node_modules/tinyexec": at("1.0.3") }))).toBe("toolchain=tinyexec (run by the toolchain)\n");
    });

    it("holds every indirect update, whatever its name, as nothing the app depends on directly explains it", () => {
      expect(found({ ...BEFORE, "node_modules/cookie": at("1.0.3") })).toBe("toolchain=cookie (indirect)\n");
      expect(found({ ...BEFORE, "node_modules/react-router/node_modules/ms": at("2.0.1") })).toBe("toolchain=ms (indirect)\n");
      expect(found({ ...BEFORE, "node_modules/hono/node_modules/qs": at("6.14.1") })).toBe("toolchain=qs (indirect)\n");
    });

    it("names each toolchain package whose installed copy moved, at any depth, by version or by integrity alone", () => {
      // A vite update that moves esbuild with it: both build the release.
      expect(found({ ...BEFORE, "node_modules/vite": at("8.3.9", { dependencies: { esbuild: "^0.28.0", picomatch: "^4.0.0", rolldown: "1.2.19" }, ...VITE_PEERS }), "node_modules/esbuild": at("0.28.3", { optionalDependencies: { "@esbuild/linux-x64": "0.28.2" } }) })).toBe(
        "toolchain=esbuild, vite\n",
      );
      // The Cloudflare Vite plugin's own Wrangler, below the top level.
      expect(found({ ...BEFORE, "node_modules/@cloudflare/vite-plugin/node_modules/wrangler": at("4.169.0") })).toBe("toolchain=wrangler\n");
      // The same version from other bytes.
      expect(found({ ...BEFORE, "node_modules/@esbuild/linux-x64": { version: "0.28.2", integrity: "sha512-other" } })).toBe("toolchain=@esbuild/linux-x64\n");
      expect(found({ ...BEFORE, "node_modules/drizzle-kit/node_modules/esbuild": at("0.25.13") })).toBe("toolchain=esbuild\n");
    });

    it("names a toolchain copy the update adds or removes", () => {
      const { ["node_modules/drizzle-kit/node_modules/esbuild"]: _removed, ...without } = BEFORE;
      expect(_removed).toBeDefined();
      expect(found(without)).toBe("toolchain=esbuild\n");
      expect(found({ ...BEFORE, "node_modules/hono/node_modules/miniflare": at("5.0.0") })).toBe("toolchain=miniflare\n");
    });

    it("counts a copy whose download source moved, with no integrity to say so, as moved", () => {
      // The safety review: version and integrity alone let an entry without integrity change where it downloads from.
      const from = (url: string) => ({ version: "2.1.3", resolved: url });
      const before = { ...BEFORE, "node_modules/ms": from("https://registry.npmjs.org/ms/-/ms-2.1.3.tgz"), "node_modules/cookie": from("https://registry.npmjs.org/cookie/-/cookie-1.0.2.tgz") };
      expect(heldBetween(lock(before), lock({ ...before, "node_modules/ms": from("https://elsewhere.example/ms-2.1.3.tgz") }))).toBe(
        "toolchain=ms (run by the toolchain)\n",
      );
      expect(heldBetween(lock(before), lock({ ...before, "node_modules/cookie": from("https://elsewhere.example/cookie-1.0.2.tgz") }))).toBe(
        "toolchain=cookie (indirect)\n",
      );
      expect(heldBetween(lock(before), lock(before))).toBe("toolchain=\n");
    });

    it("holds an update that changes any file but the root package.json and package-lock.json", () => {
      // Only the root lockfile is read: an update in another npm directory, or a change to any other file, is held.
      expect(found(BEFORE, { [compare]: changed("package-lock.json") })).toBe("toolchain=\n");
      expect(found(BEFORE, { [compare]: changed("package.json") })).toBe("toolchain=\n");
      expect(found(BEFORE, { [compare]: changed("package.json", "package-lock.json", "site/package-lock.json") })).toBe(
        "toolchain=site/package-lock.json (outside the root package files)\n",
      );
      expect(found(BEFORE, { [compare]: changed(".github/workflows/ci.yml") })).toBe("toolchain=.github/workflows/ci.yml (outside the root package files)\n");
      // A rename counts by both its names.
      const renamed = JSON.stringify({ files: [{ filename: "package.json", previous_filename: "site/package.json", status: "renamed" }] });
      expect(found(BEFORE, { [compare]: renamed })).toBe("toolchain=site/package.json (outside the root package files)\n");
    });

    it("fails, and so merges nothing, when a lockfile or the tested merge cannot be read", () => {
      expect(found(BEFORE, { [compare]: null })).toMatch(/^failed/);
      expect(found(BEFORE, { [compare]: JSON.stringify({ files: [] }) })).toMatch(/^failed/);
      expect(found(BEFORE, { [compare]: JSON.stringify({ message: "Not Found" }) })).toMatch(/^failed/);
      expect(found("not json")).toMatch(/^failed/);
      expect(found(JSON.stringify({ name: "app", lockfileVersion: 3 }))).toMatch(/^failed/);
      expect(found("")).toMatch(/^failed/);
      expect(found(BEFORE, { [contents(MAIN)]: null })).toMatch(/^failed/);
      expect(found(BEFORE, { [commit]: JSON.stringify({ sha: MERGED, parents: [] }) })).toMatch(/^failed/);
      expect(found(BEFORE, { [commit]: null })).toMatch(/^failed/);
    });

    describe("on this repository's own package-lock.json", () => {
      type Packages = Record<string, Record<string, unknown>>;
      const real = readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8");
      /** The real lockfile, edited. */
      const edited = (edit: (packages: Packages) => void) => {
        const copy = JSON.parse(real) as { packages: Packages };
        edit(copy.packages);
        return JSON.stringify(copy);
      };
      /** A package's next patch, as a patch update writes it: the version, its address and its integrity. */
      const patched = (packages: Packages, path: string, more: Record<string, unknown> = {}) => {
        const entry = packages[path];
        expect(entry, path).toBeDefined();
        const version = String(entry!.version);
        const next = version.replace(/\d+$/, (patch) => String(Number(patch) + 1));
        packages[path] = { ...entry, version: next, resolved: String(entry!.resolved).replace(version, next), integrity: `sha512-${path}@${next}`, ...more };
      };
      /** A package that arrives with an update. */
      const added = (packages: Packages, name: string, version: string) => {
        expect(packages[`node_modules/${name}`], name).toBeUndefined();
        packages[`node_modules/${name}`] = { version, resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`, integrity: `sha512-${name}@${version}` };
      };

      it("merges a patch of a direct dependency the toolchain does not run, its test stack's and the type packages' too", () => {
        expect(heldBetween(real, real)).toBe("toolchain=\n");
        expect(heldBetween(real, edited((packages) => patched(packages, "node_modules/hono")))).toBe("toolchain=\n");
        expect(heldBetween(real, edited((packages) => patched(packages, "node_modules/leaflet")))).toBe("toolchain=\n");
        expect(heldBetween(real, edited((packages) => patched(packages, "node_modules/vitest")))).toBe("toolchain=\n");
        expect(heldBetween(real, edited((packages) => patched(packages, "node_modules/@types/node")))).toBe("toolchain=\n");
      });

      it("merges a patch of Next or of React: neither runs beside the token", () => {
        // next build runs only in the build job, which holds no secret (prepare-release, in a clean copy). In the
        // release job Wrangler bundles only Hono and this repository's own src/worker and src/lib, and out/ arrives as
        // regular files that take-build filters. So Next is no toolchain root, and a Next update, with the @next
        // packages it moves, merges like any direct one; so does React's.
        const next = edited((packages) => {
          const paths = Object.keys(packages).filter((path) => /^node_modules\/(?:next|@next\/(?:env|swc-[^/]+))$/.test(path));
          expect(paths).toContain("node_modules/@next/swc-linux-x64-gnu");
          for (const path of paths) patched(packages, path);
        });
        expect(heldBetween(real, next)).toBe("toolchain=\n");
        const react = edited((packages) => {
          patched(packages, "node_modules/react");
          patched(packages, "node_modules/react-dom");
        });
        expect(heldBetween(real, react)).toBe("toolchain=\n");
      });

      it("holds an ms bump inside Wrangler's tree, and a Wrangler or Cloudflare test-runner update", () => {
        expect(heldBetween(real, edited((packages) => patched(packages, "node_modules/ms")))).toBe("toolchain=ms (run by the toolchain)\n");
        expect(heldBetween(real, edited((packages) => patched(packages, "node_modules/wrangler")))).toBe("toolchain=wrangler\n");
        expect(heldBetween(real, edited((packages) => patched(packages, "node_modules/@cloudflare/vitest-plugin")))).toBe("toolchain=@cloudflare/vitest-plugin\n");
      });

      it("holds encoding or bufferutil arriving with an unrelated update: node-fetch and ws load them in the Wrangler upload", () => {
        const encoding = edited((packages) => {
          patched(packages, "node_modules/hono", { dependencies: { encoding: "^0.1.13" } });
          added(packages, "encoding", "0.1.13");
        });
        expect(heldBetween(real, encoding)).toBe("toolchain=encoding (run by the toolchain)\n");
        const bufferutil = edited((packages) => {
          patched(packages, "node_modules/leaflet", { dependencies: { bufferutil: "^4.0.9" } });
          added(packages, "bufferutil", "4.0.9");
        });
        expect(heldBetween(real, bufferutil)).toBe("toolchain=bufferutil (run by the toolchain)\n");
      });

      it("holds a change of download source alone (resolved) inside the closure; a direct dependency's own goes as its update would", () => {
        const elsewhere = (packages: Packages, path: string) => {
          packages[path] = { ...packages[path], resolved: `https://elsewhere.example/${path}.tgz` };
        };
        expect(heldBetween(real, edited((packages) => elsewhere(packages, "node_modules/ms")))).toBe("toolchain=ms (run by the toolchain)\n");
        expect(heldBetween(real, edited((packages) => elsewhere(packages, "node_modules/node-fetch")))).toBe("toolchain=node-fetch (run by the toolchain)\n");
        expect(heldBetween(real, edited((packages) => elsewhere(packages, "node_modules/hono")))).toBe("toolchain=\n");
      });

      it("holds a change to any other file, beside an update that would merge by itself", () => {
        const hono = edited((packages) => patched(packages, "node_modules/hono"));
        expect(heldBetween(real, hono, { [compare]: changed("package.json", "package-lock.json") })).toBe("toolchain=\n");
        expect(heldBetween(real, hono, { [compare]: changed("package-lock.json", ".github/workflows/deploy.yml") })).toBe(
          "toolchain=.github/workflows/deploy.yml (outside the root package files)\n",
        );
        expect(heldBetween(real, hono, { [compare]: changed("package-lock.json", "worker/package-lock.json") })).toBe(
          "toolchain=worker/package-lock.json (outside the root package files)\n",
        );
      });

      it("holds an optional peer of a toolchain package that nobody has reviewed", () => {
        const unheard = edited((packages) => {
          const wrangler = packages["node_modules/wrangler"]!;
          packages["node_modules/wrangler"] = {
            ...wrangler,
            peerDependencies: { ...(wrangler.peerDependencies as Record<string, string>), "unheard-of": "*" },
            peerDependenciesMeta: { ...(wrangler.peerDependenciesMeta as Record<string, unknown>), "unheard-of": { optional: true } },
          };
          added(packages, "unheard-of", "1.0.0");
        });
        const bumped = JSON.parse(unheard) as { packages: Packages };
        patched(bumped.packages, "node_modules/unheard-of");
        expect(heldBetween(unheard, JSON.stringify(bumped))).toBe("toolchain=unheard-of (run by the toolchain)\n");
      });
    });
  });

  it("label a toolchain update daily-run, making the label when there is none, with the job's own pull-requests: write", { timeout: 60_000 }, () => {
    // Creating a label, and adding one to a pull request, each take Pull requests (write) or Issues (write).
    const label = stepsOf(jobSection(workflow("ci.yml"), "merge-dependabot")).find((step) => stepValue(step, "id") === "daily-run") ?? "";
    const env = { GH_TOKEN: "stand-in", GH_REPO: "example/app", PR_URL: "https://github.com/example/app/pull/7" };
    const create = "label create daily-run --force --color 5319E7 --description Left for the estate's daily run: a build and deploy toolchain update";
    const add = "pr edit https://github.com/example/app/pull/7 --add-label daily-run";

    expect(runStep(label, { ...env, PATH: fakeGhRoutes({ [create]: "", [add]: "" }) }).status).toBe(0);
    expect(runStep(label, { ...env, PATH: fakeGhRoutes({ [create]: null, [add]: "" }) }).status).not.toBe(0);
    expect(runStep(label, { ...env, PATH: fakeGhRoutes({ [create]: "", [add]: null }) }).status).not.toBe(0);
    expect(jobSection(workflow("ci.yml"), "merge-dependabot")).toMatch(/\n {6}pull-requests: write # merge, and label/);
  });

  describe("the merge job's check that main has not moved since the checks", { timeout: 60_000 }, () => {
    // From the app template. The toolchain check compares the lockfile of the commit the checks ran on with its first
    // parent's, which is what a merge puts on main only while main is still that parent.
    const job = () => jobSection(workflow("ci.yml"), "merge-dependabot");
    const check = () => stepsOf(job()).find((step) => stepValue(step, "name") === "Check that main has not moved") ?? "";
    // github.sha: GitHub's merge of the pull request into main, which the checks ran on; its first parent is main then.
    const TESTED = "1111111111111111111111111111111111111111";
    const BASE = "2222222222222222222222222222222222222222";
    const NEWER = "3333333333333333333333333333333333333333";
    const HEAD = "4444444444444444444444444444444444444444";
    const merged = JSON.stringify({ sha: TESTED, parents: [{ sha: BASE }, { sha: HEAD }] });
    const ask = (main: string | null, merge: string | null = merged) =>
      runStep(check(), {
        GH_REPO: "example/app",
        GITHUB_SHA: TESTED,
        PATH: fakeGhRoutes({
          [`api repos/example/app/commits/${TESTED}`]: merge,
          "api repos/example/app/commits/main": main === null ? null : JSON.stringify({ sha: main }),
        }),
      });
    const outputs = (text: string) => Object.fromEntries(text.split("\n").filter(Boolean).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));

    it("merges only while main is the commit the checks ran on", () => {
      // --match-head-commit pins the pull request's head, not main: a squash onto a main that moved since would put the
      // two together untested. The pull request waits for a rebase, whose checks run again.
      const names = stepsOf(job()).map((step) => stepValue(step, "name"));
      expect(names.indexOf("Check that main has not moved")).toBeGreaterThan(-1);
      expect(names.indexOf("Check that main has not moved")).toBe(names.indexOf("Merge the tested commit") - 1);
      expect(stepValue(stepWith(job(), "gh pr merge"), "if")).toContain("steps.base.outputs.current == 'true'");

      const same = ask(BASE);
      expect(same.status).toBe(0);
      expect(outputs(same.output)).toEqual({ tested: BASE, main: BASE, current: "true" });

      const moved = ask(NEWER);
      expect(moved.status).toBe(0);
      expect(outputs(moved.output)).toEqual({ tested: BASE, main: NEWER, current: "false" });
    });

    it("fails, so nothing is merged, when either commit cannot be read", () => {
      expect(ask(null).status).not.toBe(0);
      expect(ask(BASE, null).status).not.toBe(0);
      expect(ask(BASE, JSON.stringify({ sha: TESTED, parents: [] })).status).not.toBe(0);
      expect(ask("not a commit").status).not.toBe(0);
    });
  });

  it("name every Deploy step, so the merge job can read a run's steps by name", () => {
    // Unnamed steps get generated names, and the checkout step's would change with its pin.
    const names = (job: string) => stepsOf(jobSection(workflow("deploy.yml"), job)).map((step) => stepValue(step, "name"));
    expect(names("gate")).toEqual(["Check for a Cloudflare token", "Check the head of main"]);
    expect(names("build")).toEqual(["Check out", "Set up Node", "Audit", "Prepare the release", "Keep the build"]);
    expect(names("release")).toEqual([
      "Check out",
      "Set up Node",
      "Install Wrangler",
      "Fetch the build",
      "Take the build",
      "Check the head of main again",
      "Release",
      "Released",
    ]);
  });

  describe("the merge job's check that releases are automatic", { timeout: 60_000 }, () => {
    const job = () => jobSection(workflow("ci.yml"), "merge-dependabot");
    const check = () => stepsOf(job())[0] ?? "";
    const RUNS = (page: number) =>
      `api repos/example/app/actions/workflows/deploy.yml/runs?branch=main&status=completed&per_page=100&page=${page}`;
    const jobsOf = (id: number) => `api repos/example/app/actions/runs/${id}/jobs`;

    /**
     * A completed Deploy run on main, and its job's steps by name (null: no job ran). Its conclusion is success,
     * or cancelled when no job ran, unless given.
     */
    function deployRun(id: number, steps: Record<string, string> | null, event = "push", conclusion?: string) {
      const run = {
        id,
        event,
        head_branch: "main",
        status: "completed",
        conclusion: conclusion ?? (steps ? "success" : "cancelled"),
      };
      const jobs = {
        total_count: steps ? 1 : 0,
        jobs: steps
          ? [{ name: "deploy", steps: Object.entries(steps).map(([name, conclusion]) => ({ name, conclusion })) }]
          : [],
      };
      return { run, jobs };
    }
    const gated = { "Check for a Cloudflare token": "success", "Check the head of main": "success" };
    const released = { ...gated, "Prepare the release": "success", Release: "success", Released: "success" };
    // promote ran and released nothing on purpose: a nightly refresh while production runs another commit.
    const releasedNothing = { ...gated, "Prepare the release": "success", Release: "success", Released: "skipped" };
    const noToken = { "Check for a Cloudflare token": "success", "Check the head of main": "skipped" };
    // The head check passed and said the run is for an older commit: the build and release jobs never ran.
    const olderCommit = gated;
    const failed = { ...gated, "Prepare the release": "success", Release: "failure", Released: "skipped" };
    const buildFailed = { ...gated, "Prepare the release": "failure" };
    const MAIN = "0123456789abcdef0123456789abcdef01234567";

    /**
     * Runs the check with a stand-in gh that answers these Deploy runs, a hundred to a page as the API pages them
     * (null: that call fails).
     */
    const rerunForOlder = {
      ...gated,
      "Prepare the release": "success",
      "Check the head of main again": "success",
      Release: "skipped",
    };

    function decide(
      runs: ReturnType<typeof deployRun>[] | null,
      failingJobs: number[] = [],
      production: string | null = JSON.stringify({ ok: true, version: { id: "v", tag: MAIN.slice(0, 12) } }),
    ) {
      const routes: Record<string, string | null> = { "api repos/example/app/commits/main --jq .sha": MAIN };
      if (runs === null) {
        routes[RUNS(1)] = null;
      } else {
        for (let page = 1; page === 1 || (page - 1) * 100 < runs.length; page += 1) {
          const slice = runs.slice((page - 1) * 100, page * 100);
          routes[RUNS(page)] = JSON.stringify({ total_count: runs.length, workflow_runs: slice.map((r) => r.run) });
        }
      }
      for (const { run, jobs } of runs ?? []) {
        routes[jobsOf(run.id)] = failingJobs.includes(run.id) ? null : JSON.stringify(jobs);
      }
      const result = runStep(check(), { PATH: `${fakeCurl(production)}:${fakeGhRoutes(routes)}`, GH_REPO: "example/app" });
      expect(result.status).toBe(0);
      return result.output;
    }

    it("reads the Deploy runs with the job's own token, and refers to no secret", () => {
      expect(stepValue(check(), "name")).toBe("Check that releases are automatic");
      expect(stepValue(check(), "env")).toContain("GH_TOKEN: ${{ github.token }}");
      expect(job()).not.toContain("secrets.");
      const merge = stepsOf(job()).find((step) => stepValue(step, "run").includes("gh pr merge")) ?? "";
      expect(stepValue(merge, "if")).toContain("steps.releases.outputs.automatic == 'true'");
    });

    it("says automatic when the newest run that released or tried to released, naming main's head it checked", () => {
      expect(decide([deployRun(101, released)])).toBe(
        `automatic=true\nreason=Deploy run 101 on main released\nhead=${MAIN}\n`,
      );
    });

    it("passes over a re-run whose release job found main had moved on", () => {
      expect(decide([deployRun(102, rerunForOlder), deployRun(101, released)])).toBe(
        `automatic=true\nreason=Deploy run 101 on main released\nhead=${MAIN}\n`,
      );
    });

    it("says not automatic when that run released nothing, as without a token, or failed", () => {
      expect(decide([deployRun(101, noToken)])).toBe(
        "automatic=false\nreason=the newest Deploy run on main, 101, released nothing: it ended (success) without a Release step\n",
      );
      expect(decide([deployRun(102, failed), deployRun(101, released)])).toContain("automatic=false\n");
    });

    it("tells a release apart from a run that released nothing on purpose, and looks past the latter", () => {
      expect(decide([deployRun(102, releasedNothing, "schedule"), deployRun(101, released)])).toBe(
        `automatic=true\nreason=Deploy run 101 on main released\nhead=${MAIN}\n`,
      );
      expect(decide([deployRun(102, releasedNothing, "schedule")])).toBe(
        "automatic=false\nreason=no Deploy run on main has released or tried to\n",
      );
    });

    it("merges only while production runs main's head, the merge commit's parent, so a rollback stays in place", () => {
      // After a rollback production runs an older commit; a merge would release main, the bad commit with it.
      const rolledBack = JSON.stringify({ ok: true, version: { id: "v", tag: "fedcba987654" } });
      expect(decide([deployRun(101, released)], [], rolledBack)).toBe(
        "automatic=false\nreason=production runs fedcba987654, not main's head 0123456789ab: a rollback may be in place, and a merge would release main over it\n",
      );
      expect(decide([deployRun(101, released)], [], null)).toBe(
        "automatic=false\nreason=production runs an unknown version, not main's head 0123456789ab: a rollback may be in place, and a merge would release main over it\n",
      );
    });

    it("passes over runs that say nothing: one for an older commit, and one cancelled before it started", () => {
      expect(decide([deployRun(103, olderCommit, "workflow_dispatch"), deployRun(102, null), deployRun(101, released)])).toBe(
        `automatic=true\nreason=Deploy run 101 on main released\nhead=${MAIN}\n`,
      );
      expect(decide([deployRun(102, null), deployRun(101, olderCommit)])).toBe(
        "automatic=false\nreason=no Deploy run on main has released or tried to\n",
      );
      expect(decide([])).toContain("automatic=false\n");
    });

    it("says not automatic when the newest run failed before its steps, rather than passing over it", () => {
      // An invalid workflow, or an action that cannot be resolved: no Release step, but not cancelled either.
      expect(decide([deployRun(103, null, "push", "startup_failure"), deployRun(101, released)])).toBe(
        "automatic=false\nreason=the newest Deploy run on main, 103, released nothing: it ended (startup_failure) without a Release step\n",
      );
      expect(decide([deployRun(102, { "Set up job": "failure" }, "push", "failure"), deployRun(101, released)])).toBe(
        "automatic=false\nreason=the newest Deploy run on main, 102, released nothing: it ended (failure) without a Release step\n",
      );
    });

    it("counts runs started by a push, by hand or by the nightly schedule, and no others", () => {
      expect(decide([deployRun(104, released, "repository_dispatch")])).toContain("automatic=false\n");
      expect(decide([deployRun(105, failed, "schedule"), deployRun(101, released)])).toContain("automatic=false\n");
      expect(decide([deployRun(105, released, "schedule")])).toBe(`automatic=true\nreason=Deploy run 105 on main released\nhead=${MAIN}\n`);
    });

    it("says not automatic when the newest run's build failed, rather than taking it for an older commit's", () => {
      // The head check passed and the Release step was skipped, as for an older commit, but because the build failed.
      expect(decide([deployRun(106, buildFailed, "push", "failure"), deployRun(101, released)])).toBe(
        "automatic=false\nreason=the newest Deploy run on main that tried to release, 106, did not: its Prepare the release step was failure\n",
      );
    });

    // A hundred and one runs, each read through a stand-in gh process: slow on a busy machine.
    // Each page is a stand-in gh run by bash: under a full parallel run on a loaded machine it took past 60 s.
    it("reads past the first page of runs, a hundred at a time", { timeout: 120_000 }, () => {
      const quiet = Array.from({ length: 100 }, (_, index) => deployRun(1_000 - index, olderCommit, "schedule"));
      expect(decide([...quiet, deployRun(101, released)])).toBe(`automatic=true\nreason=Deploy run 101 on main released\nhead=${MAIN}\n`);
    });

    it("says not automatic when the Actions API cannot be read", () => {
      const unread = "automatic=false\nreason=the Actions API could not be read\n";
      expect(decide(null)).toBe(unread);
      expect(decide([deployRun(101, released)], [101])).toBe(unread);
    });

    it("says so in the summary, with the reason", () => {
      const say = stepWith(job(), "Say what happened");
      const summary = runStep(say, {
        PR_URL: "https://github.com/example/app/pull/7",
        AUTOMATIC: "false",
        REASON: "no Deploy run on main has released or tried to",
        METADATA: "success",
        MERGE: "skipped",
        RELEASE: "skipped",
      }).summary.trim();
      expect(summary).toBe(
        "Left for review: https://github.com/example/app/pull/7. Releases are not automatic yet (no Deploy run on main has released or tried to), so a merge would not reach production. Merge it after review and release it from a workstation (docs/DELIVERY.md).",
      );
    });
  });

  it("start the release in a step of its own, only after a merge onto the head that was checked", { timeout: 60_000 }, () => {
    const job = jobSection(workflow("ci.yml"), "merge-dependabot");
    expect(stepValue(stepWith(job, "gh pr merge"), "run")).not.toContain("gh workflow run");
    const release = stepWith(job, "gh workflow run");
    expect(stepValue(release, "if")).toBe("steps.merge.outcome == 'success'");
    expect(stepValue(release, "env")).toContain("CHECKED: ${{ steps.releases.outputs.head }}");

    // Production was checked against main's head; if main moved before the merge, the merge commit's parent is
    // another commit, and its release would go out unchecked.
    const merged = "1111111111111111111111111111111111111111";
    const checked = "0123456789abcdef0123456789abcdef01234567";
    const start = (parent: string) =>
      runStep(release, {
        PATH: fakeGhRoutes({
          "pr view https://github.com/example/app/pull/7 --json mergeCommit --jq .mergeCommit.oid": merged,
          [`api repos/example/app/commits/${merged} --jq .parents[0].sha`]: parent,
          [`workflow run deploy.yml --ref main -f expected-live=${checked}`]: "",
        }),
        GH_REPO: "example/app",
        PR_URL: "https://github.com/example/app/pull/7",
        CHECKED: checked,
      });
    expect(start(checked).status).toBe(0);
    const moved = start("2222222222222222222222222222222222222222");
    expect(moved.status).not.toBe(0);
    expect(moved.stdout).toContain("::notice title=Release not started::");
  });

  it("say plainly in the run's summary what happened to the update", { timeout: 60_000 }, () => {
    const step = stepWith(jobSection(workflow("ci.yml"), "merge-dependabot"), "Say what happened");
    expect(stepValue(step, "if")).toBe("always()");
    const update = {
      PR_URL: "https://github.com/example/app/pull/7",
      HEAD_SHA: "0123456789abcdef0123456789abcdef01234567",
      AUTOMATIC: "true",
      METADATA: "success",
      UPDATE_TYPE: "version-update:semver-minor",
      MAINTAINER_CHANGES: "false",
      TRUNCATED: "false",
      TOOLCHAIN_STEP: "success",
      TOOLCHAIN: "",
      BASE_CURRENT: "true",
    };
    const summary = (outcomes: Record<string, string>) => runStep(step, { ...update, ...outcomes }).summary.trim();

    expect(summary({ MERGE: "success", RELEASE: "success" })).toBe(
      "Merged https://github.com/example/app/pull/7 at 0123456789abcdef0123456789abcdef01234567, and started the release (deploy.yml on main).",
    );
    expect(summary({ MERGE: "success", RELEASE: "failure" })).toBe(
      "Merged https://github.com/example/app/pull/7 at 0123456789abcdef0123456789abcdef01234567, but the release did not start (failure), so production does not have it. Run the Deploy workflow on main from the Actions tab.",
    );
    expect(summary({ MERGE: "skipped", RELEASE: "skipped", UPDATE_TYPE: "version-update:semver-major" })).toBe(
      "Left for review: https://github.com/example/app/pull/7 is version-update:semver-major, maintainer changes: false, description truncated: false. Only a patch or minor update whose maintainers did not change and whose description is complete is merged.",
    );
    expect(summary({ METADATA: "failure", MERGE: "skipped", RELEASE: "skipped" })).toBe(
      "Left for review: https://github.com/example/app/pull/7. Its update type could not be read (failure).",
    );
    expect(summary({ MERGE: "failure", RELEASE: "skipped" })).toBe(
      "Left for review: GitHub did not merge https://github.com/example/app/pull/7 (failure). The merge step's log says why.",
    );
    expect(summary({ MERGE: "skipped", RELEASE: "skipped", BELOW_ONE: "drizzle-orm, drizzle-kit" })).toBe(
      "Left for review: https://github.com/example/app/pull/7 updates drizzle-orm, drizzle-kit, below 1.0, where semver lets a minor update (below 0.1, even a patch) change anything.",
    );
    expect(summary({ PACKAGES: "failure", MERGE: "skipped", RELEASE: "skipped" })).toBe(
      "Left for review: https://github.com/example/app/pull/7. Its list of updated packages could not be read (failure).",
    );
    // The toolchain, what it runs, a new or changed command, an indirect update or a change outside the root package files: the daily run's,
    // labelled, whether releases are automatic or not.
    const daily = (moved: string) =>
      `Left for the estate's daily run: https://github.com/example/app/pull/7 moves ${moved}: the build and deploy toolchain, what it runs, a new or changed command, an indirect update, or a change outside the root package files, none of which this job merges (docs/DELIVERY.md).`;
    expect(summary({ MERGE: "skipped", RELEASE: "skipped", TOOLCHAIN: "wrangler", LABELLED: "success" })).toBe(`${daily("wrangler")} It is labelled daily-run.`);
    expect(summary({ AUTOMATIC: "false", REASON: "no Deploy run on main has released or tried to", MERGE: "skipped", RELEASE: "skipped", TOOLCHAIN: "ms (run by the toolchain)", LABELLED: "failure" })).toBe(
      `${daily("ms (run by the toolchain)")} Labelling it daily-run failed (failure): label it by hand.`,
    );
    expect(summary({ MERGE: "skipped", RELEASE: "skipped", TOOLCHAIN_STEP: "failure" })).toBe(
      "Left for review: https://github.com/example/app/pull/7. Whether it moves the build and deploy toolchain, what that runs, a new or changed command, an indirect dependency or a file outside the root package files could not be read (failure).",
    );
    // Main moved after the checks ran, or whether it did could not be read: not merged.
    expect(
      summary({
        MERGE: "skipped",
        RELEASE: "skipped",
        BASE_CURRENT: "false",
        TESTED_BASE: "2222222222222222222222222222222222222222",
        MAIN_HEAD: "3333333333333333333333333333333333333333",
      }),
    ).toBe(
      "Left for review: https://github.com/example/app/pull/7 was tested on main at 2222222222222222222222222222222222222222, but main is now at 3333333333333333333333333333333333333333, so it was not merged: a squash onto the newer main would be untested. It waits for a rebase onto main, whose checks run again. Comment @dependabot rebase on it; Dependabot rebases by itself only on conflict.",
    );
    expect(summary({ MERGE: "skipped", RELEASE: "skipped", BASE_CURRENT: "" })).toBe(
      "Left for review: https://github.com/example/app/pull/7. Whether main moved since its checks ran could not be read (the step's log says why), so it was not merged.",
    );
  });

  it("leave an update whose description was cut short for review", () => {
    // fetch-metadata finds maintainer changes by reading the description; a long group's is truncated, and the
    // sections it lost are not read.
    const steps = stepsOf(jobSection(workflow("ci.yml"), "merge-dependabot"));
    const merge = steps.find((step) => stepValue(step, "run").includes("gh pr merge")) ?? "";
    expect(stepValue(merge, "if")).toContain("!contains(github.event.pull_request.body, '_Description has been truncated_')");
  });

  it("give the merge job only npm updates into main, named by what is allowed rather than what is not", () => {
    // A pull_request run uses the pull request's own copy of this workflow, so an Actions update would run the
    // fetch-metadata it proposes, with the write token, before any check of the update type. Listing what is
    // allowed keeps every other kind of branch out, including ecosystems added later, and so does the base:
    // a pull request into another branch is not a release.
    const jobIf = jobValue(jobSection(workflow("ci.yml"), "merge-dependabot"), "if");
    expect(jobIf).toContain("startsWith(github.head_ref, 'dependabot/npm_and_yarn/')");
    expect(jobIf).toContain("github.event.pull_request.base.ref == 'main'");
    expect(jobIf).not.toContain("!startsWith");
  });

  it("declare permissions that read at most in every workflow, and let only ci.yml's merge-dependabot write, with exactly its scopes (this round)", () => {
    expect(permissionProblems(readWorkflows(ROOT))).toEqual([]);
    const merge = readWorkflows(ROOT).find((w) => w.name === "ci.yml")!.jobs.find((j) => j.name === "merge-dependabot")!;
    expect(merge.value.permissions).toEqual({ contents: "write", "pull-requests": "write", actions: "write" });
  });

  it("let only the merge job write, and run nothing from the pull request there", () => {
    const job = jobSection(workflow("ci.yml"), "merge-dependabot");
    for (const permission of ["contents: write", "pull-requests: write", "actions: write"]) {
      expect(job).toContain(permission);
    }
    expect(job).not.toContain("actions/checkout");
    expect(job).not.toContain("npm ");
    for (const { name, text } of workflows) {
      expect(name === "ci.yml" ? text.replace(job, "") : text).not.toContain(": write");
    }
  });

  it("release main's head every night, after midnight in every US mainland time zone and before the daily check", () => {
    // The beach pages carry a tide table built with them; the nightly release keeps it at most a day old.
    const deploy = workflow("deploy.yml");
    expect(deploy).toMatch(/\n {2}schedule:\n/);
    const crons = [...deploy.matchAll(/cron: "([^"]+)"/g)].map((match) => match[1]!.split(" "));
    expect(crons).toHaveLength(1);
    const [minute, hour, day, month, weekday] = crons[0]!;
    expect([day, month, weekday]).toEqual(["*", "*", "*"]);
    expect(minute).not.toBe("0");
    // 08:00 UTC is midnight in the Pacific (standard time); the daily production check runs at 11:41 UTC.
    expect(Number(hour)).toBeGreaterThanOrEqual(8);
    expect(Number(hour)).toBeLessThan(11);
    // A scheduled run takes the same path as a push: main's head, the build, promote, which only refreshes what
    // production runs on a scheduled run (GITHUB_EVENT_NAME; test/scripts/release.test.ts).
    expect(stepsOf(jobSection(deploy, "gate")).map((step) => stepValue(step, "name"))).toContain("Check the head of main");
  });

  it("check every day, strictly", () => {
    const audit = workflow("audit.yml");
    expect(audit).toMatch(/\n {2}schedule:\n/);
    const crons = [...audit.matchAll(/cron: "([^"]+)"/g)].map((match) => match[1]!.split(" "));
    expect(crons).toHaveLength(1);
    const [minute, , day, month, weekday] = crons[0]!;
    expect([day, month, weekday]).toEqual(["*", "*", "*"]); // every day
    expect(minute).not.toBe("0"); // off the hour, when GitHub's scheduler is busiest
    expect(audit).toMatch(/\n {2}workflow_dispatch:/);
    const steps = stepsOf(jobSection(audit, "audit"));
    expect(steps.some((step) => stepValue(step, "run") === "npm run audit -- --strict")).toBe(true);
  });

  it("check every day that production runs the head of main, once releases are automatic", () => {
    // A fix that merged but never reached production would otherwise reach nobody: Dependabot and the workflow
    // token are not people. The scheduled run's failure email reaches the owner.
    const job = jobSection(workflow("audit.yml"), "production");
    // Started by hand on another branch, it would compare production with that branch's head and fail for nothing.
    expect(jobValue(job, "if")).toBe("github.ref == 'refs/heads/main'");
    const [check, ...rest] = stepsOf(job);
    // Whether releases are automatic it reads from the Deploy runs on main, with its own read-only token: never from
    // the Cloudflare token's secret, which would put the token in this job's runner.
    expect(stepValue(check!, "env")).not.toMatch(/secrets/i);
    expect(stepValue(check!, "env")).toContain("GH_TOKEN: ${{ github.token }}");
    expect(rest.length).toBeGreaterThan(0);
    for (const step of rest) {
      expect(stepValue(step, "if")).toBe("steps.releases.outputs.automatic == 'true'");
    }
    // Tagged as promote tags a release, at the site's own address: the workers.dev one carries the account's
    // subdomain, which this public repository and its public logs never name. Run with node itself, never npm run.
    const health = stepsOf(job).find((step) => stepValue(step, "name") === "Production runs the head of main") ?? "";
    const { origin } = readProject();
    // The beach pages must have been built within two days: three skipped nightly refreshes in a row fail it.
    // health.mjs reads main's commit itself (--expect-head, as promote tags it): the line is literal.
    expect(stepValue(health, "run")).toBe(
      `node scripts/health.mjs ${origin} --expect-head --built-within-days 2`,
    );
    expect(TAG_ARGS).toEqual(["rev-parse", "--short=12", "HEAD"]);
  });

  describe("the daily check's test for whether releases are automatic", { timeout: 60_000 }, () => {
    const job = () => jobSection(workflow("audit.yml"), "production");
    const check = () => stepsOf(job())[0]!;
    const RUNS = "api repos/example/app/actions/workflows/deploy.yml/runs?branch=main&status=success&per_page=100";
    const page = (n: number) => `${RUNS}&page=${n}`;
    /** A successful run on main that took `seconds`; a run that released took minutes, one with no token seconds. */
    const run = (id: number, event = "push", seconds = 600) => ({
      id,
      event,
      head_branch: "main",
      status: "completed",
      conclusion: "success",
      run_started_at: "2026-11-27T10:00:00Z",
      updated_at: new Date(Date.UTC(2026, 10, 27, 10, 0, seconds)).toISOString().replace(".000Z", "Z"),
    });
    const quick = (id: number) => run(id, "push", 12);
    const jobs = (steps: Record<string, string>) =>
      JSON.stringify({
        jobs: [{ name: "release", steps: Object.entries(steps).map(([name, conclusion]) => ({ name, conclusion })) }],
      });
    /** Runs the check, which names no secret, with a stand-in gh that answers these routes (null: that call fails). */
    const withoutSecret = (routes: Record<string, string | null>) => runStep(check(), { GH_REPO: "example/app", PATH: fakeGhRoutes(routes) });

    it("compares production with main once any Deploy run has released, reading the runs, never the token's secret", () => {
      // Whether the secret is set says nothing a runner may read: the secret lives in the production environment, and
      // a fix merged after it was deleted would otherwise reach nobody. The nightly schedule's runs count: a refresh
      // that released a version is a release.
      const after = withoutSecret({
        [page(1)]: JSON.stringify({ workflow_runs: [run(104), run(103, "schedule"), run(102, "workflow_dispatch"), run(101)] }),
        "api repos/example/app/actions/runs/104/jobs": jobs({ "Prepare the release": "skipped" }),
        "api repos/example/app/actions/runs/103/jobs": jobs({ Release: "success", Released: "success" }),
      });
      expect(after.status).toBe(0);
      expect(after.output).toBe("automatic=true\n");
      expect(after.stdout).toContain("::notice title=Production is compared with main::Deploy run 103 released");
    });

    it("counts only a run whose Released step succeeded: promote released a version", () => {
      // A nightly refresh while production runs another commit, or one NOAA missed a table in, succeeds and releases
      // nothing on purpose: its Release step succeeds, its Released step is skipped.
      const nothing = withoutSecret({
        [page(1)]: JSON.stringify({ workflow_runs: [run(102, "schedule"), run(101)] }),
        [page(2)]: JSON.stringify({ workflow_runs: [] }),
        "api repos/example/app/actions/runs/102/jobs": jobs({ Release: "success", Released: "skipped" }),
        "api repos/example/app/actions/runs/101/jobs": jobs({ "Check for a Cloudflare token": "success" }),
      });
      expect(nothing.status).toBe(0);
      expect(nothing.output).toBe("automatic=false\n");
      expect(nothing.stdout).toMatch(/^::notice title=Production is not released automatically yet::/);
    });

    it("finds a release however many runs came after it, reading the jobs only of runs long enough to have released", () => {
      // A run that found no token ends in seconds; a release verified, built and uploaded first, so it took minutes.
      // Pushes without the token after a release (the secret removed) would otherwise push it out of the newest 100.
      const hundredQuick = Array.from({ length: 100 }, (_, index) => quick(1000 - index));
      const found = withoutSecret({
        [page(1)]: JSON.stringify({ workflow_runs: hundredQuick }),
        [page(2)]: JSON.stringify({ workflow_runs: [quick(899), run(898)] }),
        "api repos/example/app/actions/runs/898/jobs": jobs({ Release: "success", Released: "success" }),
      });
      expect(found.status).toBe(0);
      expect(found.output).toBe("automatic=true\n");
      expect(found.stdout).toContain("Deploy run 898 released");
    });

    it("fails, rather than pass for nothing, when the Deploy runs cannot be read", () => {
      expect(withoutSecret({ [page(1)]: null }).status).not.toBe(0);
      expect(
        withoutSecret({ [page(1)]: JSON.stringify({ workflow_runs: [run(101)] }), "api repos/example/app/actions/runs/101/jobs": null })
          .status,
      ).not.toBe(0);
      expect(withoutSecret({ [page(1)]: JSON.stringify({ workflow_runs: [quick(101)] }), [page(2)]: null }).status).not.toBe(0);
    });

    it("reads the Deploy runs with the job's own token, which may read Actions and nothing more", () => {
      expect(stepValue(check(), "env")).toContain("GH_TOKEN: ${{ github.token }}");
      expect(jobValue(job(), "permissions").split("\n").map((line) => line.trim())).toEqual(["contents: read", "actions: read"]);
    });
  });

  it("never name the Cloudflare token, or any secret, in the daily workflow", () => {
    // Whether releases are automatic it reads from the Deploy runs: naming the secret, even in a test of whether it is
    // set, would put the token in the daily run's runner, outside the production environment.
    expect(workflow("audit.yml")).not.toMatch(/secrets/i);
  });

  it("let only the token gate and the release see a secret, however a workflow names one", () => {
    // A runner holds every secret its job names, even one named only in an expression, for every step of the job. The
    // review of a private app's #7 and Tide & Tumble #21 got a secret into the build job past a search for
    // `secrets.CLOUDFLARE`: toJSON(secrets) in a build step, and the token in the workflow's own env; the review of the
    // next round, past a reader of text, with an escape YAML decodes and an alias GitHub expands.
    const names = (list: ReturnType<typeof readWorkflows>) => tokenJobs(list).map(({ workflow: w, job: j }) => `${w.name} ${j.name}`).sort();
    const all = readWorkflows(ROOT);
    expect(names(all)).toEqual(["deploy.yml gate", "deploy.yml release"]);

    const withDeploy = (text: string) => names([...all.filter((w) => w.name !== "deploy.yml"), readWorkflow("deploy.yml", text)]);
    const deploy = workflow("deploy.yml");
    const verify = "      - name: Audit\n        run: npm run audit\n";
    expect(deploy).toContain(verify);
    for (const named of ["${{ toJSON(secrets) }}", "${{ secrets['CLOUDFLARE_API_TOKEN'] }}", "${{ SECRETS.CLOUDFLARE_API_TOKEN }}", '"${{ \\x73ecrets.cloudflare_api_token }}"']) {
      expect(withDeploy(deploy.replace(verify, `${verify}        env:\n          ALL: ${named}\n`)), named).toContain("deploy.yml build");
    }
    // A variable named for a token, whatever its value comes from.
    expect(withDeploy(deploy.replace(verify, `${verify}        env:\n          CLOUDFLARE_API_TOKEN: \${{ needs.token.outputs.present }}\n`))).toContain(
      "deploy.yml build",
    );
    // The workflow's own env reaches every job.
    const top = "\npermissions:\n  contents: read\n";
    expect(deploy).toContain(top);
    expect(withDeploy(deploy.replace(top, `\nenv:\n  CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}\n${top}`))).toEqual([
      "deploy.yml build",
      "deploy.yml gate",
      "deploy.yml release",
    ]);
    // An anchored secret and its alias in the build job: refused outright, as is every anchor in a workflow.
    const outputs = "      release: ${{ steps.token.outputs.present == 'true' && steps.head.outputs.current == 'true' }}\n";
    expect(deploy).toContain(outputs);
    const aliased = deploy.replace(outputs, `${outputs}      cf:\n        &cf "\${{ secrets.cloudflare_api_token }}"\n`).replace(verify, `${verify}        env:\n          CF:\n            *cf\n`);
    expect(readWorkflow("deploy.yml", aliased).problems).not.toEqual([]);
  });

  it("run only npm ci --ignore-scripts, repository scripts with node, the listed actions and reviewed scripts in a job that can see a secret", () => {
    // npm and npx put node_modules/.bin ahead of the runner's own programs, and npm ci --ignore-scripts still links every
    // installed package's programs there: a package with a node, git or gh program would run in their place, with the
    // token in the runner (the app template's ADR-007 and ADR-012). Every line such a job runs is npm ci --ignore-scripts or
    // node scripts/<path>.mjs with literal arguments, or its whole script is one reviewed here, by its digest.
    expect(workflowProblems(readWorkflows(ROOT), PINS)).toEqual([]);

    const deploy = workflow("deploy.yml");
    // Judged as if pinned again: each case is refused by a rule, never only by its changed pin.
    const judged = (text: string) => {
      const list = [...readWorkflows(ROOT).filter((w) => w.name !== "deploy.yml"), readWorkflow("deploy.yml", text)];
      return workflowProblems(list, repinned(list));
    };
    const release = "        run: node scripts/promote.mjs\n";
    expect(deploy).toContain(release);
    const releaseStep = readWorkflow("deploy.yml", deploy).jobs.find((j) => j.name === "release")?.steps.find((s) => s.where.endsWith("(Release)"))?.where;
    expect(releaseStep).toBe("deploy.yml release, step 7 (Release)");
    for (const script of [
      "npm -s run promote",
      "node --run promote",
      "npm run promote",
      "npm exec wrangler deploy",
      "npx -y wrangler deploy",
      "./node_modules/.bin/wrangler deploy",
      "node node_modules/.bin/wrangler deploy",
      "pnpm wrangler deploy",
      "yarn wrangler deploy",
      "bunx wrangler deploy",
      "corepack pnpm install",
      "npm ci --ignore-scripts && npm test",
      // The review of the next round.
      '"\\x6epm run build"',
      "n''pm run build",
      "${{ 'n' }}pm run build",
      "cd node_modules/wrangler && node bin/wrangler.js deploy",
      "node_modules/typescript/bin/tsc",
      "bash scripts/deploy",
      'bash "$GITHUB_WORKSPACE/scripts/deploy.sh"',
      'bash "$RUNNER_TEMP/release/finish.sh"',
      '/usr/local/bin/node -e "import(\'wrangler\')"',
    ]) {
      const problems = judged(deploy.replace(release, `        run: ${script}\n`));
      expect(problems.length, script).toBeGreaterThan(0);
      expect(problems.every((problem) => problem.startsWith(`${releaseStep}: `)), script).toBe(true);
    }
    // And what the review of the next round got past a reader of text, in this repository's release job.
    const releaseName = "      - name: Release\n";
    const env = "          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}\n";
    const setup = "          node-version-file: .node-version\n          package-manager-cache: false\n";
    const releaseJob = "  release:\n    needs: build\n";
    for (const text of [deploy, releaseName, env, setup, releaseJob]) {
      expect(deploy).toContain(text);
    }
    for (const [name, text] of [
      ["a quoted run key", deploy.replace(releaseName, `      - name: Build\n        "run": npm run build\n${releaseName}`)],
      ["a step as a flow mapping", deploy.replace(releaseName, `      - {name: Build, run: npm run promote}\n${releaseName}`)],
      ["NODE_OPTIONS", deploy.replace(env, `${env}          NODE_OPTIONS: --import dep\n`)],
      ["a build output pasted into a script", deploy.replace(releaseName, `      - name: Finish\n        run: echo "\${{ needs.build.outputs.current }}"\n${releaseName}`)],
      ["a container", deploy.replace(releaseJob, `${releaseJob}    container: node:24\n`)],
      ["an npm cache", deploy.replace(setup, `${setup}          cache: npm\n`)],
      ["setup-node's own npm cache", deploy.replace(setup, "          node-version-file: .node-version\n")],
      ["a pinned actions/cache", deploy.replace(releaseName, `      - name: Cache\n        uses: actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830 # v4.3.0\n        with:\n          path: node_modules\n          key: deps\n${releaseName}`)],
    ] as [string, string][]) {
      expect(judged(text), name).not.toEqual([]);
    }
    // The daily check names no secret: it reads whether releases are automatic from the Deploy runs, with its own
    // read-only token, so its runner holds no credential. Its health check runs with node all the same.
    const audit = workflow("audit.yml");
    const health = stepWith(jobSection(audit, "production"), "health.mjs");
    expect(stepValue(health, "run")).toBe("node scripts/health.mjs https://tideandtumble.app --expect-head --built-within-days 2");
    expect(jobSection(audit, "production")).not.toMatch(/secrets/i);
  });

  it("run nothing through npm or npx in a job that can see the Cloudflare token: both put node_modules/.bin first", () => {
    // npm run, npm exec and npx put node_modules/.bin ahead of the runner's own programs, and `npm ci
    // --ignore-scripts` still links every installed package's bins there, a nested dependency's included. A bin
    // named node, git or gh would then run in place of the real one beside CLOUDFLARE_API_TOKEN, in every release,
    // merged by the bot or not, and the merge job's lockfile check does not look at bins. A runner holds every
    // secret its job names, even one named only in an expression, for every step, so every step of such a job runs
    // node itself, or the runner's own programs.
    const npmOrNpx = /\bnpx\b|\bnpm\s+(?:run|run-script|rum|urn|exec|x|test|tst|t|start|restart|stop)\b|\b(?:pnpm|yarn|bunx?)\b/;
    for (const line of ["npm run promote", "npm run-script promote", "npm exec wrangler", "npx wrangler deploy", "npm test", "npm start"]) {
      expect(line).toMatch(npmOrNpx);
    }
    for (const line of ["node scripts/promote.mjs", "npm ci --ignore-scripts"]) {
      expect(line).not.toMatch(npmOrNpx);
    }
    const holding = workflows.flatMap(({ name, text }) =>
      [...text.slice(text.indexOf("\njobs:\n")).matchAll(/^ {2}([\w-]+):$/gm)]
        .map((match) => ({ where: `${name} ${match[1]!}`, job: jobSection(text, match[1]!) }))
        .filter(({ job }) => job.includes("secrets.CLOUDFLARE")),
    );
    expect(holding.map(({ where }) => where).sort()).toEqual(["deploy.yml gate", "deploy.yml release"]);
    for (const { where, job } of holding) {
      for (const step of stepsOf(job)) {
        expect(stepValue(step, "run"), `${where}: ${stepValue(step, "name")}`).not.toMatch(npmOrNpx);
      }
    }
  });

  it("print and document every command that holds a Cloudflare credential as node runs it, never through npm or npx", () => {
    // promote and rollback get the token, and Wrangler holds it. The release scripts print these commands when
    // something fails, and the docs give them: node scripts/promote.mjs, node scripts/rollback.mjs and
    // node node_modules/wrangler/bin/wrangler.js, as the app template prints them.
    const listed = (dir: string, ending: string) =>
      readdirSync(new URL(`../../${dir}/`, import.meta.url))
        .filter((name) => name.endsWith(ending))
        .map((name) => `${dir}/${name}`);
    const files = [
      ...listed("scripts", ".mjs"),
      ...listed("scripts/lib", ".mjs"),
      ...listed("docs", ".md"),
      ...listed("docs/specs", ".md"),
      ...listed("docs/maintenance", ".md"),
      "AGENTS.md",
      "CLAUDE.md",
      "README.md",
      ...workflows.map(({ name }) => `.github/workflows/${name}`),
    ];
    expect(files).toContain("scripts/lib/release.mjs");
    expect(files).toContain("docs/DELIVERY.md");
    for (const file of files) {
      // A line break inside a command is read as a space.
      const text = readFileSync(new URL(`../../${file}`, import.meta.url), "utf8").replace(/\s*\n\s*(?:\*\s+|\/\/\s+)?/g, " ");
      expect(text, file).not.toMatch(/\bnpm run (?:promote|rollback)\b|\bnpx wrangler\b/);
    }
    // The review of a private app's #7 and #21: Wrangler through npx -y or npm exec, and promote through node --run, passed
    // the line above, and the printed node_modules/.bin path is any package's to take (one whose folder sorts first
    // took the link). The app template's reader (scripts/lib/workflows.mjs) refuses every launcher, with any flags,
    // and any .bin path, here and in public/.assetsignore's and wrangler.jsonc's comments.
    // The next review: a line continued with `\`, node_modules/.bin put on PATH, `npm --prefix . run`, a bare
    // `wrangler deploy`, quoted targets, `npm exec -c`, `$(npm root)/.bin/` and `node_modules/./.bin/`; and the check
    // read only some files. It reads everything git tracks but tests now (instructionFiles: all of docs/, the source,
    // the scripts, the workflows and the configuration).
    const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);
    const all = instructionFiles(tracked);
    // Dated records (the 2026-11-27 spec: YYYY-MM-DD-*) are history, kept as written, and not read.
    const dated = (file: string) => /(?:^|\/)\d{4}-\d{2}-\d{2}-[^/]*$/.test(file);
    for (const file of [...files.filter((file) => !dated(file)), "public/.assetsignore", "wrangler.jsonc", ".claude/context/progress.md"]) {
      expect(all, file).toContain(file);
    }
    expect(all.filter(dated)).toEqual([]);
    expect(all.flatMap((file) => hintProblems(readFileSync(new URL(`../../${file}`, import.meta.url), "utf8"), file))).toEqual([]);
    const delivery = readFileSync(new URL("../../docs/DELIVERY.md", import.meta.url), "utf8");
    for (const hint of [
      "npx -y wrangler deploy",
      "npm exec wrangler deploy",
      "node --run promote",
      "./node_modules/.bin/wrangler versions list",
      "npx \\\n  wrangler deploy",
      "PATH=node_modules/.bin:$PATH wrangler deploy",
      "npm --prefix . run promote",
      "wrangler deploy --config wrangler.jsonc",
      'npx "wrangler" deploy',
      "npm exec -c 'wrangler deploy'",
      "$(npm root)/.bin/wrangler deploy",
      "node_modules/./.bin/wrangler deploy",
    ]) {
      expect(hintProblems(`${delivery}\nRun \`${hint}\` by hand.\n`, "docs/DELIVERY.md"), hint).not.toEqual([]);
    }
  });
});

describe("Dependabot", () => {
  const config = readFileSync(new URL("dependabot.yml", GITHUB), "utf8");

  it("holds a package only with the date and the reason written above it", () => {
    const lines = config.split("\n");
    const holds = lines.flatMap((line, index) => (/^\s*- dependency-name:/.test(line) ? [index] : []));
    expect(holds.length).toBe(4);
    for (const index of holds) {
      // The comment block directly above the entry starts with the date it was decided.
      let start = index - 1;
      while (start > 0 && lines[start - 1]!.trim().startsWith("#")) start -= 1;
      expect(lines[start]).toMatch(/^\s*# \d{4}-\d{2}-\d{2}: \S/);
    }
    expect(config).toMatch(/dependency-name: "typescript"\n\s*versions: \["7\.x"\]/);
    expect(config).toMatch(/dependency-name: "typescript"\n\s*versions: \[">=6\.1\.0"\]/);
    expect(config).toMatch(/dependency-name: "eslint"\n\s*versions: \[">=10\.0\.0"\]/);
  });

  it("holds TypeScript 7 back, estate-wide, until the toolchain supports it (2026-11-29)", () => {
    // Every Northglass site carries the hold. This repository's own hold from 6.1 covers 7 today, but goes when
    // typescript-eslint supports 6.1; the estate's stays until the toolchain supports 7.
    expect(config).toContain(
      "      # 2026-11-29: estate-wide TypeScript 7 hold; remove when the toolchain supports it.\n" +
        '      - dependency-name: "typescript"\n' +
        '        versions: ["7.x"]\n',
    );
  });

  it("updates npm and Actions daily, grouped, after a three-day wait", () => {
    // Version updates come grouped and daily, with a three-day cooldown for non-security updates. Security updates, a
    // repository setting, have no cooldown.
    for (const ecosystem of ["npm", "github-actions"]) {
      const section = config.split("- package-ecosystem:").find((part) => part.trimStart().startsWith(`"${ecosystem}"`));

      expect(section).toContain('interval: "daily"');
      expect(section).not.toContain('interval: "weekly"');
      expect(section).toContain("default-days: 3");
    }
  });

  it("has no group that holds another's updates back: npm's majors have none and are not proposed", () => {
    // While a group's pull request is open, Dependabot counts every package its patterns match as handled, whatever the
    // size of the update, and proposes none of them in another group. A group for majors waits for a person, and it
    // stopped every other new update (read in Dependabot's own logs, December 23, 2026; the app template's rule since).
    const npm = config.split("- package-ecosystem:").find((part) => part.trimStart().startsWith('"npm"')) ?? "";
    const actions = config.split("- package-ecosystem:").find((part) => part.trimStart().startsWith('"github-actions"')) ?? "";
    const sizes = [...npm.matchAll(/^ {6}([\w-]+):\n {8}patterns: (\[[^\]]*\])\n {8}update-types: (\[[^\]]*\])$/gm)];
    expect(sizes.map((match) => match[1])).toEqual(["cloudflare", "below-one", "minor-and-patch"]);
    for (const match of sizes) expect(match[3], match[1]).toBe('["minor", "patch"]');
    // Security updates are not affected: Dependabot applies ignored update types to version updates only.
    expect(npm).toMatch(/ {6}- dependency-name: "\*"\n {8}update-types: \["version-update:semver-major"\]\n/);
    expect(actions).toMatch(/\n {4}groups:\n {6}actions:\n {8}patterns: \["\*"\]\n$/);
  });

  it("gives packages below 1.0 a group of their own, as the merge job leaves their minor updates for review", () => {
    const { packages } = JSON.parse(readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8")) as {
      packages: Record<string, { version: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }>;
    };
    const names = Object.keys({ ...packages[""]!.dependencies, ...packages[""]!.devDependencies });
    expect(names.filter((name) => packages[`node_modules/${name}`]!.version.startsWith("0."))).toEqual(["@neaps/tide-predictor"]);
    expect(config).toContain('      below-one:\n        patterns: ["@neaps/*"]\n');
  });

  it("groups the build and deploy toolchain first, as the app template does, which the merge job leaves to the daily run", () => {
    // Dependabot puts a dependency in the first group it matches, so the toolchain's group comes before the rest.
    const npm = config.split("- package-ecosystem:").find((part) => part.trimStart().startsWith('"npm"')) ?? "";
    expect(npm).toMatch(
      /\n {4}groups:\n {6}cloudflare:\n {8}patterns: \["wrangler", "@cloudflare\/\*", "esbuild", "workerd", "miniflare"\]\n {8}update-types: \["minor", "patch"\]\n {6}below-one:\n/,
    );
  });
});

/** Where this branch left origin/main, outside CI; null when there is no origin/main to read. */
function localBase(): string | null {
  const found = spawnSync("git", ["merge-base", "HEAD", "origin/main"], { cwd: ROOT, encoding: "utf8" });
  return found.status === 0 ? found.stdout.trim() : null;
}
