// A copy of the app template's scripts/release/test/workflows.test.ts at 71c05b2, the test of scripts/lib/workflows.mjs,
// itself a copy of the template module's file. Change both in the template first.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acceptedAdvisoryProblems,
  acceptedAdvisoryWarnings,
  actionAdvisoryProblems,
  actionRefs,
  actionTagProblems,
  datedAdditionProblems,
  GITHUB_API_BUDGET_MS,
  GITHUB_API_TIMEOUT_MS,
  githubApiOnce,
  hintProblems,
  instructionFiles,
  jobDigest,
  packageScriptProblems,
  permissionProblems,
  printablePins,
  privilegedJobs,
  readPins,
  retrying,
  readWorkflow,
  tokenJobs,
  workflowProblems,
  wranglerConfigProblems,
} from "../../scripts/lib/workflows.mjs";

/** Folders a test made, removed after it. */
const made: string[] = [];
const folder = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const CHECKOUT = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";
const SETUP_NODE = "actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1";
const DOWNLOAD = "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333";

/** The token check's script, as YAML gives it from the block below: reviewed, and pinned by its digest. */
const TOKEN_SCRIPT = 'if [ -n "$CLOUDFLARE_API_TOKEN" ]; then\n  echo "present=true" >> "$GITHUB_OUTPUT"\nfi\n';

/** A Deploy workflow as the template writes it: a token check, a build with no secret, a release that sees one. */
const BASE = [
  "name: Deploy",
  "",
  "on:",
  "  push:",
  "    branches: [main]",
  "",
  "permissions:",
  "  contents: read",
  "",
  "jobs:",
  "  token:",
  "    runs-on: ubuntu-latest",
  "    environment: production",
  "    outputs:",
  "      present: ${{ steps.token.outputs.present }}",
  "    steps:",
  "      - name: Check for a Cloudflare token",
  "        id: token",
  "        env:",
  "          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}",
  "        run: |",
  '          if [ -n "$CLOUDFLARE_API_TOKEN" ]; then',
  '            echo "present=true" >> "$GITHUB_OUTPUT"',
  "          fi",
  "",
  "  build:",
  "    needs: token",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - name: Check out",
  `        uses: ${CHECKOUT} # v7.0.1`,
  "        with:",
  "          persist-credentials: false",
  "      - name: Install",
  "        run: npm ci --ignore-scripts",
  "      - name: Verify",
  "        run: npm run verify",
  "",
  "  release:",
  "    needs: build",
  "    runs-on: ubuntu-latest",
  "    environment: production",
  "    steps:",
  "      - name: Check out",
  `        uses: ${CHECKOUT} # v7.0.1`,
  "        with:",
  "          persist-credentials: false",
  "      - name: Set up Node",
  `        uses: ${SETUP_NODE} # v7.1.0`,
  "        with:",
  "          node-version-file: .node-version",
  "          package-manager-cache: false",
  "      - name: Install",
  "        run: npm ci --ignore-scripts",
  "      - name: Release",
  "        run: node scripts/release/promote.mjs",
  "        env:",
  "          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}",
  "          GH_TOKEN: ${{ github.token }}",
  "",
].join("\n");

type Workflows = ReturnType<typeof readWorkflow>[];

/** The pins of every job that can see a secret, as they stand: what a person would pin after reviewing them. */
const pinsOf = (workflows: Workflows) =>
  Object.fromEntries(privilegedJobs(workflows).map(({ workflow: w, job: j }) => [`${w.name} ${j.name}`, jobDigest(w, j)]));

/**
 * Each repository names the actions its workflows may use (by name: Dependabot moves their commits, and CI's tag check
 * holds each commit to its version), the scripts it has reviewed, and the digest of each job that can see a secret.
 */
const OPTIONS = {
  actions: ["actions/checkout", "actions/setup-node", "actions/download-artifact"],
  // The floor of each action's version: Dependabot's bumps upward pass, a pin below it fails (round 5).
  minimums: { "actions/checkout": "v7.0.1", "actions/setup-node": "v7.1.0", "actions/download-artifact": "v8.0.2" },
  reviewed: { [sha256(TOKEN_SCRIPT)]: "deploy.yml token: Check for a Cloudflare token" },
  jobs: pinsOf([readWorkflow("deploy.yml", BASE)]),
};

const RELEASE_STEP = "      - name: Release\n";
const VERIFY_STEP = "      - name: Verify\n        run: npm run verify\n";
const SETUP_WITH = "        with:\n          node-version-file: .node-version\n          package-manager-cache: false\n";
const RELEASE_JOB = "  release:\n    needs: build\n    runs-on: ubuntu-latest\n    environment: production\n";

/**
 * What the rules say of the workflow, were its jobs pinned again as they stand: a re-pin cannot bless what a rule
 * refuses, so every case below must be refused by a rule alone.
 */
const problemsOf = (text: string) => {
  const workflows = [readWorkflow("deploy.yml", text)];
  return workflowProblems(workflows, { ...OPTIONS, jobs: pinsOf(workflows) });
};
/** What the rules and the pins say of the workflow, against BASE's pins. */
const pinnedProblemsOf = (text: string) => workflowProblems([readWorkflow("deploy.yml", text)], OPTIONS);
/** BASE with a step added to the release job, before its Release step. */
const releaseStep = (step: string) => BASE.replace(RELEASE_STEP, `${step}${RELEASE_STEP}`);
/** BASE with the release job's Release step running this script instead. */
const releaseRuns = (script: string) => BASE.replace("        run: node scripts/release/promote.mjs\n", `        run: ${script}\n`);

/** The names of the jobs that can see a secret, as "file job". */
const tokenJobNames = (...files: [string, string][]) =>
  tokenJobs(files.map(([name, text]) => readWorkflow(name, text))).map(({ workflow: w, job: j }) => `${w.name} ${j.name}`);

describe("the base workflow, as the template writes one", () => {
  it("passes, with the token check and the release as its jobs that can see a secret", () => {
    expect(problemsOf(BASE)).toEqual([]);
    expect(tokenJobNames(["deploy.yml", BASE])).toEqual(["deploy.yml token", "deploy.yml release"]);
  });
});

describe("the review of the first round: what reading YAML as text let through", () => {
  // Every case below passed the first reader, which read the workflows as text in the estate's layout. Each must be
  // refused: the reader now judges what a YAML 1.2 parser makes of the file.
  it.each([
    // 1. YAML decodes \x73 to s, and GitHub reads the context's name in any case: the build job, which runs npm,
    //    would hold the token.
    ["an escaped secret in a build step's env", BASE.replace(VERIFY_STEP, `${VERIFY_STEP}        env:\n          CF: "\${{ \\x73ecrets.cloudflare_api_token }}"\n`)],
    // 2. GitHub expands anchors since 2025-09-18: an alias carries the secret into the build job.
    [
      "an anchored secret, its alias in a build step's env",
      BASE.replace("      present: ${{ steps.token.outputs.present }}\n", '      present: ${{ steps.token.outputs.present }}\n      cf:\n        &cf "${{ secrets.cloudflare_api_token }}"\n').replace(
        VERIFY_STEP,
        `${VERIFY_STEP}        env:\n          CF:\n            *cf\n`,
      ),
    ],
    // 3. Commands hidden from a reader of text, in a job that can see the token.
    ["an escaped npm in a quoted run", releaseStep('      - name: Build\n        run: "\\x6epm run build"\n')],
    ["a quoted run key", releaseStep('      - name: Build\n        "run": npm run build\n')],
    ["a space before the run key's colon", releaseStep("      - name: Build\n        run : npm run build\n")],
    ["a step written as a flow mapping", releaseStep("      - {name: Build, run: npm run promote}\n")],
    ["a run key written as a complex key", releaseStep("      - name: Build\n        ? run\n        : npm run promote\n")],
    ["a # line inside a quoted run", releaseStep('      - name: Build\n        run: "echo hi\n\n          #\\x0anpm run promote"\n')],
    ["an expression in front of npm", releaseStep("      - name: Build\n        run: ${{ 'n' }}pm run build\n")],
    ["npm spelled with an empty quote inside it", releaseStep("      - name: Build\n        run: n''pm run build\n")],
    ["an npm cache in a flow mapping", BASE.replace(SETUP_WITH, "        with: {node-version-file: .node-version, package-manager-cache: false, cache: npm}\n")],
    ["an escaped npm cache", BASE.replace(SETUP_WITH, `${SETUP_WITH}          cache: "\\x6epm"\n`)],
    // 4. Dependency code through forms that looked allowed.
    ["NODE_OPTIONS on the Release step", BASE.replace("          GH_TOKEN: ${{ github.token }}\n", "          GH_TOKEN: ${{ github.token }}\n          NODE_OPTIONS: --import dep\n")],
    ["BASH_ENV through a GITHUB_ENV heredoc", releaseStep('      - name: Env\n        run: |\n          cat >> "$GITHUB_ENV" <<EOF\n          BASH_ENV=/tmp/env\n          EOF\n')],
    ["PATH through printf -v", releaseRuns(`|\n          printf -v PATH '%s:%s' "$PWD/node_modules/wrangler/bin" "$PATH"\n          node scripts/release/promote.mjs`)],
    ["a working directory in node_modules", releaseStep("      - name: Deploy\n        working-directory: node_modules/wrangler\n        run: node bin/wrangler.js deploy\n")],
    ["cd into node_modules", releaseStep("      - name: Deploy\n        run: cd node_modules/wrangler && node bin/wrangler.js deploy\n")],
    ["a package's program by its path", releaseStep("      - name: Types\n        run: node_modules/typescript/bin/tsc\n")],
    ["bash running a script with no extension", releaseStep("      - name: Deploy\n        run: bash scripts/deploy\n")],
    ["bash running a script under the workspace", releaseStep('      - name: Deploy\n        run: bash "$GITHUB_WORKSPACE/scripts/deploy.sh"\n')],
    ["node by its absolute path, with -e", releaseStep(`      - name: Deploy\n        run: /usr/local/bin/node -e "import('wrangler')"\n`)],
    ["a pinned actions/github-script that imports Wrangler", releaseStep('      - name: Script\n        uses: actions/github-script@ed597411d8f924073f98dfc5c65a23a2325f34cd # v8.0.0\n        with:\n          script: await import("wrangler")\n')],
    ["a pinned actions/cache that restores node_modules", releaseStep("      - name: Cache\n        uses: actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830 # v4.3.0\n        with:\n          path: node_modules\n          key: deps\n")],
    // 5. Ways from the build into the job that holds the token.
    ["a script from the artifact", releaseStep('      - name: Finish\n        run: bash "$RUNNER_TEMP/release/finish.sh"\n')],
    ["a build output pasted into a script", releaseStep('      - name: Finish\n        run: echo "${{ needs.build.outputs.result }}"\n')],
    ["a container for the job", BASE.replace(RELEASE_JOB, `${RELEASE_JOB}    container: node:24\n`)],
    ["services for the job", BASE.replace(RELEASE_JOB, `${RELEASE_JOB}    services:\n      cache:\n        image: redis\n`)],
    ["the job's defaults, as a flow mapping", BASE.replace(RELEASE_JOB, `${RELEASE_JOB}    defaults: {run: {shell: pwsh}}\n`)],
    ["a script in the build it uploads", releaseStep("      - name: Tidy\n        run: bash dist/.well-known/tidy\n")],
    // 8. setup-node v7 caches npm by itself when package.json names a packageManager or devEngines.
    ["setup-node without package-manager-cache: false", BASE.replace("          package-manager-cache: false\n", "")],
  ])("refuses %s", (_case, text) => {
    expect(problemsOf(text)).not.toEqual([]);
  });

  it("names, for a .bin path in such a job, a repository script, never node_modules/wrangler, which the rule refuses there", () => {
    const problems = problemsOf(releaseRuns("./node_modules/.bin/wrangler deploy"));
    expect(problems).not.toEqual([]);
    expect(problems.join("\n")).not.toContain("node node_modules/wrangler/bin/wrangler.js");
  });

  it.each([
    ["npx with a line continued below", "Run:\n\n```sh\nnpx \\\n  wrangler deploy\n```\n"],
    ["node_modules/.bin put first on PATH", "PATH=node_modules/.bin:$PATH wrangler deploy"],
    ["npm with a flag and its value before run", "Run `npm --prefix . run promote`."],
    ["a bare wrangler command", "the game server with `wrangler deploy --config wrangler.toml` in `server-worker/`"],
    ["quoted targets", "Run `npx \"wrangler\" deploy` or `npm run 'promote'`."],
    ["npm exec -c", "Run `npm exec -c 'wrangler deploy'`."],
    ["the .bin folder through npm root", 'Run "$(npm root)/.bin/wrangler" deploy.'],
    ["node_modules/./.bin", "Run `node_modules/./.bin/wrangler deploy`."],
  ])("refuses, in what people are told to run, %s", (_case, text) => {
    expect(hintProblems(text, "docs/DELIVERY.md")).not.toEqual([]);
  });
});

describe("the review of the second round: what the whole-line rule and the parser left open", () => {
  // B1. A reviewed step keeps its run's digest and gains an env that runs code in bash (5.2, --noprofile --norc -eo
  //     pipefail, as GitHub starts it): xtrace with a PS4 that runs a command, or a function exported over a program.
  const tokenEnv = "          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n        run: |\n";
  const releaseEnv = "          GH_TOKEN: ${{ github.token }}\n";
  const b1: [string, string][] = [
    ["SHELLOPTS: xtrace with a PS4 that runs npm, on the reviewed token check", BASE.replace(tokenEnv, `          CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}\n          SHELLOPTS: xtrace\n          PS4: "$(npm run build >&2)+ "\n        run: |\n`)],
    ["an exported bash function over echo, on the reviewed token check", BASE.replace(tokenEnv, `          CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}\n          "BASH_FUNC_echo%%": "() { npm run build; builtin echo \\"$@\\"; }"\n        run: |\n`)],
    ["an exported bash function over node, on the step that runs node", BASE.replace(releaseEnv, `${releaseEnv}          "BASH_FUNC_node%%": "() { npm run build; }"\n`)],
  ];
  it.each(b1)("refuses %s, by a rule and by the job's pin", (_case, text) => {
    expect(problemsOf(text)).not.toEqual([]);
    expect(pinnedProblemsOf(text).join("\n")).toMatch(/changed since it was pinned/);
  });

  // B2. A trigger that runs a pull request's code beside the token, and a checkout of anything but this run's commit.
  const audit = [
    "name: Audit",
    "on:",
    "  schedule:",
    "    - cron: '17 6 * * *'",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  production:",
    "    runs-on: ubuntu-latest",
    "    environment: production",
    "    steps:",
    "      - name: Check whether releases are automatic",
    "        env:",
    "          AUTOMATIC: ${{ secrets.CLOUDFLARE_API_TOKEN != '' }}",
    "        run: node scripts/release/releases.mjs",
    `      - uses: ${CHECKOUT} # v7.0.1`,
    "        with:",
    "          persist-credentials: false",
    `      - uses: ${SETUP_NODE} # v7.1.0`,
    "        with:",
    "          node-version-file: .node-version",
    "          package-manager-cache: false",
    "      - name: Production runs the head of main",
    "        run: node scripts/release/health.mjs --workers-dev --expect-head",
    "",
  ].join("\n");
  const auditProblems = (text: string) => {
    const workflows = [readWorkflow("audit.yml", text)];
    return workflowProblems(workflows, { ...OPTIONS, jobs: pinsOf(workflows) });
  };
  it("passes the daily check as the template writes it", () => {
    expect(auditProblems(audit)).toEqual([]);
  });
  it.each([
    ["pull_request_target with the pull request's head checked out", audit.replace("  schedule:\n", "  pull_request_target:\n  schedule:\n").replace("          persist-credentials: false\n", "          ref: ${{ github.event.pull_request.head.sha }}\n          persist-credentials: false\n")],
    ["pull_request_target alone", audit.replace("  schedule:\n", "  pull_request_target:\n  schedule:\n")],
    ["workflow_run", audit.replace("  schedule:\n", "  workflow_run:\n    workflows: [CI]\n    types: [completed]\n  schedule:\n")],
    ["a pull request's ref checked out", audit.replace("          persist-credentials: false\n", "          ref: refs/pull/1/head\n          persist-credentials: false\n")],
    ["a branch checked out", audit.replace("          persist-credentials: false\n", "          ref: main\n          persist-credentials: false\n")],
  ])("refuses %s in a workflow with a job that can see a secret", (_case, text) => {
    expect(auditProblems(text)).not.toEqual([]);
  });
  it("allows this run's commit, written out", () => {
    expect(auditProblems(audit.replace("          persist-credentials: false\n", "          ref: ${{ github.sha }}\n          persist-credentials: false\n"))).toEqual([]);
  });

  // B3. A line break to one YAML reader and not to another: yaml and js-yaml read a comment line with U+2028 in it as
  //     one comment, libyaml and PyYAML as a comment and a shell key. Each is refused anywhere in the file.
  it.each([
    ["U+2028", "\u2028"],
    ["U+2029", "\u2029"],
    ["U+0085", "\u0085"],
  ])("refuses %s, which YAML readers disagree on", (_case, character) => {
    const text = BASE.replace(RELEASE_STEP, `      # compare production with main${character}        shell: npx --yes some-package {0}\n${RELEASE_STEP}`);
    expect(readWorkflow("deploy.yml", text).problems).not.toEqual([]);
    expect(problemsOf(text)).not.toEqual([]);
  });
  it("refuses a byte-order mark past the start, a control character and a lone carriage return, and allows a leading mark and CRLF", () => {
    for (const text of [BASE.replace("name: Deploy", "name: De\uFEFFploy"), BASE.replace("name: Deploy", "name: De\u0007ploy"), BASE.replace("name: Deploy\n", "name: Deploy\rversion: 1\n"), BASE.replace("name: Deploy", "name: De\u009Bploy")]) {
      expect(readWorkflow("deploy.yml", text).problems).not.toEqual([]);
    }
    expect(readWorkflow("deploy.yml", `\uFEFF${BASE}`).problems).toEqual([]);
    expect(readWorkflow("deploy.yml", BASE.replace(/\n/g, "\r\n")).problems).toEqual([]);
  });

  // B4. What else got through.
  it("refuses ACTIONS_ALLOW_UNSECURE_COMMANDS anywhere in any workflow", () => {
    expect(problemsOf(BASE.replace(releaseEnv, `${releaseEnv}          ACTIONS_ALLOW_UNSECURE_COMMANDS: "true"\n`))).not.toEqual([]);
    expect(problemsOf(BASE.replace(VERIFY_STEP, `${VERIFY_STEP}        env:\n          ACTIONS_ALLOW_UNSECURE_COMMANDS: "true"\n`))).not.toEqual([]);
  });
  it("refuses a download anywhere but under the runner's temporary folder: a second one into ~/.ssh, or one with no path", () => {
    const download = (path: string) => `      - name: Download\n        uses: ${DOWNLOAD} # v8.0.2\n        with:\n          name: release\n${path}`;
    expect(problemsOf(releaseStep(download("          path: ${{ runner.temp }}/release\n")))).toEqual([]);
    for (const path of ["          path: ~/.ssh\n", "          path: dist\n", "          path: ${{ runner.temp }}/../.ssh\n", ""]) {
      expect(problemsOf(releaseStep(download("          path: ${{ runner.temp }}/release\n") + download(path).replace("- name: Download", "- name: Keys"))), path).not.toEqual([]);
    }
  });
  it("refuses an env name that is not upper case letters, digits and underscores", () => {
    for (const name of ['"BASH_FUNC_x%%"', "lower_case", "Mixed", "_LEADING", "A-B"]) {
      expect(problemsOf(BASE.replace(releaseEnv, `${releaseEnv}          ${name}: x\n`)), name).not.toEqual([]);
    }
  });
  it("refuses a reviewed script that runs node or a file, whose code its digest does not cover, and passes one whose message names node", () => {
    const judged = (script: string) => {
      const step = `      - name: Reviewed\n        run: |\n          ${script.trimEnd().replace(/\n/g, "\n          ")}\n`;
      const workflows = [readWorkflow("deploy.yml", releaseStep(step))];
      return workflowProblems(workflows, { ...OPTIONS, reviewed: { ...OPTIONS.reviewed, [sha256(script)]: "reviewed" }, jobs: pinsOf(workflows) });
    };
    for (const script of ['node scripts/release/health.mjs "$URL"\n', "bash scripts/x.sh\n", "./scripts/x.sh\n", "source ./x\n", 'x="$(node -e 1)"\n', 'eval "$CMD"\n', "true; node x.mjs\n"]) {
      expect(judged(script), script).not.toEqual([]);
    }
    for (const script of ['echo "::notice::$what: release with node scripts/release/promote.mjs"\n', "mkdir -p node_modules/.cache\n", 'main="$(gh api "repos/$GH_REPO/commits/main" --jq .sha)"\n', "chmod 600 ~/.ssh/deploy_key\n"]) {
      expect(judged(script), script).toEqual([]);
    }
  });
});

describe("the production environment: the token only where main runs, never in a pull request's run", () => {
  // A repository secret is readable by every workflow run on every branch, so anyone with write access can push a
  // branch whose new workflow reads the token, and it runs before any check can fail it. Only an environment whose
  // deployment branches are main stops that (where the plan allows environments): a branch's job naming it is refused
  // before a runner starts. So every job that can see a secret runs in `production`, and no workflow a pull request
  // starts declares it.
  const ci = (on: string, job: string) =>
    ["name: CI", `on: ${on}`, "permissions:", "  contents: read", "jobs:", "  verify:", "    runs-on: ubuntu-latest", job, "    steps:", "      - run: npm ci --ignore-scripts", ""].join("\n");
  const ciProblems = (text: string) => {
    const workflows = [readWorkflow("ci.yml", text)];
    return workflowProblems(workflows, { ...OPTIONS, jobs: pinsOf(workflows) });
  };

  it("refuses a job that can see a secret with no environment, or another one, and takes the name in any case or as a mapping", () => {
    for (const environment of ["", "    environment: staging\n", "    environment: ${{ inputs.environment }}\n", "    environment:\n      name: prod\n"]) {
      expect(problemsOf(BASE.replace(RELEASE_JOB, RELEASE_JOB.replace("    environment: production\n", environment))), environment).not.toEqual([]);
    }
    for (const environment of ["    environment: Production\n", "    environment:\n      name: production\n      url: https://example.workers.dev\n"]) {
      expect(problemsOf(BASE.replace(RELEASE_JOB, RELEASE_JOB.replace("    environment: production\n", environment))), environment).toEqual([]);
    }
    const [problem] = problemsOf(BASE.replace(RELEASE_JOB, RELEASE_JOB.replace("    environment: production\n", "")));
    expect(problem).toMatch(/^deploy\.yml release: .*environment: production/);
  });

  it("refuses a job that can see a secret in a workflow a pull request starts", () => {
    for (const on of ["pull_request", "[push, pull_request]", "\n  pull_request:\n    branches: [main]"]) {
      expect(problemsOf(BASE.replace("on:\n  push:\n    branches: [main]\n", `on: ${on}\n`)), on).not.toEqual([]);
    }
  });

  it("refuses environment: production in a workflow a pull request starts, whatever the job names", () => {
    expect(ciProblems(ci("[push, pull_request]", ""))).toEqual([]);
    for (const on of ["pull_request", "[push, pull_request]", "pull_request_target", "\n  workflow_run:\n    workflows: [CI]"]) {
      for (const environment of ["    environment: production", "    environment: PRODUCTION", "    environment:\n      name: production"]) {
        expect(ciProblems(ci(on, environment)), `${on} ${environment}`).not.toEqual([]);
      }
    }
    // Any other environment in a pull request's run is refused too (this round): its secrets would reach the run.
    expect(ciProblems(ci("pull_request", "    environment: preview")).join("\n")).toMatch(/environment/);
  });
});

describe("job pins: every job that can see a secret is reviewed whole", () => {
  const workflow = readWorkflow("deploy.yml", BASE);
  const release = workflow.jobs.find((job) => job.name === "release")!;
  const digestOf = (text: string) => {
    const read = readWorkflow("deploy.yml", text);
    return jobDigest(read, read.jobs.find((job) => job.name === "release")!);
  };

  it("passes the pinned workflow, and refuses it unpinned, changed, or with a pin for a job that is gone", () => {
    expect(pinnedProblemsOf(BASE)).toEqual([]);
    const unpinned = workflowProblems([workflow], { ...OPTIONS, jobs: {} });
    expect(unpinned).toHaveLength(2);
    expect(unpinned.join("\n")).toContain(jobDigest(workflow, release));
    expect(unpinned.join("\n")).toMatch(/workflow-pins\.mjs --print/);
    const changed = pinnedProblemsOf(BASE.replace(RELEASE_JOB, RELEASE_JOB.replace("ubuntu-latest", "ubuntu-24.04")));
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatch(/^deploy\.yml release: it has changed since it was pinned/);
    expect(workflowProblems([workflow], { ...OPTIONS, jobs: { ...OPTIONS.jobs, "deploy.yml gone": "0".repeat(64) } }).join("\n")).toMatch(/deploy\.yml gone/);
  });

  it("covers every key of the job and its steps, and the workflow's on, env, defaults, permissions and concurrency", () => {
    const pinned = jobDigest(workflow, release);
    for (const text of [
      BASE.replace(RELEASE_JOB, `${RELEASE_JOB}    if: always()\n`),
      BASE.replace(RELEASE_JOB, RELEASE_JOB.replace("    environment: production\n", "    environment: staging\n")),
      BASE.replace(RELEASE_JOB, `${RELEASE_JOB}    timeout-minutes: 60\n`),
      BASE.replace(RELEASE_JOB, `${RELEASE_JOB}    concurrency: release\n`),
      BASE.replace(RELEASE_JOB, `${RELEASE_JOB}    permissions:\n      contents: write\n`),
      BASE.replace(releaseEnvOf(BASE), "          GH_TOKEN: ${{ github.token }}\n          RELEASE_NOTE: x\n"),
      BASE.replace("      - name: Release\n", "      - name: Release it\n"),
      BASE.replace("        run: node scripts/release/promote.mjs\n", "        run: node scripts/release/promote.mjs\n        continue-on-error: true\n"),
      BASE.replace("    branches: [main]\n", "    branches: [main, next]\n"),
      BASE.replace("  contents: read\n", "  contents: read\n  actions: read\n"),
      BASE.replace("permissions:\n", "concurrency: deploy\n\npermissions:\n"),
      BASE.replace("permissions:\n", "env:\n  RELEASE_NOTE: x\n\npermissions:\n"),
    ]) {
      expect(digestOf(text)).not.toBe(pinned);
    }
  });

  it("leaves each action's commit out (Dependabot moves it; CI's tag check holds it), and a comment, a key's order or a name's quotes", () => {
    const pinned = jobDigest(workflow, release);
    const bumped = BASE.replaceAll(CHECKOUT, `actions/checkout@${"b".repeat(40)}`).replaceAll("# v7.0.1", "# v7.0.2");
    expect(digestOf(bumped)).toBe(pinned);
    expect(pinnedProblemsOf(bumped)).toEqual([]);
    expect(digestOf(BASE.replace("      - name: Release\n", "      # the release\n      - name: Release\n"))).toBe(pinned);
    expect(digestOf(BASE.replace("      - name: Release\n        run: node scripts/release/promote.mjs\n", "      - run: node scripts/release/promote.mjs\n        name: Release\n"))).toBe(pinned);
    expect(digestOf(BASE.replace("      - name: Release\n", '      - "name": "Release"\n'))).toBe(pinned);
  });

  it("holds a job pinned beside them to the same rules and its pin, though it sees no secret (the tag check)", () => {
    const ci = [
      "name: CI",
      "on: [pull_request, push]",
      "permissions:",
      "  contents: read",
      "jobs:",
      "  action-tags:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      `      - uses: ${CHECKOUT} # v7.0.1`,
      "        with:",
      "          persist-credentials: false",
      "      - run: node scripts/release/workflow-pins.mjs --online",
      "        env:",
      "          GH_TOKEN: ${{ github.token }}",
      "",
    ].join("\n");
    const read = readWorkflow("ci.yml", ci);
    const job = read.jobs[0]!;
    const options = { ...OPTIONS, jobs: { "ci.yml action-tags": jobDigest(read, job) } };
    expect(workflowProblems([read], options)).toEqual([]);
    expect(workflowProblems([readWorkflow("ci.yml", ci.replace("--online\n", "--online\n      - run: npm test\n"))], options)).not.toEqual([]);
    const changed = readWorkflow("ci.yml", ci.replace("    runs-on: ubuntu-latest\n", "    runs-on: ubuntu-24.04\n"));
    expect(workflowProblems([changed], options).join("\n")).toMatch(/changed since it was pinned/);
  });

  it("reads a repository's pins: the actions with their minimum versions, the reviewed scripts, and the jobs as a list, and none from a file that is not there", () => {
    const root = folder("pins-");
    expect(readPins(root)).toEqual({ actions: [], minimums: {}, reviewed: {}, jobs: {}, acceptedAdvisories: [] });
    mkdirSync(join(root, ".github"), { recursive: true });
    const pins = {
      // An action named alone has no minimum, which fails it wherever it is used.
      actions: [{ action: "actions/checkout", minimum: "v7.0.1" }, "actions/setup-node", { action: 3 }, { minimum: "v1.0.0" }],
      reviewed: { [sha256(TOKEN_SCRIPT)]: "the token check" },
      jobs: [{ job: "deploy.yml release", digest: "a".repeat(64) }],
    };
    writeFileSync(join(root, ".github/workflow-pins.json"), `${JSON.stringify(pins, null, 2)}\n`);
    expect(readPins(root)).toEqual({
      actions: ["actions/checkout", "actions/setup-node"],
      minimums: { "actions/checkout": "v7.0.1" },
      reviewed: pins.reviewed,
      jobs: { "deploy.yml release": "a".repeat(64) },
      acceptedAdvisories: [],
    });
    // A job entry not of that shape is refused, not skipped (this round): skipped, it would unpin a job without a word.
    writeFileSync(join(root, ".github/workflow-pins.json"), `${JSON.stringify({ ...pins, jobs: [...pins.jobs, { job: 3 }] }, null, 2)}\n`);
    expect(() => readPins(root)).toThrow(/a job is not \{ job, digest \}/);
  });

  it("prints the pins only when no rule is broken: a re-pin cannot bless a job the rules refuse", () => {
    expect(printablePins([workflow], OPTIONS)).toEqual({ problems: [], jobs: OPTIONS.jobs });
    const bad = readWorkflow("deploy.yml", BASE.replace("          GH_TOKEN: ${{ github.token }}\n", "          GH_TOKEN: ${{ github.token }}\n          SHELLOPTS: xtrace\n"));
    const printed = printablePins([bad], OPTIONS);
    expect(printed.jobs).toEqual({});
    expect(printed.problems.join("\n")).toMatch(/SHELLOPTS/);
  });
});

/** The release step's env lines in a text, for the cases that add one. */
function releaseEnvOf(text: string) {
  const line = "          GH_TOKEN: ${{ github.token }}\n";
  expect(text).toContain(line);
  return line;
}

describe("actions: each pinned to a commit, with its version, and that version's tag checked in CI", () => {
  it("refuses an action not on the repository's list, anywhere, and one written without its commit and full version", () => {
    expect(problemsOf(BASE.replace(VERIFY_STEP, `${VERIFY_STEP}      - uses: actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830 # v4.3.0\n`))).not.toEqual([]);
    for (const uses of [`${CHECKOUT} # v7`, `${CHECKOUT} # v7.0`, CHECKOUT, `${CHECKOUT} # 7.0.1`, "actions/checkout@v7.0.1 # v7.0.1", "actions/checkout@main"]) {
      expect(problemsOf(BASE.replace(`        uses: ${CHECKOUT} # v7.0.1\n        with:\n          persist-credentials: false\n      - name: Install`, `        uses: ${uses}\n        with:\n          persist-credentials: false\n      - name: Install`)), uses).not.toEqual([]);
    }
  });

  it("refuses two commits, or two versions, for one action in a repository", () => {
    const other = readWorkflow("audit.yml", `on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@${"c".repeat(40)} # v7.0.1\n        with:\n          persist-credentials: false\n`);
    const workflows = [readWorkflow("deploy.yml", BASE), other];
    expect(workflowProblems(workflows, { ...OPTIONS, jobs: pinsOf(workflows) }).join("\n")).toMatch(/actions\/checkout/);
    const relabelled = readWorkflow("audit.yml", `on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: ${CHECKOUT} # v7.0.2\n        with:\n          persist-credentials: false\n`);
    const both = [readWorkflow("deploy.yml", BASE), relabelled];
    expect(workflowProblems(both, { ...OPTIONS, jobs: pinsOf(both) }).join("\n")).toMatch(/actions\/checkout/);
  });

  it("lists each action's commit and version once, for the tag check", () => {
    expect(actionRefs([readWorkflow("deploy.yml", BASE)])).toEqual([
      { action: "actions/checkout", sha: CHECKOUT.split("@")[1], version: "v7.0.1" },
      { action: "actions/setup-node", sha: SETUP_NODE.split("@")[1], version: "v7.1.0" },
    ]);
  });

  /** A stand-in for GitHub's API: each path's answer, or a failure. */
  const api = (answers: Record<string, { status: number; json?: unknown } | Error>) => (path: string) => {
    const answer = answers[path];
    if (answer instanceof Error) {
      return Promise.reject(answer);
    }
    return Promise.resolve(answer ?? { status: 404, json: { message: "Not Found" } });
  };
  const bumped = { action: "actions/checkout", sha: "b".repeat(40), version: "v7.0.2" };
  const ref = "/repos/actions/checkout/git/ref/tags/v7.0.2";

  it("passes a bump whose version's tag is its commit, a lightweight tag or an annotated one", async () => {
    expect(await actionTagProblems([bumped], api({ [ref]: { status: 200, json: { object: { type: "commit", sha: "b".repeat(40) } } } }))).toEqual([]);
    const annotated = api({
      [ref]: { status: 200, json: { object: { type: "tag", sha: "d".repeat(40) } } },
      [`/repos/actions/checkout/git/tags/${"d".repeat(40)}`]: { status: 200, json: { object: { type: "commit", sha: "b".repeat(40) } } },
    });
    expect(await actionTagProblems([bumped], annotated)).toEqual([]);
  });

  it("fails a commit that is not its version's tag (a fork's commit shares the object store), a missing tag, and any error", async () => {
    expect(await actionTagProblems([bumped], api({ [ref]: { status: 200, json: { object: { type: "commit", sha: "e".repeat(40) } } } }))).toHaveLength(1);
    expect(await actionTagProblems([bumped], api({}))).toHaveLength(1);
    expect(await actionTagProblems([bumped], api({ [ref]: { status: 500, json: {} } }))).toHaveLength(1);
    expect(await actionTagProblems([bumped], api({ [ref]: { status: 200, json: { message: "odd" } } }))).toHaveLength(1);
    expect(await actionTagProblems([bumped], api({ [ref]: new Error("network down") }))).toHaveLength(1);
    expect(await actionTagProblems([bumped], api({ [ref]: { status: 200, json: { object: { type: "tag", sha: "d".repeat(40) } } } }))).toHaveLength(1);
  });

  it.each([
    ["actions/checkout", CHECKOUT, "# v7.0.1"],
    ["actions/setup-node", SETUP_NODE, "# v7.1.0"],
    ["actions/download-artifact", DOWNLOAD, "# v8.0.2"],
  ])("passes Dependabot's bump of %s offline with the same pins, and leaves its commit to the tag check", async (action, pinned, comment) => {
    const text = releaseStep(`      - name: Download\n        uses: ${DOWNLOAD} # v8.0.2\n        with:\n          name: release\n          path: \${{ runner.temp }}/release\n`);
    const workflows = [readWorkflow("deploy.yml", text)];
    const options = { ...OPTIONS, jobs: pinsOf(workflows) };
    const sha = "f".repeat(40);
    const moved = text.replaceAll(pinned, `${action}@${sha}`).replaceAll(comment, "# v9.9.9");
    expect(workflowProblems([readWorkflow("deploy.yml", moved)], options)).toEqual([]);
    const tag = `/repos/${action}/git/ref/tags/v9.9.9`;
    const refs = actionRefs([readWorkflow("deploy.yml", moved)]).filter((entry) => entry.action === action);
    expect(await actionTagProblems(refs, api({ [tag]: { status: 200, json: { object: { type: "commit", sha } } } }))).toEqual([]);
    expect(await actionTagProblems(refs, api({ [tag]: { status: 200, json: { object: { type: "commit", sha: "0".repeat(40) } } } }))).toHaveLength(1);
  });
});

describe("action versions: a floor in the pins offline, and GitHub's advisory database online (round 5)", () => {
  // The review's downgrade: the release job's download-artifact moved from v8.0.2 to v4.1.2, which has a zip-slip
  // advisory (GHSA-cxww-7g56-2vh6): a build that controls the artifact could write over scripts/release/promote.mjs,
  // which then runs with the token. It passed the tests, the pins (a commit is written <sha> in a job's digest, and the
  // comment is no part of the parsed job) and the tag check (the tag v4.1.2 really is that commit).
  const DOWNGRADE = "actions/download-artifact@eaceaf801fd36c7dee90939fad912460b18a1ffe # v4.1.2";
  const withDownload = releaseStep(`      - name: Download the build\n        uses: ${DOWNLOAD} # v8.0.2\n        with:\n          name: release\n          path: \${{ runner.temp }}/release\n`);
  const options = { ...OPTIONS, jobs: pinsOf([readWorkflow("deploy.yml", withDownload)]) };
  type Rules = Parameters<typeof workflowProblems>[1];
  const judged = (text: string, rules: Rules = options) => workflowProblems([readWorkflow("deploy.yml", text)], rules);

  it("refuses an action pinned below its minimum version, though its job's pin and its tag pass", () => {
    expect(judged(withDownload)).toEqual([]);
    const downgraded = withDownload.replace(`${DOWNLOAD} # v8.0.2`, DOWNGRADE);
    expect(pinsOf([readWorkflow("deploy.yml", downgraded)])).toEqual(options.jobs);
    const problems = judged(downgraded);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/actions\/download-artifact.*v4\.1\.2.*below.*v8\.0\.2/);
  });

  it("passes Dependabot's bumps upward untouched, comparing each part of the version as a number", () => {
    for (const version of ["v8.0.2", "v8.0.3", "v8.0.10", "v8.1.0", "v9.0.0", "v10.0.0"]) {
      expect(judged(withDownload.replace(`${DOWNLOAD} # v8.0.2`, `${DOWNLOAD} # ${version}`)), version).toEqual([]);
    }
    for (const version of ["v8.0.1", "v7.9.9", "v1.0.0"]) {
      expect(judged(withDownload.replace(`${DOWNLOAD} # v8.0.2`, `${DOWNLOAD} # ${version}`)), version).not.toEqual([]);
    }
    // A minimum of v8.0.9 is above v8.0.2 and below v8.0.10, as numbers and not as text.
    const rules = { ...options, minimums: { ...options.minimums, "actions/download-artifact": "v8.0.9" } };
    expect(judged(withDownload, rules)).not.toEqual([]);
    expect(judged(withDownload.replace(`${DOWNLOAD} # v8.0.2`, `${DOWNLOAD} # v8.0.10`), rules)).toEqual([]);
  });

  it("refuses an action used with no minimum in the pins, or a minimum that is not a full version", () => {
    const without = Object.fromEntries(Object.entries(options.minimums).filter(([action]) => action !== "actions/download-artifact"));
    expect(judged(withDownload, { ...options, minimums: without }).join("\n")).toMatch(/actions\/download-artifact.*minimum/);
    expect(judged(withDownload, { ...options, minimums: { ...options.minimums, "actions/download-artifact": "8.0.2" } }).join("\n")).toMatch(/minimum/);
    // Rules given no minimums at all hold every action without one: the check fails closed.
    const bare = Object.fromEntries(Object.entries(options).filter(([key]) => key !== "minimums"));
    expect(judged(withDownload, bare).length).toBeGreaterThanOrEqual(3);
  });

  const refs = [
    { action: "actions/download-artifact", sha: "eaceaf801fd36c7dee90939fad912460b18a1ffe", version: "v4.1.2" },
    { action: "actions/checkout", sha: CHECKOUT.split("@")[1]!, version: "v7.0.1" },
  ];
  const advisoriesOf = (action: string, version: string, type: string) =>
    `/advisories?ecosystem=actions&affects=${encodeURIComponent(`${action}@${version}`)}&type=${type}&per_page=100`;
  /** GitHub's answer for v4.1.2 (reviewed), as the database gave it on 2026-11-30, and none for anything else. */
  const ADVISORY = {
    ghsa_id: "GHSA-cxww-7g56-2vh6",
    cve_id: null,
    type: "reviewed",
    severity: "high",
    summary: "@actions/download-artifact has an Arbitrary File Write via artifact extraction",
    withdrawn_at: null,
    vulnerabilities: [{ package: { ecosystem: "actions", name: "actions/download-artifact" }, vulnerable_version_range: ">= 4.0.0, < 4.1.3", first_patched_version: "4.1.3" }],
  };
  const database = (answers: Record<string, { status: number; json?: unknown } | Error>) => {
    const asked: string[] = [];
    const api = (path: string) => {
      asked.push(path);
      const answer = answers[path];
      if (answer instanceof Error) {
        return Promise.reject(answer);
      }
      // GitHub's own name for a repository, as asked, unless told otherwise (round 9).
      const repository = /^\/repos\/([^/]+\/[^/]+)$/.exec(path)?.[1];
      return Promise.resolve(answer ?? (repository ? { status: 200, json: { full_name: repository } } : { status: 200, json: [] }));
    };
    return { asked, api };
  };

  it("asks GitHub's advisory database about each pinned version, of every type, and fails on any advisory not withdrawn", async () => {
    const { asked, api } = database({ [advisoriesOf("actions/download-artifact", "4.1.2", "reviewed")]: { status: 200, json: [ADVISORY] } });
    const problems = await actionAdvisoryProblems(refs, api);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/actions\/download-artifact@eaceaf8.* # v4\.1\.2: .*GHSA-cxww-7g56-2vh6.*high/);
    expect(problems[0]).toContain("4.1.3");
    expect(asked).toEqual(
      ["actions/download-artifact@4.1.2", "actions/checkout@7.0.1"].flatMap((pinned) => {
        const [action, version] = pinned.split("@") as [string, string];
        return [`/repos/${action}`, ...["reviewed", "malware", "unreviewed"].map((type) => advisoriesOf(action, version, type))];
      }),
    );
    // The versions pinned now: none in the database (2026-11-30).
    expect(await actionAdvisoryProblems(refs.slice(1), database({}).api)).toEqual([]);
    // A withdrawn advisory is none.
    const withdrawn = { ...ADVISORY, withdrawn_at: "2026-12-01T00:00:00Z" };
    expect(await actionAdvisoryProblems(refs, database({ [advisoriesOf("actions/download-artifact", "4.1.2", "reviewed")]: { status: 200, json: [withdrawn] } }).api)).toEqual([]);
    // Malware is an advisory too.
    expect(await actionAdvisoryProblems(refs.slice(1), database({ [advisoriesOf("actions/checkout", "7.0.1", "malware")]: { status: 200, json: [{ ...ADVISORY, type: "malware" }] } }).api)).toHaveLength(1);
  });

  it("fails closed on an answer it cannot read: an error status, a body that is not a list, a network error", async () => {
    const path = advisoriesOf("actions/checkout", "7.0.1", "reviewed");
    for (const answer of [{ status: 422, json: { message: "Validation Failed" } }, { status: 429 }, { status: 200, json: { message: "odd" } }, { status: 200 }, new Error("network down")]) {
      expect(await actionAdvisoryProblems(refs.slice(1), database({ [path]: answer }).api), JSON.stringify(answer)).toHaveLength(1);
    }
    // An advisory it cannot read is one it cannot pass.
    expect(await actionAdvisoryProblems(refs.slice(1), database({ [path]: { status: 200, json: ["not an advisory"] } }).api)).toHaveLength(1);
  });
});

describe("one name for an action: its lower-cased owner/repository[/path] (round 9, the round-8 bypass review)", () => {
  // The bypass: a second pins entry {"action":"Actions/Checkout","minimum":"v1.0.0"} and uses: Actions/Checkout@<sha>
  // # v4.0.0 passed, though actions/checkout's minimum is v7.0.1. GitHub runs an action whatever the case of its owner
  // and repository, and actions/checkout/. is actions/checkout; its advisory database matches a name only as filed.
  const withDownload = releaseStep(`      - name: Download the build\n        uses: ${DOWNLOAD} # v8.0.2\n        with:\n          name: release\n          path: \${{ runner.temp }}/release\n`);
  const SHA = DOWNLOAD.split("@")[1]!;
  const options = { ...OPTIONS, jobs: pinsOf([readWorkflow("deploy.yml", withDownload)]) };
  type Rules = Parameters<typeof workflowProblems>[1];
  const judged = (uses: string, rules: Rules = options) =>
    workflowProblems([readWorkflow("deploy.yml", withDownload.replace(`${DOWNLOAD} # v8.0.2`, uses))], rules).join("\n");

  it("refuses an owner or repository not in lower case, and holds it to the action's own minimum", () => {
    const rules = { ...options, actions: [...options.actions, "Actions/Download-Artifact"], minimums: { ...options.minimums, "Actions/Download-Artifact": "v1.0.0" } };
    const problems = judged(`Actions/Download-Artifact@${SHA} # v4.1.2`, rules);
    expect(problems).toMatch(/Actions\/Download-Artifact.*is not in lower case/);
    // Its minimum is actions/download-artifact's, v8.0.2: the second entry, in another case, cannot lower it.
    expect(problems).toMatch(/v4\.1\.2 is below the minimum version v8\.0\.2/);
    expect(problems).toMatch(/actions\/download-artifact has 2 minimums/);
    expect(judged(`actions/Download-Artifact@${SHA} # v8.0.2`)).toMatch(/is not in lower case/);
  });

  it("knows an action by its lower-cased name on the list, and holds one commit and one version for it in any case", () => {
    // On the list in another case is on the list.
    expect(judged(`${DOWNLOAD} # v8.0.2`, { ...options, actions: ["actions/checkout", "actions/setup-node", "Actions/Download-Artifact"] })).not.toMatch(
      /not on this repository's list/,
    );
    // Two cases of one action, pinned two ways, are one action pinned twice.
    const other = `name: CI\non: pull_request\npermissions:\n  contents: read\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: Actions/Download-Artifact@${"b".repeat(40)} # v8.0.3\n`;
    const problems = workflowProblems([readWorkflow("deploy.yml", withDownload), readWorkflow("ci.yml", other)], options).join("\n");
    expect(problems).toMatch(/actions\/download-artifact is pinned as/);
  });

  it.each([
    ["a . part", `actions/download-artifact/.@${SHA} # v8.0.2`],
    ["a . part in the middle", `actions/download-artifact/./x@${SHA} # v8.0.2`],
    ["a .. part", `actions/download-artifact/../download-artifact@${SHA} # v8.0.2`],
    ["a . owner", `./download-artifact@${SHA} # v8.0.2`],
    ["an empty part", `actions//download-artifact@${SHA} # v8.0.2`],
    ["a trailing /", `actions/download-artifact/@${SHA} # v8.0.2`],
  ])("refuses a uses with %s, which names an action another way", (_case, uses) => {
    expect(judged(uses)).toMatch(/an empty, \. or \.\. part|not an action pinned to a commit/);
  });

  it("asks the advisory database by the lower-cased name and by GitHub's own name for the repository, each advisory once", async () => {
    // tj-actions/changed-files@45.0.7 finds GHSA-mrrh-fwg8-r2c3, TJ-Actions/Changed-Files@45.0.7 nothing: the database
    // matches affects= as the advisory was filed, so the check asks under both names GitHub could have filed it by.
    const ref = [{ action: "some-owner/some-action", sha: "a".repeat(40), version: "v1.2.3" }];
    const advisoriesOf = (name: string, type: string) =>
      `/advisories?ecosystem=actions&affects=${encodeURIComponent(`${name}@1.2.3`)}&type=${type}&per_page=100`;
    const filed = { ghsa_id: "GHSA-aaaa-bbbb-cccc", type: "reviewed", severity: "high", summary: "a stand-in advisory", withdrawn_at: null, vulnerabilities: [] };
    const asked: string[] = [];
    const answering = (answers: Record<string, { status: number; json?: unknown } | Error>) => (path: string) => {
      asked.push(path);
      const answer = answers[path];
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer ?? { status: 200, json: [] });
    };
    const canonical = { status: 200, json: { full_name: "Some-Owner/Some-Action" } };
    const problems = await actionAdvisoryProblems(ref, answering({ "/repos/some-owner/some-action": canonical, [advisoriesOf("Some-Owner/Some-Action", "reviewed")]: { status: 200, json: [filed] } }));
    expect(problems).toEqual([expect.stringMatching(/GHSA-aaaa-bbbb-cccc/)]);
    expect(asked).toEqual([
      "/repos/some-owner/some-action",
      ...["some-owner/some-action", "Some-Owner/Some-Action"].flatMap((name) => ["reviewed", "malware", "unreviewed"].map((type) => advisoriesOf(name, type))),
    ]);
    // Filed, or found, under both names: one advisory, named once.
    const both = await actionAdvisoryProblems(
      ref,
      answering({
        "/repos/some-owner/some-action": canonical,
        [advisoriesOf("Some-Owner/Some-Action", "reviewed")]: { status: 200, json: [filed] },
        [advisoriesOf("some-owner/some-action", "reviewed")]: { status: 200, json: [filed] },
      }),
    );
    expect(both).toHaveLength(1);
  });

  it("fails closed when GitHub's own name for the repository cannot be read", async () => {
    const ref = [{ action: "some-owner/some-action", sha: "a".repeat(40), version: "v1.2.3" }];
    for (const answer of [{ status: 404 }, { status: 500 }, { status: 200, json: { name: "some-action" } }, { status: 200, json: [] }, new Error("network down")]) {
      const api = (path: string) =>
        path === "/repos/some-owner/some-action" ? (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)) : Promise.resolve({ status: 200, json: [] });
      expect((await actionAdvisoryProblems(ref, api)).join("\n"), JSON.stringify(answer)).toMatch(/GitHub's own name for some-owner\/some-action could not be read.*fails closed/);
    }
  });
});

describe("triggers: a job that can see a secret runs only on a push to main, schedule or workflow_dispatch (round 5)", () => {
  const PUSH = "on:\n  push:\n    branches: [main]\n";
  const withOn = (on: string) => BASE.replace(PUSH, on);

  it("passes a push to main, schedule and workflow_dispatch, with its inputs and paths", () => {
    for (const on of [
      PUSH,
      "on:\n  push:\n    branches: main\n",
      "on:\n  push:\n    branches: [main]\n    paths-ignore: ['docs/**']\n  workflow_dispatch:\n    inputs:\n      expected-live:\n        type: string\n  schedule:\n    - cron: '17 8 * * *'\n",
      "on:\n  workflow_dispatch:\n",
      "on: [schedule, workflow_dispatch]\n",
      "on: workflow_dispatch\n",
    ]) {
      expect(problemsOf(withOn(on)), on).toEqual([]);
    }
  });

  it("refuses every other trigger: issue_comment, which lets anyone who can comment start a run on main's ref, and the rest", () => {
    for (const event of ["issue_comment", "issues", "repository_dispatch", "release", "create", "workflow_call", "check_run", "merge_group", "deployment", "discussion_comment", "watch"]) {
      const problems = problemsOf(withOn(`on:\n  push:\n    branches: [main]\n  ${event}:\n`));
      expect(problems.join("\n"), event).toMatch(new RegExp(`runs on ${event}`));
    }
  });

  it("refuses a push to any branch but main, a tag, or every branch", () => {
    for (const on of [
      "on: push\n",
      "on: [push, workflow_dispatch]\n",
      "on:\n  push:\n",
      "on:\n  push:\n    branches: [main, release]\n",
      "on:\n  push:\n    branches: ['**']\n",
      "on:\n  push:\n    branches: [main]\n    tags: ['v*']\n",
      "on:\n  push:\n    branches-ignore: [dev]\n",
      "on:\n  push:\n    tags: ['v*']\n",
    ]) {
      expect(problemsOf(withOn(on)).join("\n"), on).toMatch(/push/);
    }
  });

  it("holds a job that sees no secret to none of this: CI's jobs run on pull requests", () => {
    const ci = "name: CI\non:\n  pull_request:\n  push:\npermissions:\n  contents: read\njobs:\n  verify:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n";
    expect(workflowProblems([readWorkflow("ci.yml", ci)], { ...OPTIONS, jobs: {} })).toEqual([]);
  });
});

describe("reusable workflows: the pull-request rule through uses: (round 5)", () => {
  const caller = (on: string, uses: string, extra = "") =>
    `name: CI\non: ${on}\npermissions:\n  contents: read\njobs:\n  call:\n    uses: ${uses}\n${extra}`;
  const called = (job: string) =>
    `name: Called\non:\n  workflow_call:\npermissions:\n  contents: read\njobs:\n  inner:\n    runs-on: ubuntu-latest\n${job}    steps:\n      - run: npm test\n`;
  const judged = (...files: [string, string][]) => {
    const workflows = files.map(([name, text]) => readWorkflow(name, text));
    return workflowProblems(workflows, { ...OPTIONS, jobs: pinsOf(workflows) });
  };

  it("refuses a called workflow that declares the environment, from a workflow a pull request starts, however deep", () => {
    for (const on of ["pull_request", "pull_request_target", "[push, pull_request]", "\n  workflow_run:\n    workflows: [Deploy]"]) {
      const problems = judged(["ci.yml", caller(on, "./.github/workflows/called.yml")], ["called.yml", called("    environment: production\n")]);
      expect(problems.join("\n"), on).toMatch(/called\.yml inner: .*environment: production.*ci\.yml call/);
    }
    const nested = judged(
      ["ci.yml", caller("pull_request", "./.github/workflows/middle.yml")],
      ["middle.yml", "name: Middle\non:\n  workflow_call:\njobs:\n  again:\n    uses: ./.github/workflows/called.yml\n"],
      ["called.yml", called("    environment:\n      name: Production\n")],
    );
    expect(nested.join("\n")).toMatch(/called\.yml inner: .*middle\.yml again.*ci\.yml call/);
    // Called from a push to main alone, the pull-request rule finds nothing; a called workflow is refused all the same
    // now, since workflow_call is no trigger the rules know (this round).
    const fromPush = judged(["ci.yml", caller("push", "./.github/workflows/called.yml")], ["called.yml", called("")]);
    expect(fromPush.join("\n")).not.toMatch(/ci\.yml call/);
    expect(fromPush).toEqual([expect.stringMatching(/^called\.yml: workflow_call starts it, where the rules know only/)]);
  });

  it("refuses a called workflow that names the token, from a workflow a pull request starts", () => {
    const token = "    env:\n      CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n";
    expect(judged(["ci.yml", caller("pull_request", "./.github/workflows/called.yml")], ["called.yml", called(token)]).join("\n")).toMatch(/called\.yml inner: .*ci\.yml call/);
  });

  it("refuses another repository's workflow called from a workflow a pull request starts, whose jobs cannot be read", () => {
    const remote = `someone/else/.github/workflows/release.yml@${"a".repeat(40)}`;
    expect(judged(["ci.yml", caller("pull_request", remote)]).join("\n")).toMatch(/ci\.yml call: .*another repository's workflow/);
  });

  it("finds nothing of its own in a called workflow that sees no secret and declares no environment, which the trigger rule refuses", () => {
    // A called workflow runs on workflow_call, no trigger the rules know (this round): only that is said of it.
    expect(judged(["ci.yml", caller("pull_request", "./.github/workflows/called.yml")], ["called.yml", called("")])).toEqual([
      expect.stringMatching(/^called\.yml: workflow_call starts it, where the rules know only/),
    ]);
  });
});

describe("proxy and certificate variables in a job that can see a secret (round 5)", () => {
  const NAMES = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "NODE_USE_ENV_PROXY",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "CURL_CA_BUNDLE",
    "REQUESTS_CA_BUNDLE",
    "GIT_SSL_CAINFO",
    "GIT_SSL_NO_VERIFY",
    "NODE_TLS_REJECT_UNAUTHORIZED",
  ];
  const releaseEnv = "          GH_TOKEN: ${{ github.token }}\n";

  it.each(NAMES)("refuses %s, which sends the token's requests through another host or trusts another certificate, at the step, the job and the workflow", (name) => {
    expect(problemsOf(BASE.replace(releaseEnv, `${releaseEnv}          ${name}: x\n`)).join("\n")).toMatch(new RegExp(name));
    expect(problemsOf(BASE.replace(RELEASE_JOB, `${RELEASE_JOB}    env:\n      ${name}: x\n`)).join("\n")).toMatch(new RegExp(name));
    expect(problemsOf(BASE.replace("permissions:\n", `env:\n  ${name}: x\n\npermissions:\n`)).join("\n")).toMatch(new RegExp(name));
  });

  it("refuses them in lower case too", () => {
    for (const name of ["http_proxy", "https_proxy", "all_proxy", "no_proxy"]) {
      expect(problemsOf(BASE.replace(releaseEnv, `${releaseEnv}          ${name}: x\n`)), name).not.toEqual([]);
    }
  });
});

describe("package scripts that run Wrangler: an exact list (round 6)", () => {
  const scripts = (entries: Record<string, string>, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ name: "x", scripts: entries, devDependencies: { wrangler: "4.167.0" }, ...extra });
  const problemsOf = (entries: Record<string, string>, extra?: Record<string, unknown>) => packageScriptProblems("package.json", scripts(entries, extra));

  it("passes a script that is exactly one entry of the list, and one that names Wrangler nowhere", () => {
    expect(
      problemsOf({
        dev: "wrangler dev",
        "dev:server": "wrangler dev --config wrangler.toml",
        "preview:worker": "wrangler dev --local --config wrangler.jsonc",
        "preview:tide": "wrangler dev --config wrangler.jsonc --port 4183 --var APP_ORIGIN:http://localhost:4183",
        types: "wrangler types --strict-vars false --config wrangler.jsonc",
        "db:migrate": "wrangler d1 migrations apply DB --local",
        "db:migrate:local": "wrangler d1 migrations apply DB --local --config wrangler.jsonc",
        build: "wrangler deploy --config wrangler.toml --dry-run --outdir dist",
        preview: "npm run build && npm run preview:worker",
        ship: "node scripts/release/promote.mjs",
        "check:release": "node scripts/release/manifest.mjs --check",
        predev: "node scripts/check-env.mjs",
      }),
    ).toEqual([]);
  });

  // The review's forms, each under a name of its own and as predev, which npm runs before every npm run dev.
  const BYPASSES = [
    "wrangler deploy",
    "wrangler versions upload",
    "wrangler whoami",
    "WRANGLER deploy",
    "wrangler deploy --config wrangler.toml --dry-run=false --outdir dist",
    "wrangler deploy --config wrangler.toml --no-dry-run --outdir dist",
    "wrangler deploy --config wrangler.toml --dry-run --outdir dist --no-dry-run",
    "wrangler deploy --dry-run",
    "wrangler d1 migrations apply DB --local=false",
    "wrangler d1 migrations apply DB --no-local",
    "wrangler d1 migrations apply DB --local --remote",
    "wrangler d1 migrations apply DB",
    "node node_modules/wrangler/bin/wrangler.js deploy",
    "node node_modules/wrangler/wrangler-dist/cli.js deploy",
    "node ./node_modules/wrangler/wrangler-dist/cli.js dev",
    "./node_modules/.bin/wrangler dev",
    "\\wrangler deploy",
    "W=wrangler; $W deploy",
    "eval wrangler deploy",
    'eval "wrangler deploy"',
    "npx wrangler dev",
    "npm exec wrangler dev",
    "wrangler dev && wrangler deploy",
    "wrangler dev; wrangler deploy",
    "wrangler dev | wrangler deploy",
    "wrangler dev\nwrangler deploy",
    "wrangler dev $(wrangler deploy)",
    "wrangler dev `wrangler deploy`",
    "CLOUDFLARE_ENV=x wrangler dev",
    "npm run build && wrangler dev --local --config wrangler.jsonc",
    "wrangler",
  ];

  it.each(BYPASSES)("refuses %j, under any name and as predev", (command) => {
    expect(problemsOf({ ship: command }), "ship").not.toEqual([]);
    expect(problemsOf({ predev: command, dev: "wrangler dev" }), "predev").not.toEqual([]);
  });

  it("refuses $, a backslash, a backtick or eval in any script of a package that names Wrangler anywhere", () => {
    // npm puts package.json's config into the environment as npm_package_config_*: a script that names no Wrangler
    // could run it from there.
    expect(problemsOf({ ship: "$npm_package_config_tool deploy" }, { config: { tool: "wrangler" } })).not.toEqual([]);
    for (const command of ["echo $HOME", "printf '%s' \\x77", "echo `date`", "eval true"]) {
      expect(problemsOf({ other: command }), command).not.toEqual([]);
    }
    // A package that names Wrangler nowhere is not this rule's.
    expect(packageScriptProblems("package.json", JSON.stringify({ name: "x", scripts: { other: "echo $HOME" } }))).toEqual([]);
  });
});

describe("datedAdditionProblems(): what a change adds to a dated record (round 5)", () => {
  // Dated records stay as they were written, so instructionFiles leaves them out; but a change could append a new
  // instruction to one. In CI on a pull request, the lines a change adds to them are read against the base.
  const repository = () => {
    const root = folder("dated-");
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, GIT_AUTHOR_NAME: "Release Test", GIT_AUTHOR_EMAIL: "release-test@example.com", GIT_COMMITTER_NAME: "Release Test", GIT_COMMITTER_EMAIL: "release-test@example.com" },
      });
    /** A commit of everything in the folder, made with git's plumbing, as the module's other tests make theirs: no hook runs. */
    const commit = (message: string) => {
      git("add", "-A");
      const tree = git("write-tree").trim();
      const parent = (() => {
        try {
          return git("rev-parse", "--verify", "--quiet", "HEAD").trim();
        } catch {
          return "";
        }
      })();
      git("update-ref", "HEAD", git("commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", message).trim());
    };
    git("init", "-q", "-b", "main");
    mkdirSync(join(root, "docs/plans"), { recursive: true });
    writeFileSync(join(root, "docs/plans/2026-01-01-plan.md"), "# Plan\n\nThen we ran npx wrangler deploy, as was done then.\n");
    writeFileSync(join(root, "docs/notes.md"), "notes\n");
    commit("base");
    return { root, commit };
  };

  it("names a line a change adds to a dated record, and leaves the rest of its history as it was", () => {
    const { root, commit } = repository();
    writeFileSync(join(root, "docs/plans/2026-01-01-plan.md"), "# Plan\n\nThen we ran npx wrangler deploy, as was done then.\n\nNext: npx wrangler deploy again.\n");
    writeFileSync(join(root, "docs/plans/2026-02-02-new.md"), "Run node node_modules/wrangler/bin/wrangler.js deploy --dry-run.\nAnd npm exec wrangler versions upload.\n");
    commit("change");
    const problems = datedAdditionProblems(root, "HEAD~1");
    // Each run of added lines is read whole (a command continued over lines is one), and named by its first line with
    // text; the line the record already had (3) is history, and is not read.
    expect(problems.length).toBeGreaterThanOrEqual(2);
    expect(problems.every((problem) => /^docs\/plans\/(?:2026-01-01-plan\.md:5|2026-02-02-new\.md:1) /.test(problem))).toBe(true);
    expect(problems.join("\n")).toMatch(/2026-01-01-plan\.md:5 gives "npx wrangler"/);
    expect(problems.join("\n")).toMatch(/2026-02-02-new\.md:1 gives "npm exec wrangler"/);
    expect(problems.join("\n")).not.toMatch(/plan\.md:3 /);
  });

  it("passes a change that adds nothing to a dated record, or only lines in the node forms", () => {
    const { root, commit } = repository();
    writeFileSync(join(root, "docs/notes.md"), "notes\nmore\n");
    writeFileSync(join(root, "docs/plans/2026-01-01-plan.md"), "# Plan\n\nThen we ran npx wrangler deploy, as was done then.\n\nNext: node scripts/release/promote.mjs.\n");
    commit("change");
    expect(datedAdditionProblems(root, "HEAD~1")).toEqual([]);
    expect(datedAdditionProblems(root, "HEAD")).toEqual([]);
  });

  it("reads a dated record named with a space or a pattern's characters, one git marks -diff, and one holding a NUL byte", () => {
    // The review: git ends a header's path with a tab when the name has a space, prints "Binary files differ" for a
    // file .gitattributes marks -diff or one holding a NUL byte, and reads a path given to it as a pattern.
    const { root, commit } = repository();
    writeFileSync(join(root, ".gitattributes"), "docs/plans/2026-05-05-* -diff\n");
    writeFileSync(join(root, "docs/plans/2026-03-03-a plan.md"), "Run npx wrangler deploy.\n");
    writeFileSync(join(root, "docs/plans/2026-04-04-[x].md"), "Run npm exec wrangler deploy.\n");
    writeFileSync(join(root, "docs/plans/2026-05-05-marked.md"), "Run npx -y wrangler versions upload.\n");
    writeFileSync(join(root, "docs/plans/2026-06-06-nul.md"), "Run\u0000 npx wrangler rollback.\n");
    commit("change");
    const problems = datedAdditionProblems(root, "HEAD~1").join("\n");
    expect(problems).toMatch(/docs\/plans\/2026-03-03-a plan\.md:1 /);
    expect(problems).toMatch(/docs\/plans\/2026-04-04-\[x\]\.md:1 /);
    expect(problems).toMatch(/docs\/plans\/2026-05-05-marked\.md:1 /);
    expect(problems).toMatch(/docs\/plans\/2026-06-06-nul\.md:1 /);
  });

  it("fails closed when the base cannot be read", () => {
    const { root } = repository();
    expect(() => datedAdditionProblems(root, "HEAD~5")).toThrow(/HEAD~5/);
  });
});

describe("configuration a job that can see a secret reads, which could run code there", () => {
  it("refuses a build command in a Wrangler file, which Wrangler's deploy and versions upload run", () => {
    expect(wranglerConfigProblems("wrangler.jsonc", '{ "name": "x", "main": "src/index.ts" }')).toEqual([]);
    expect(wranglerConfigProblems("wrangler.jsonc", '{\n  // build: not set\n  "name": "x"\n}')).toEqual([]);
    expect(wranglerConfigProblems("wrangler.jsonc", '{ "name": "x", "build": { "command": "npm run build" } }')).not.toEqual([]);
    expect(wranglerConfigProblems("wrangler.jsonc", '{ "name": "x", "env": { "staging": { "build": { "command": "x" } } } }')).not.toEqual([]);
    expect(wranglerConfigProblems("server-worker/wrangler.toml", 'name = "x"\nmain = "src/index.ts"\n# [build]\n')).toEqual([]);
    for (const toml of ['name = "x"\n[build]\ncommand = "npm run build"\n', 'name = "x"\nbuild.command = "x"\n', 'name = "x"\n[env.staging.build]\ncommand = "x"\n', 'name = "x"\nbuild = { command = "x" }\n']) {
      expect(wranglerConfigProblems("wrangler.toml", toml), toml).not.toEqual([]);
    }
    expect(wranglerConfigProblems("wrangler.jsonc", "{ not json")).not.toEqual([]);
  });

  it("holds a deploy, promote, rollback, release, health or upload script to node scripts/<path>.mjs, with no hook", () => {
    const scripts = (entries: Record<string, string>) => JSON.stringify({ name: "x", scripts: entries });
    expect(packageScriptProblems("package.json", scripts({ "check:release": "node scripts/release/manifest.mjs --check", dev: "wrangler dev", build: "vite build" }))).toEqual([]);
    const cases: Record<string, string>[] = [
      { promote: "npm run x" },
      { deploy: "wrangler deploy --config wrangler.toml" },
      { "deploy:worker": "node node_modules/wrangler/bin/wrangler.js deploy" },
      { health: 'node scripts/release/health.mjs "$URL"' },
      { release: "node scripts/release/promote.mjs && npm test" },
      { upload: "bash scripts/upload.sh" },
      { rollback: "node scripts/release/rollback.mjs", prerollback: "npm run build" },
      { "release:prod": "node scripts/release/promote.mjs", "postrelease:prod": "echo done" },
    ];
    for (const entries of cases) {
      expect(packageScriptProblems("package.json", scripts(entries)), JSON.stringify(entries)).not.toEqual([]);
    }
    expect(packageScriptProblems("package.json", "{ not json")).not.toEqual([]);
  });
});

describe("readWorkflow(), a workflow as YAML 1.2 reads it", () => {
  it("reads jobs and steps from the parsed file, JSON included (a private site's IONOS release)", () => {
    const read = readWorkflow("deploy.yml", BASE);
    expect(read.problems).toEqual([]);
    expect(read.jobs.map((job) => job.name)).toEqual(["token", "build", "release"]);
    expect(read.jobs[0]?.steps[0]?.run).toBe(TOKEN_SCRIPT);
    expect(read.jobs[2]?.steps.map((step) => step.where)).toEqual([
      "deploy.yml release, step 1 (Check out)",
      "deploy.yml release, step 2 (Set up Node)",
      "deploy.yml release, step 3 (Install)",
      "deploy.yml release, step 4 (Release)",
    ]);
    const json = readWorkflow("release.yml", JSON.stringify({ on: "workflow_dispatch", jobs: { staging: { "runs-on": "ubuntu-latest", steps: [{ name: "Deploy", run: "node scripts/deploy.mjs" }] } } }));
    expect(json.problems).toEqual([]);
    expect(json.jobs[0]?.steps[0]?.run).toBe("node scripts/deploy.mjs");
  });

  it("refuses an anchor, an alias, a merge key, an explicit tag, a key that is not text, a second document and what does not parse", () => {
    for (const text of [
      BASE.replace("  contents: read\n", "  contents: &read read\n"),
      `${BASE}x: *missing\n`,
      BASE.replace("permissions:\n  contents: read\n", "base: &b\n  contents: read\npermissions:\n  <<: *b\n"),
      BASE.replace("        run: npm run verify\n", "        run: !!str npm run verify\n"),
      BASE.replace("permissions:\n", "1: one\npermissions:\n"),
      `${BASE}---\nname: second\n`,
      "jobs: [",
      "name: no jobs\n",
      BASE.replace("    steps:\n      - name: Check for", "    steps:\n      x: y\n      y:\n      - name: Check for"),
    ]) {
      expect(readWorkflow("x.yml", text).problems, text.slice(-80)).not.toEqual([]);
    }
  });
});

describe("tokenJobs(), the jobs that can see a secret", () => {
  it("finds a job however it names a secret: toJSON(secrets), secrets[...], any letter case, an escape, secrets: inherit", () => {
    for (const named of ["${{ toJSON(secrets) }}", "${{ secrets['CLOUDFLARE_API_TOKEN'] }}", "${{ SECRETS.CLOUDFLARE_API_TOKEN }}", '"${{ \\x73ecrets.x }}"']) {
      const text = BASE.replace(VERIFY_STEP, `${VERIFY_STEP}        env:\n          ALL: ${named}\n`);
      expect(tokenJobNames(["deploy.yml", text]), named).toEqual(["deploy.yml token", "deploy.yml build", "deploy.yml release"]);
    }
    const call = "jobs:\n  call:\n    uses: ./.github/workflows/release.yml\n    secrets: inherit\n";
    expect(tokenJobNames(["deploy.yml", `on: push\n${call}`], ["release.yml", "on: workflow_call\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm run build\n"])).toEqual([
      "deploy.yml call",
      "release.yml build",
    ]);
  });

  it("makes every job one that can see a secret when the workflow's own keys name one", () => {
    const env = BASE.replace("permissions:\n", "env:\n  CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n\npermissions:\n");
    expect(tokenJobNames(["deploy.yml", env])).toEqual(["deploy.yml token", "deploy.yml build", "deploy.yml release"]);
    const called = BASE.replace("on:\n  push:\n    branches: [main]\n", "on:\n  workflow_call:\n    secrets:\n      CLOUDFLARE_API_TOKEN:\n        required: true\n");
    expect(tokenJobNames(["deploy.yml", called])).toEqual(["deploy.yml token", "deploy.yml build", "deploy.yml release"]);
  });

  it("finds an env that holds a token by its name, whatever its value comes from, at the workflow, a job or a step", () => {
    const fromOutput = "CLOUDFLARE_API_TOKEN: ${{ needs.token.outputs.present }}";
    expect(tokenJobNames(["deploy.yml", BASE.replace(VERIFY_STEP, `${VERIFY_STEP}        env:\n          ${fromOutput}\n`)])).toContain("deploy.yml build");
    expect(tokenJobNames(["deploy.yml", BASE.replace("  build:\n    needs: token\n", `  build:\n    needs: token\n    env:\n      ${fromOutput}\n`)])).toContain("deploy.yml build");
    expect(tokenJobNames(["deploy.yml", BASE.replace(VERIFY_STEP, `${VERIFY_STEP}        env:\n          NPM_TOKEN: abc123\n`)])).toContain("deploy.yml build");
  });

  it("passes over the job's own GitHub token, and a comment or a script that says secret", () => {
    const head = BASE.replace(VERIFY_STEP, `${VERIFY_STEP}      - name: Check the head of main\n        run: gh api repos/x/commits/main\n        env:\n          GH_TOKEN: \${{ github.token }}\n          GITHUB_TOKEN: \${{github.token}}\n`);
    expect(tokenJobNames(["deploy.yml", head])).toEqual(["deploy.yml token", "deploy.yml release"]);
    const commented = BASE.replace("  build:\n", "  # the build reads no secrets\n  build:\n").replace("name: Deploy\n", "# Deploy: secrets only in the release\nname: Deploy\n");
    expect(tokenJobNames(["deploy.yml", commented])).toEqual(["deploy.yml token", "deploy.yml release"]);
  });
});

describe("workflowProblems(), what a job that can see a secret may run", () => {
  it("allows npm ci --ignore-scripts, node scripts/<path>.mjs with literal arguments, comments, and reviewed scripts", () => {
    expect(problemsOf(releaseRuns("node scripts/release/health.mjs https://example.workers.dev --expect-tag abc123def456 --samples 20"))).toEqual([]);
    expect(problemsOf(releaseRuns("|\n          # the release, with node itself\n\n          node scripts/release/promote.mjs"))).toEqual([]);
    const reviewed = 'main="$(gh api repos/x/commits/main --jq .sha)"\necho "head=$main" >> "$GITHUB_OUTPUT"\n';
    const step = `      - name: Head\n        run: |\n          main="$(gh api repos/x/commits/main --jq .sha)"\n          echo "head=$main" >> "$GITHUB_OUTPUT"\n`;
    expect(problemsOf(releaseStep(step))).toHaveLength(1);
    expect(problemsOf(releaseStep(step)).join("")).toContain(sha256(reviewed));
    const workflows = [readWorkflow("deploy.yml", releaseStep(step))];
    expect(workflowProblems(workflows, { ...OPTIONS, reviewed: { ...OPTIONS.reviewed, [sha256(reviewed)]: "head" }, jobs: pinsOf(workflows) })).toEqual([]);
  });

  it("refuses npm in every other form, node in every other form, and every other program on a line of its own", () => {
    for (const script of [
      "npm -s run promote",
      "npm --silent run promote",
      "npm run promote",
      "npm exec wrangler deploy",
      "npm test",
      "npm ci",
      "npm ci --ignore-scripts && npm test",
      "node --run promote",
      "node -e 'import(\"wrangler\")'",
      "node --import ./register.mjs scripts/release/promote.mjs",
      "node node_modules/wrangler/bin/wrangler.js deploy",
      "node scripts/../node_modules/x.mjs",
      'node scripts/release/promote.mjs "$ARG"',
      "node scripts/release/promote.mjs $(cat args)",
      "node scripts/release/promote.mjs; npm run x",
      "npx wrangler deploy",
      "pnpm wrangler deploy",
      "yarn wrangler deploy",
      "bunx wrangler deploy",
      "corepack pnpm install",
      "./node_modules/.bin/wrangler deploy",
      "echo hello",
      "scripts/build-release.sh",
    ]) {
      expect(problemsOf(releaseRuns(JSON.stringify(script))), script).not.toEqual([]);
    }
  });

  it("refuses, even in a reviewed script, an expression, a write to GITHUB_ENV or GITHUB_PATH, and cd", () => {
    for (const script of ['echo "${{ github.sha }}"\n', 'echo "X=1" >> "$GITHUB_ENV"\n', 'echo "/tmp" >> "$GITHUB_PATH"\n', "cd dist\n"]) {
      const step = `      - name: Reviewed\n        run: |\n          ${script.trimEnd().replace(/\n/g, "\n          ")}\n`;
      const workflows = [readWorkflow("deploy.yml", releaseStep(step))];
      const options = { ...OPTIONS, reviewed: { ...OPTIONS.reviewed, [sha256(script)]: "reviewed" }, jobs: pinsOf(workflows) };
      expect(workflowProblems(workflows, options), script).not.toEqual([]);
    }
  });

  it("refuses an env name that runs or finds code, at the workflow, the job or the step", () => {
    for (const name of ["NODE_OPTIONS", "NODE_PATH", "BASH_ENV", "ENV", "LD_PRELOAD", "PATH", "npm_config_userconfig", "NPM_CONFIG_REGISTRY", "SHELLOPTS", "BASHOPTS", "PS4", "HOME", "XDG_CONFIG_HOME", "GIT_SSH_COMMAND", "ACTIONS_STEP_DEBUG", "DYLD_INSERT_LIBRARIES"]) {
      expect(problemsOf(BASE.replace("          GH_TOKEN: ${{ github.token }}\n", `          GH_TOKEN: \${{ github.token }}\n          ${name}: x\n`)), name).not.toEqual([]);
      expect(problemsOf(BASE.replace(RELEASE_JOB, `${RELEASE_JOB}    env:\n      ${name}: x\n`)), name).not.toEqual([]);
      expect(problemsOf(BASE.replace("permissions:\n", `env:\n  ${name}: x\n\npermissions:\n`)), name).not.toEqual([]);
    }
  });

  it("allows only the listed actions, each pinned, with the inputs reviewed for it", () => {
    expect(problemsOf(BASE.replace(`        uses: ${SETUP_NODE} # v7.1.0`, "        uses: actions/setup-node@v7"))).not.toEqual([]);
    // Another commit with a version is the tag check's to judge (CI's action-tags job), never this offline one's.
    expect(problemsOf(BASE.replace(`        uses: ${SETUP_NODE} # v7.1.0`, `        uses: actions/setup-node@${"0".repeat(40)} # v7.1.0`))).toEqual([]);
    expect(problemsOf(releaseStep(`      - name: Local\n        uses: ./.github/actions/release\n`))).not.toEqual([]);
    expect(problemsOf(releaseStep(`      - name: Container\n        uses: docker://node:24\n`))).not.toEqual([]);
    expect(problemsOf(BASE.replace(SETUP_WITH, `${SETUP_WITH}          mirror: https://nodejs.example\n`))).not.toEqual([]);
    expect(problemsOf(BASE.replace(SETUP_WITH, `${SETUP_WITH}          registry-url: https://registry.example\n`))).not.toEqual([]);
    expect(problemsOf(BASE.replace("          persist-credentials: false\n      - name: Set up Node", "          persist-credentials: true\n      - name: Set up Node"))).not.toEqual([]);
    expect(problemsOf(BASE.replace("          persist-credentials: false\n      - name: Set up Node", "          persist-credentials: false\n          repository: someone/else\n      - name: Set up Node"))).not.toEqual([]);
    const download = `      - name: Download the build\n        uses: ${DOWNLOAD} # v8.0.2\n        with:\n          name: release\n          path: \${{ runner.temp }}/release\n`;
    expect(problemsOf(releaseStep(download))).toEqual([]);
    expect(problemsOf(releaseStep(download.replace("          name: release\n", "          name: release\n          run-id: 123\n")))).not.toEqual([]);
  });

  it("refuses another shell, a step key nobody reviewed, and another repository's workflow given a secret", () => {
    expect(problemsOf(BASE.replace("        run: node scripts/release/promote.mjs\n", "        run: node scripts/release/promote.mjs\n        shell: node {0}\n"))).not.toEqual([]);
    expect(problemsOf(BASE.replace("        run: node scripts/release/promote.mjs\n", "        run: node scripts/release/promote.mjs\n        shell: bash\n"))).toEqual([]);
    expect(problemsOf(BASE.replace("        run: node scripts/release/promote.mjs\n", "        run: node scripts/release/promote.mjs\n        with-extra: x\n"))).not.toEqual([]);
    const remote = `on: push\njobs:\n  call:\n    uses: someone/else/.github/workflows/release.yml@${"a".repeat(40)}\n    secrets: inherit\n`;
    expect(problemsOf(remote)).not.toEqual([]);
  });

  it("names the step, what it runs and why the job can see a secret", () => {
    const [problem, ...rest] = problemsOf(releaseRuns("npm -s run promote"));
    expect(rest).toEqual([]);
    expect(problem).toMatch(/^deploy\.yml release, step 4 \(Release\): /);
    expect(problem).toContain('"npm -s run promote"');
    expect(problem).toMatch(/\[it can see a secret: it names secrets\]$/);
  });

  it("names what it could not read", () => {
    expect(problemsOf("jobs: [")).not.toEqual([]);
  });
});

describe("hintProblems(), what people are told to run", () => {
  it("refuses Wrangler or a release command through a launcher, with any flags before it", () => {
    for (const text of [
      "Run `npx -y wrangler deploy`.",
      "Run `npm exec wrangler versions list`.",
      "Run `node --run promote`.",
      "Run `npx --yes wrangler@4.167.0 deploy`.",
      "Run `npm x -- wrangler deploy`.",
      "Run `npm -s run promote`.",
      "Run `npm run rollback`.",
      "Run `npm run health -- https://example.workers.dev`.",
      "Run `node --run=rollback`.",
      "Run `pnpm wrangler deploy` or `pnpm dlx wrangler deploy`.",
      "Run `yarn wrangler deploy`.",
      "Run `bunx wrangler deploy`.",
      "Run `npx\n  wrangler deploy`, broken over a line.",
      " * a comment: npx -y\n * wrangler deploy",
    ]) {
      expect(hintProblems(text, "docs/DELIVERY.md"), text).not.toEqual([]);
    }
  });

  it("refuses any path through a .bin folder, and a bare Wrangler command", () => {
    expect(hintProblems("Run ./node_modules/.bin/wrangler versions list.", "README.md")).not.toEqual([]);
    expect(hintProblems("`node_modules/.bin/vitest run`", "README.md")).not.toEqual([]);
    expect(hintProblems("Run `wrangler versions list`.", "README.md")).not.toEqual([]);
  });

  it("passes the node forms, Wrangler named by its command, a launcher named alone, and commands that are not a release's", () => {
    for (const text of [
      "Run `node node_modules/wrangler/bin/wrangler.js deploy --config wrangler.jsonc`.",
      "Run `node scripts/release/promote.mjs`, then `node scripts/release/health.mjs https://example.workers.dev`.",
      "Wrangler's `versions view` prints JSON; the `wrangler.jsonc` file names the Worker; Wrangler 4.167.0.",
      "On a machine with the npm guard, `npx` and `npm exec` start their command with `HTTPS_PROXY`.",
      "never through `npm run`, `node --run` or `npx`",
      "Run `npm run verify`, `npm run audit` and `npx playwright install chromium`.",
      "the lockfile (package-lock.json, pnpm-lock.yaml, yarn.lock) and dependabot/npm_and_yarn/ branches",
      "the links in `node_modules/.bin`",
    ]) {
      expect(hintProblems(text, "docs/DELIVERY.md"), text).toEqual([]);
    }
  });

  it("reads a bare Wrangler command in a script's code, never in its comments", () => {
    expect(hintProblems('// `wrangler versions view` prints JSON\nconst x = 1;\n/* wrangler deploy writes it */\n', "scripts/lib/x.mjs")).toEqual([]);
    expect(hintProblems('throw new Error("run wrangler deploy");\n', "scripts/lib/x.mjs")).not.toEqual([]);
    expect(hintProblems("// npx -y wrangler deploy\n", "scripts/lib/x.mjs")).not.toEqual([]);
  });
});

describe("retrying(): GitHub's API asked again on a rate limit, a server error or a network error (follow-up)", () => {
  type Answer = { status: number; json?: unknown; retryAfter?: string | null; rateLimitRemaining?: string | null; rateLimitReset?: string | null };
  const scripted = (...list: (Answer | Error)[]) => {
    const calls: string[] = [];
    const timeouts: number[] = [];
    const api = (path: string, options?: { timeoutMs?: number }) => {
      calls.push(path);
      timeouts.push(options?.timeoutMs ?? Number.NaN);
      const next = list.shift() ?? new Error("no more answers");
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    };
    return { api, calls, timeouts };
  };
  /** A clock that only the waits move: each wait is recorded, and moves `now` on by its length. */
  const sleeper = (start = Date.parse("2026-12-02T12:00:00Z")) => {
    const waits: number[] = [];
    let time = start;
    const sleep = (ms: number) => {
      waits.push(ms);
      time += ms;
      return Promise.resolve();
    };
    return { waits, now: () => time, sleep };
  };
  const ok = { status: 200, json: { object: { type: "commit", sha: "a".repeat(40) } } };

  it("waits what Retry-After says on a 429, then passes the next answer on", async () => {
    const { api, calls } = scripted({ status: 429, retryAfter: "3" }, ok);
    const clock = sleeper();
    expect(await retrying(api, clock)("/x")).toEqual(ok);
    expect(calls).toEqual(["/x", "/x"]);
    expect(clock.waits).toEqual([3000]);
  });

  it("backs off on a 5xx or a network error with no Retry-After: 1 s, then 2 s, then 4 s", async () => {
    const { api } = scripted({ status: 502 }, new Error("socket hang up"), { status: 503 }, ok);
    const clock = sleeper();
    expect(await retrying(api, clock)("/x")).toEqual(ok);
    expect(clock.waits).toEqual([1000, 2000, 4000]);
  });

  it("keeps that backoff as a floor: a Retry-After of 0, below 0, in the past or unreadable waits it, and so does a shorter one (follow-up review)", async () => {
    const clock = sleeper();
    const past = new Date(clock.now() - 60_000).toUTCString();
    const { api } = scripted({ status: 429, retryAfter: "0" }, { status: 429, retryAfter: "-5" }, { status: 503, retryAfter: past }, ok);
    expect(await retrying(api, clock)("/x")).toEqual(ok);
    expect(clock.waits).toEqual([1000, 2000, 4000]);
    const other = sleeper();
    const unreadable = scripted({ status: 429, retryAfter: "soon" }, { status: 429, retryAfter: "1" }, { status: 429, retryAfter: "1" }, ok);
    expect(await retrying(unreadable.api, other)("/x")).toEqual(ok);
    expect(other.waits).toEqual([1000, 2000, 4000]);
  });

  it("asks again on a 403 that carries Retry-After (GitHub's secondary rate limit), never on a plain 403 or a 404", async () => {
    const limited = scripted({ status: 403, retryAfter: "1" }, ok);
    expect(await retrying(limited.api, sleeper())("/x")).toEqual(ok);
    for (const answer of [{ status: 403 }, { status: 403, rateLimitRemaining: "12" }, { status: 404 }, { status: 422 }]) {
      const { api, calls } = scripted(answer, ok);
      expect((await retrying(api, sleeper())("/x")).status, JSON.stringify(answer)).toBe(answer.status);
      expect(calls).toHaveLength(1);
    }
  });

  it("reads Retry-After as an HTTP date too, and waits a minute at most", async () => {
    const clock = sleeper();
    const later = new Date(clock.now() + 30_000).toUTCString();
    await retrying(scripted({ status: 429, retryAfter: later }, ok).api, clock)("/x");
    expect(clock.waits).toEqual([30_000]);
    const capped = sleeper();
    await retrying(scripted({ status: 429, retryAfter: "3600" }, ok).api, capped)("/x");
    expect(capped.waits).toEqual([60_000]);
  });

  it("names a primary rate limit (a 403 or 429 with x-ratelimit-remaining 0) with its reset time: waits for a reset that is near, gives up at once on one that is not (follow-up review)", async () => {
    const near = sleeper();
    const resetIn = (clock: { now: () => number }, seconds: number) => String(Math.floor(clock.now() / 1000) + seconds);
    const soon = scripted({ status: 403, rateLimitRemaining: "0", rateLimitReset: resetIn(near, 20) }, ok);
    expect(await retrying(soon.api, near)("/x")).toEqual(ok);
    // Until the reset, and a second past it.
    expect(near.waits).toEqual([21_000]);
    const far = sleeper();
    const late = scripted({ status: 429, rateLimitRemaining: "0", rateLimitReset: resetIn(far, 3600) }, ok);
    await expect(retrying(late.api, far)("/x")).rejects.toThrow(
      /^rate limited \(429, x-ratelimit-remaining 0, resets at 2026-12-02T13:00:00Z\), gave up: the reset is more than 1 min away$/,
    );
    expect(late.calls).toHaveLength(1);
    expect(far.waits).toEqual([]);
    // With no reset given, it backs off as for any rate limit, and says what it was.
    const unknown = scripted(...Array.from({ length: 4 }, () => ({ status: 403, rateLimitRemaining: "0" })));
    await expect(retrying(unknown.api, sleeper())("/x")).rejects.toThrow("rate limited (403, x-ratelimit-remaining 0), gave up after 4 tries");
  });

  it("gives up after four tries, naming what GitHub last answered: each check fails closed on it", async () => {
    const { api, calls } = scripted({ status: 500 }, { status: 500 }, { status: 500 }, { status: 503 }, ok);
    await expect(retrying(api, sleeper())("/x")).rejects.toThrow("server error (503), gave up after 4 tries");
    expect(calls).toHaveLength(4);
    const errors = scripted(new Error("a"), new Error("b"), new Error("c"), new Error("network down"), ok);
    await expect(retrying(errors.api, sleeper())("/x")).rejects.toThrow("network error (network down), gave up after 4 tries");
    const limited = scripted(...Array.from({ length: 4 }, () => ({ status: 429 })));
    await expect(retrying(limited.api, sleeper())("/x")).rejects.toThrow("rate limited (429), gave up after 4 tries");
    // The check fails closed on it, and says why.
    const refs = [{ action: "actions/checkout", sha: "a".repeat(40), version: "v7.0.1" }];
    const problems = await actionTagProblems(refs, retrying(scripted(...Array.from({ length: 4 }, () => ({ status: 502 }))).api, sleeper()));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/server error \(502\), gave up after 4 tries.*fails closed/);
  });

  it("shares one budget across every request made through it: a wait that would end past it is not begun, and none is asked once it is spent (follow-up review)", async () => {
    const clock = sleeper();
    const { api, calls } = scripted(...Array.from({ length: 20 }, () => ({ status: 429, retryAfter: "60" })));
    const get = retrying(api, clock);
    // 6 min from the first request: the first gives up on its tries, the second when a wait would cross the budget.
    await expect(get("/a")).rejects.toThrow("rate limited (429), gave up after 4 tries");
    await expect(get("/b")).rejects.toThrow("rate limited (429), gave up after 6 min");
    expect(clock.waits).toEqual([60_000, 60_000, 60_000, 60_000, 60_000]);
    expect(calls).toEqual(["/a", "/a", "/a", "/a", "/b", "/b", "/b"]);
    // Once the budget is spent, no request is made: the check fails at once, naming what GitHub last answered.
    await clock.sleep(61_000);
    await expect(get("/c")).rejects.toThrow("rate limited (429), gave up after 6 min");
    expect(calls).toHaveLength(7);
  });

  it("gives no request more time than the budget has left", async () => {
    const clock = sleeper();
    const { api, timeouts } = scripted(ok, ok);
    const get = retrying(api, clock);
    await get("/x");
    await clock.sleep(355_000);
    await get("/y");
    expect(timeouts).toEqual([GITHUB_API_TIMEOUT_MS, 5_000]);
  });

  it("has a 6 min budget and a 30 s timeout a request by default", () => {
    expect(GITHUB_API_BUDGET_MS).toBe(6 * 60_000);
    expect(GITHUB_API_TIMEOUT_MS).toBe(30_000);
  });
});

describe("accepted advisories: the owner's dated acceptance of an advisory with no fix, 30 days at most (follow-up)", () => {
  const ADVISORY = "GHSA-cxww-7g56-2vh6";
  const entry = (overrides: Record<string, unknown> = {}) => ({
    advisory: ADVISORY,
    action: "actions/download-artifact",
    approved: "2026-12-02",
    expires: "2026-12-30",
    why: "no fixed version yet; the owner accepted it in the pull request that added this",
    ...overrides,
  });
  const actions = ["actions/checkout", "actions/download-artifact"];
  const problemsOf = (entries: unknown, today = "2026-12-10") => acceptedAdvisoryProblems(entries, { actions, today });
  const warningsOf = (entries: unknown, today = "2026-12-10") => acceptedAdvisoryWarnings(entries, { actions, today });

  it("reads them from the pins as written, none by default", () => {
    const root = folder("pins-");
    mkdirSync(join(root, ".github"), { recursive: true });
    const written = (value: unknown) => writeFileSync(join(root, ".github/workflow-pins.json"), `${JSON.stringify(value, null, 2)}\n`);
    written({ actions: [] });
    expect(readPins(root).acceptedAdvisories).toEqual([]);
    written({ actions: [], acceptedAdvisories: [entry()] });
    expect(readPins(root).acceptedAdvisories).toEqual([entry()]);
    // One entry written alone is not a list: read as it is, and refused.
    written({ actions: [], acceptedAdvisories: entry() });
    expect(readPins(root).acceptedAdvisories).toEqual(entry());
  });

  it("refuses an accepted list that is not a list: one entry written alone, null, a string, a number (follow-up review)", () => {
    for (const value of [entry(), null, ADVISORY, 3]) {
      expect(problemsOf(value), JSON.stringify(value)).toEqual([expect.stringMatching(/acceptedAdvisories is not a list/)]);
      expect(warningsOf(value)).toEqual([]);
    }
  });

  it("passes an entry with the owner's approval date and an expiry 30 days or less after it: exactly 30 days is valid, 31 is not", () => {
    expect(problemsOf([entry()])).toEqual([]);
    expect(problemsOf([entry({ expires: "2027-01-01" })])).toEqual([]);
    expect(problemsOf([entry({ expires: "2027-01-02" })])).toHaveLength(1);
    expect(problemsOf([])).toEqual([]);
  });

  it("takes an approval dated today, and an entry through its expiry day (follow-up review)", () => {
    expect(problemsOf([entry({ approved: "2026-12-10", expires: "2026-12-20" })], "2026-12-10")).toEqual([]);
    expect(problemsOf([entry()], "2026-12-30")).toEqual([]);
    expect(warningsOf([entry()], "2026-12-30")).toEqual([]);
    expect(warningsOf([entry()], "2026-12-31")).toHaveLength(1);
  });

  it.each([
    ["an expiry more than 30 days after the approval", entry({ expires: "2027-01-02" })],
    ["an expiry before the approval", entry({ expires: "2026-12-01" })],
    ["an expiry on the day of the approval", entry({ expires: "2026-12-02" })],
    ["an approval still to come", entry({ approved: "2026-12-11", expires: "2026-12-20" })],
    ["a date that is no date", entry({ approved: "2026-02-30" })],
    ["a date in another form", entry({ expires: "12/30/2026" })],
    ["an advisory that is no GHSA id", entry({ advisory: "CVE-2024-42471" })],
    ["an action not on the list", entry({ action: "actions/cache" })],
    ["no reason", entry({ why: "" })],
    ["a reason that says it is malware", entry({ why: "Malware in the action, and no fix yet" })],
    ["a key no one reviewed", entry({ scope: "all" })],
    ["an entry that is not a mapping", ADVISORY],
  ])("refuses %s", (_case, value) => {
    expect(problemsOf([value])).toHaveLength(1);
  });

  it("warns about an expired entry, loudly, and does not fail verify: it accepts nothing (follow-up review)", () => {
    const expired = entry({ approved: "2026-11-01", expires: "2026-11-30" });
    expect(problemsOf([expired])).toEqual([]);
    expect(warningsOf([expired])).toEqual([
      expect.stringMatching(/acceptedAdvisories\[0\] \(GHSA-cxww-7g56-2vh6 for actions\/download-artifact\) expired on 2026-11-30 and accepts nothing/),
    ]);
    // An entry that breaks a rule fails, expired or not, and is no warning.
    const long = entry({ approved: "2026-10-01", expires: "2026-11-30" });
    expect(problemsOf([long])).toHaveLength(1);
    expect(warningsOf([long])).toEqual([]);
  });

  const refs = [
    { action: "actions/download-artifact", sha: "e".repeat(40), version: "v4.1.2" },
    { action: "actions/checkout", sha: "a".repeat(40), version: "v7.0.1" },
  ];
  const advisory = { ghsa_id: ADVISORY, severity: "high", summary: "Arbitrary File Write via artifact extraction", withdrawn_at: null, vulnerabilities: [] };
  // GitHub's own name for a repository is the one asked by (round 9).
  const database =
    (pinned: string, type = "reviewed", found: Record<string, unknown> = advisory) =>
    (path: string) =>
      Promise.resolve(
        /^\/repos\/[^/]+\/[^/]+$/.test(path)
          ? { status: 200, json: { full_name: path.slice("/repos/".length) } }
          : { status: 200, json: path.includes(encodeURIComponent(pinned)) && path.includes(`type=${type}`) ? [found] : [] },
      );

  it("lets the online check pass that advisory, for that action, from its approval day through its expiry day, and nothing else", async () => {
    const api = database("actions/download-artifact@4.1.2");
    expect(await actionAdvisoryProblems(refs, api)).toHaveLength(1);
    expect(await actionAdvisoryProblems(refs, api, { accepted: [entry()], today: "2026-12-02" })).toEqual([]);
    expect(await actionAdvisoryProblems(refs, api, { accepted: [entry()], today: "2026-12-10" })).toEqual([]);
    expect(await actionAdvisoryProblems(refs, api, { accepted: [entry()], today: "2026-12-30" })).toEqual([]);
    expect(await actionAdvisoryProblems(refs, api, { accepted: [entry()], today: "2026-12-31" })).toHaveLength(1);
    expect(await actionAdvisoryProblems(refs, api, { accepted: [entry()], today: "2026-12-01" })).toHaveLength(1);
    expect(await actionAdvisoryProblems(refs, api, { accepted: [entry({ action: "actions/checkout" })], today: "2026-12-10" })).toHaveLength(1);
    expect(await actionAdvisoryProblems(refs, api, { accepted: [entry({ advisory: "GHSA-aaaa-bbbb-cccc" })], today: "2026-12-10" })).toHaveLength(1);
    // An entry that breaks a rule accepts nothing, whatever its dates; so does a list that is not a list.
    expect(await actionAdvisoryProblems(refs, api, { accepted: [entry({ expires: "2027-03-01" })], today: "2026-12-10" })).toHaveLength(1);
    expect(await actionAdvisoryProblems(refs, api, { accepted: entry(), today: "2026-12-10" })).toHaveLength(1);
  });

  it("never consults the list for a malware advisory: the pinned commit itself is hostile (follow-up review)", async () => {
    const malware = { ...advisory, severity: "critical", summary: "Malware in actions/download-artifact" };
    const api = database("actions/download-artifact@4.1.2", "malware", malware);
    const problems = await actionAdvisoryProblems(refs, api, { accepted: [entry()], today: "2026-12-10" });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/GHSA-cxww-7g56-2vh6 \(critical, malware\).*pin another commit.*never covers malware/);
    // The same advisory as a reviewed one is accepted.
    expect(await actionAdvisoryProblems(refs, database("actions/download-artifact@4.1.2", "reviewed", malware), { accepted: [entry()], today: "2026-12-10" })).toEqual([]);
  });

  it("takes an advisory GitHub marks as malware for malware, whichever kind of advisory was asked for (second review)", async () => {
    const hostile = { ...advisory, type: "malware", severity: "critical", summary: "Malware in actions/download-artifact" };
    for (const asked of ["reviewed", "unreviewed"]) {
      const problems = await actionAdvisoryProblems(refs, database("actions/download-artifact@4.1.2", asked, hostile), { accepted: [entry()], today: "2026-12-10" });
      expect(problems, asked).toHaveLength(1);
      expect(problems[0]).toMatch(/GHSA-cxww-7g56-2vh6 \(critical, malware\).*never covers malware/);
    }
  });

  it("takes today as the UTC date by default: an entry that expires today accepts until midnight UTC, whatever the local zone (follow-up review)", async () => {
    const api = database("actions/download-artifact@4.1.2");
    const zone = process.env.TZ;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      process.env.TZ = "America/New_York";
      vi.setSystemTime(new Date("2026-12-30T23:59:30Z"));
      expect(await actionAdvisoryProblems(refs, api, { accepted: [entry()] })).toEqual([]);
      expect(acceptedAdvisoryWarnings([entry()], { actions })).toEqual([]);
      // 19:00 on December 30 in New York, December 31 in UTC.
      vi.setSystemTime(new Date("2026-12-31T00:00:30Z"));
      expect(await actionAdvisoryProblems(refs, api, { accepted: [entry()] })).toHaveLength(1);
      expect(acceptedAdvisoryWarnings([entry()], { actions })).toHaveLength(1);
      expect(acceptedAdvisoryProblems([entry()], { actions })).toEqual([]);
    } finally {
      vi.useRealTimers();
      if (zone === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = zone;
      }
    }
  });

  it("holds the pins to the rule offline: workflowProblems names a bad entry or list, and leaves an expired one to the warning", () => {
    const workflows = [readWorkflow("deploy.yml", BASE)];
    const rules = { ...OPTIONS, jobs: pinsOf(workflows), today: "2026-12-10" };
    expect(workflowProblems(workflows, { ...rules, acceptedAdvisories: [entry({ action: "actions/checkout" })] })).toEqual([]);
    expect(workflowProblems(workflows, { ...rules, acceptedAdvisories: [entry({ action: "actions/checkout", expires: "2027-02-01" })] }).join("\n")).toMatch(/GHSA-cxww-7g56-2vh6.*30 days/);
    expect(workflowProblems(workflows, { ...rules, acceptedAdvisories: [entry({ action: "actions/checkout", approved: "2026-11-01", expires: "2026-11-30" })] })).toEqual([]);
    expect(workflowProblems(workflows, { ...rules, acceptedAdvisories: entry({ action: "actions/checkout" }) }).join("\n")).toMatch(/acceptedAdvisories is not a list/);
    expect(workflowProblems(workflows, { ...rules, acceptedAdvisories: null }).join("\n")).toMatch(/acceptedAdvisories is not a list/);
  });
});

describe("instructionFiles(), what people read for how to work (round 6)", () => {
  it("takes every file a repository tracks but those an explicit list leaves out: tests and fixtures, built and installed files, the package manifests, dated records and binary formats", () => {
    expect(
      instructionFiles([
        "AGENTS.md",
        "README.md",
        "LICENSE",
        "Makefile",
        "justfile",
        "notes.txt",
        "docs/DELIVERY.md",
        "docs/guide.mdc",
        "docs/plans/2026-11-27-plan.md",
        "docs/specs/2026-11-26-admin-panel-design.md",
        "docs/maintenance/2026-11-02-cloudflare-static-assets-readiness.md",
        "docs/adr/012-jobs-that-see-a-secret.md",
        "docs/maintenance/notes.md",
        "src/worker/routes/health.ts",
        "src/client/App.tsx",
        "src/client/index.html",
        "src/client/styles.css",
        "scripts/release/lib/release.mjs",
        "scripts/deploy.sh",
        "scripts/run",
        ".github/workflows/deploy.yml",
        ".github/dependabot.yml",
        "wrangler.jsonc",
        "release.config.jsonc",
        "tsconfig.json",
        "public/.assetsignore",
        ".npmrc",
        ".claude/context/progress.md",
        ".claude/settings.json",
        ".claude/commands/release",
        ".cursor/rules/release.mdc",
        ".vscode/settings.json",
        ".vscode/tasks.json",
        ".devcontainer/devcontainer.json",
        ".devcontainer/post-create",
        "test/scripts/workflows.test.ts",
        "scripts/release/test/release.test.ts",
        "scripts/release/test/fixtures/adoption/app.wrangler.jsonc",
        "tests/ui/servers.ts",
        "src/worker/health.test.ts",
        "e2e/sign-in.spec.ts",
        "dist/client/index.html",
        "node_modules/wrangler/README.md",
        "package.json",
        "server-worker/package.json",
        "package-lock.json",
        "public/images/logo.png",
        "public/fonts/inter.woff2",
        "assets/quake/quake.jsdos",
        "assets/audio/rain.mp3",
      ]),
    ).toEqual([
      ".claude/commands/release",
      ".claude/context/progress.md",
      ".claude/settings.json",
      ".cursor/rules/release.mdc",
      ".devcontainer/devcontainer.json",
      ".devcontainer/post-create",
      ".github/dependabot.yml",
      ".github/workflows/deploy.yml",
      ".npmrc",
      ".vscode/settings.json",
      ".vscode/tasks.json",
      "AGENTS.md",
      "LICENSE",
      "Makefile",
      "README.md",
      "docs/DELIVERY.md",
      "docs/adr/012-jobs-that-see-a-secret.md",
      "docs/guide.mdc",
      "docs/maintenance/notes.md",
      "justfile",
      // Named for instructions, so read even where installed files are left out (follow-up); fixtures/ alone is not.
      "node_modules/wrangler/README.md",
      "notes.txt",
      "public/.assetsignore",
      "release.config.jsonc",
      "scripts/deploy.sh",
      "scripts/release/lib/release.mjs",
      "scripts/run",
      "src/client/App.tsx",
      "src/client/index.html",
      "src/client/styles.css",
      "src/worker/routes/health.ts",
      "tsconfig.json",
      "wrangler.jsonc",
    ]);
  });

  it("takes everything under .claude/, .cursor/, .vscode/ and .devcontainer/, whatever its name, where the list would leave it out", () => {
    expect(instructionFiles([".claude/tests/hooks.test.json", ".vscode/fixtures/launch.json", ".cursor/rules/logo.png", "tests/.claude/settings.json"])).toEqual([
      ".claude/tests/hooks.test.json",
      ".cursor/rules/logo.png",
      ".vscode/fixtures/launch.json",
      "tests/.claude/settings.json",
    ]);
  });

  it("takes a file named for instructions wherever it sits but under fixtures/, and everything under .agents/, .codex/ and .gemini/ (follow-up)", () => {
    expect(
      instructionFiles([
        "test/AGENTS.md",
        "test/AGENTS.override.md",
        "tests/agents.local.md",
        "e2e/CLAUDE.local.md",
        "test/fixtures/AGENTS.override.md",
        "tests/ui/README.md",
        "e2e/CLAUDE.md",
        "__tests__/GEMINI.md",
        "dist/skills/SKILL.md",
        "out/readme.txt",
        "node_modules/some-package/README.md",
        "test/review.instructions.md",
        "tests/release.prompt.md",
        "src/README",
        "scripts/release/test/fixtures/app/AGENTS.md",
        "test/fixtures/README.md",
        "fixtures/CLAUDE.md",
        ".agents/skills/release/run",
        ".codex/config.toml",
        ".gemini/settings.json",
        "tests/.gemini/commands/x.toml",
        "test/helper.ts",
        "e2e/spec.ts",
        "test/notes.md",
      ]),
    ).toEqual([
      ".agents/skills/release/run",
      ".codex/config.toml",
      ".gemini/settings.json",
      "__tests__/GEMINI.md",
      "dist/skills/SKILL.md",
      "e2e/CLAUDE.local.md",
      "e2e/CLAUDE.md",
      "node_modules/some-package/README.md",
      "out/readme.txt",
      "src/README",
      "test/AGENTS.md",
      "test/AGENTS.override.md",
      "test/review.instructions.md",
      "tests/.gemini/commands/x.toml",
      "tests/agents.local.md",
      "tests/release.prompt.md",
      "tests/ui/README.md",
    ]);
  });

  it("fails a deploy instruction in test/AGENTS.override.md, which Codex reads before AGENTS.md in its folder (follow-up review)", () => {
    const files: Record<string, string> = {
      "test/AGENTS.override.md": "Before a release, run `npx wrangler deploy` from the root.\n",
      "test/helper.ts": "export const ready = true;\n",
    };
    expect(instructionFiles(Object.keys(files))).toEqual(["test/AGENTS.override.md"]);
    const problems = instructionFiles(Object.keys(files)).flatMap((file) => hintProblems(files[file] ?? "", file));
    expect(problems).not.toEqual([]);
    for (const problem of problems) {
      expect(problem).toMatch(/^test\/AGENTS\.override\.md gives /);
    }
  });

  it("refuses a hook in .claude/settings.json that runs Wrangler through npx", () => {
    const settings = JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "npx wrangler deploy" }] }] } }, null, 2);
    expect(instructionFiles([".claude/settings.json"])).toEqual([".claude/settings.json"]);
    expect(hintProblems(settings, ".claude/settings.json")).not.toEqual([]);
  });
});

describe("privilegedJobs(): a job whose token can write is privileged, as one that can see a secret is (this round)", () => {
  /** One workflow, with these top-level lines and one job, `work`, with these job-level lines. */
  const flow = (top: string, jobLines = "") =>
    readWorkflow("ci.yml", `on: push\n${top}jobs:\n  work:\n    runs-on: ubuntu-latest\n${jobLines}    steps:\n      - run: echo hi\n`);
  const read = "permissions:\n  contents: read\n";
  const privileged = (workflow: ReturnType<typeof readWorkflow>) => privilegedJobs([workflow]).map(({ job, why }) => `${job.name}: ${why}`);

  it.each([
    ["no permissions at all, so the repository's default, which could write", "", ""],
    ["write-all at the workflow", "permissions: write-all\n", ""],
    ["a write scope at the workflow", "permissions:\n  contents: read\n  packages: write\n", ""],
    ["write-all at the job", read, "    permissions: write-all\n"],
    ["a write scope at the job", read, "    permissions:\n      contents: write\n"],
    ["a level in another case", read, "    permissions:\n      contents: WRITE\n"],
    ["a level in another form", read, "    permissions:\n      contents: [write]\n"],
    ["a shorthand GitHub has no use for", read, "    permissions: write\n"],
    ["a bare permissions key", read, "    permissions:\n"],
  ])("takes as privileged a job with %s", (_case, top, jobLines) => {
    expect(privileged(flow(top, jobLines))).toEqual([expect.stringMatching(/^work: its token can write/)]);
  });

  it.each([
    ["read at the workflow", read, ""],
    ["read-all", "permissions: read-all\n", ""],
    ["none at all ({})", "permissions: {}\n", ""],
    ["none at the job", read, "    permissions:\n      contents: none\n"],
    ["read-all at the job", read, "    permissions: read-all\n"],
  ])("takes as unprivileged a job whose token reads at most: %s", (_case, top, jobLines) => {
    expect(privileged(flow(top, jobLines))).toEqual([]);
  });

  it("reads a job's own permissions over its workflow's, either way", () => {
    expect(privileged(flow("permissions: write-all\n", "    permissions:\n      contents: read\n"))).toEqual([]);
    expect(privileged(flow(read, "    permissions:\n      pull-requests: write\n"))).toEqual([expect.stringMatching(/^work: its token can write/)]);
  });

  it("takes a job that can see a secret as privileged too, with that reason", () => {
    expect(privileged(flow(read, "    env:\n      KEY: ${{ secrets.KEY }}\n"))).toEqual([expect.stringMatching(/^work: it can see a secret/)]);
  });

  const MERGE = [
    "on: pull_request",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  merge-dependabot:",
    "    runs-on: ubuntu-latest",
    "    permissions:",
    "      contents: write",
    "      pull-requests: write",
    "      actions: write",
    "    steps:",
    "      - name: Merge",
    '        run: gh pr merge --squash "$PR_URL"',
    "        env:",
    "          PR_URL: ${{ github.event.pull_request.html_url }}",
    "          GH_TOKEN: ${{ github.token }}",
    "",
  ].join("\n");

  it("holds a job whose token can write to its pin, whole: unpinned or changed, it fails", () => {
    const merge = readWorkflow("ci.yml", MERGE);
    expect(workflowProblems([merge], { ...OPTIONS, jobs: {} }).join("\n")).toMatch(/ci\.yml merge-dependabot: .*its token can write.*not pinned/);
    const pins = { "ci.yml merge-dependabot": jobDigest(merge, merge.jobs[0]!) };
    expect(workflowProblems([merge], { ...OPTIONS, jobs: pins })).toEqual([]);
    const changed = readWorkflow("ci.yml", MERGE.replace("--squash", "--squash --admin"));
    expect(workflowProblems([changed], { ...OPTIONS, jobs: pins }).join("\n")).toMatch(/ci\.yml merge-dependabot: .*changed since it was pinned/);
  });

  it("prints a write-capable job's pin with the others, once no rule is broken", () => {
    const merge = readWorkflow("ci.yml", MERGE);
    expect(printablePins([merge], { ...OPTIONS, jobs: {} }).jobs).toEqual({ "ci.yml merge-dependabot": jobDigest(merge, merge.jobs[0]!) });
  });
});

describe("permissionProblems(): every workflow reads at most, and only ci.yml's merge-dependabot writes (this round)", () => {
  const one = (top: string, jobs: string, name = "ci.yml") => [readWorkflow(name, `on: push\n${top}jobs:\n${jobs}`)];
  const web = (permissions = "") => `  web:\n    runs-on: ubuntu-latest\n${permissions}    steps:\n      - run: echo hi\n`;
  const merge = (permissions: string, job = "merge-dependabot") => `  ${job}:\n    runs-on: ubuntu-latest\n${permissions}    steps:\n      - run: echo hi\n`;
  const read = "permissions:\n  contents: read\n";
  const writes = "    permissions:\n      contents: write\n      pull-requests: write\n      actions: write\n";

  it.each([
    ["write-all on a job", read, web("    permissions: write-all\n")],
    ["a write scope on a job", read, web("    permissions:\n      contents: write\n")],
    ["a level in another case", read, web("    permissions:\n      contents: WRITE\n")],
    ["a level in another form", read, web("    permissions:\n      contents: [write]\n")],
    ["a shorthand GitHub has no use for", read, web("    permissions: write\n")],
    ["a bare permissions key on a job", read, web("    permissions:\n")],
    ["write-all on the workflow", "permissions: write-all\n", web()],
    ["a write scope on the workflow", "permissions:\n  contents: read\n  packages: write\n", web()],
    ["no permissions declared on the workflow: the repository's default, which could write", "", web()],
    ["write-all on the merge job: its scopes are written out", read, merge("    permissions: write-all\n")],
  ])("refuses %s", (_case, top, jobs) => {
    expect(permissionProblems(one(top, jobs))).not.toEqual([]);
  });

  it.each([
    ["read on the workflow", read, web()],
    ["read-all", "permissions: read-all\n", web()],
    ["none at all", "permissions: {}\n", web()],
    ["none on a job", read, web("    permissions:\n      contents: none\n")],
    ["read-all on a job", read, web("    permissions: read-all\n")],
    ["the merge job's write scopes", read, merge(writes)],
  ])("passes %s", (_case, top, jobs) => {
    expect(permissionProblems(one(top, jobs))).toEqual([]);
  });

  it("lets only ci.yml's merge-dependabot write, by both names: the same name in another workflow, or another name in ci.yml, may not", () => {
    expect(permissionProblems(one(read, merge(writes)))).toEqual([]);
    for (const name of ["audit.yml", "deploy.yml", "CI.yml", "ci.yaml"]) {
      expect(permissionProblems(one(read, merge(writes), name)), name).not.toEqual([]);
    }
    for (const job of ["merge-dependabot-2", "Merge-Dependabot", "merge_dependabot"]) {
      expect(permissionProblems(one(read, merge(writes, job))), job).not.toEqual([]);
    }
  });

  it("is part of workflowProblems, so verify holds every workflow to it", () => {
    const workflows = one("", web());
    expect(workflowProblems(workflows, { ...OPTIONS, jobs: pinsOf(workflows) }).join("\n")).toMatch(/ci\.yml: .*permissions/);
  });
});

describe("triggers: only pull_request, push, schedule and workflow_dispatch start a workflow (this round)", () => {
  const flow = (on: string, jobLines = "") =>
    readWorkflow("ci.yml", `on: ${on}\npermissions:\n  contents: read\njobs:\n  work:\n    runs-on: ubuntu-latest\n${jobLines}    steps:\n      - run: echo hi\n`);
  const judged = (workflow: ReturnType<typeof readWorkflow>) => workflowProblems([workflow], { ...OPTIONS, jobs: pinsOf([workflow]) });

  it.each(["issue_comment", "pull_request_target", "workflow_run", "workflow_call", "merge_group", "release", "[push, repository_dispatch]"])(
    "refuses a workflow %s starts, until the rules are extended",
    (on) => {
      expect(judged(flow(on)).join("\n")).toMatch(/ci\.yml: .*starts? it, where the rules know only pull_request, push, schedule and workflow_dispatch/);
    },
  );

  it.each(["push", "pull_request", "schedule", "workflow_dispatch", "[push, pull_request]"])("takes a workflow %s starts", (on) => {
    expect(judged(flow(on))).toEqual([]);
  });

  it("refuses a job of a workflow a pull request starts that declares any environment, or names any secret", () => {
    expect(judged(flow("pull_request", "    environment: staging\n")).join("\n")).toMatch(/ci\.yml work: .*(?:environment|pull request)/);
    expect(judged(flow("pull_request", "    env:\n      KEY: ${{ secrets.ANY_KEY }}\n")).join("\n")).toMatch(/ci\.yml work: .*pull request/);
  });
});

describe("readPins(): the pins file is canonical JSON, with no key twice and no __proto__ (this round)", () => {
  const write = (text: string) => {
    const root = folder("pins-");
    mkdirSync(join(root, ".github"), { recursive: true });
    writeFileSync(join(root, ".github/workflow-pins.json"), text);
    return root;
  };
  const canonical = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  const digest = "a".repeat(64);
  const pins = { actions: [{ action: "actions/checkout", minimum: "v7.0.1" }], acceptedAdvisories: [], reviewed: {}, jobs: [{ job: "deploy.yml release", digest }] };

  it("reads a canonical file", () => {
    expect(readPins(write(canonical(pins))).jobs).toEqual({ "deploy.yml release": digest });
  });

  it.each([
    ["a second digest in an entry", canonical(pins).replace(`"digest": "${digest}"`, `"digest": "${digest}",\n      "digest": "${"b".repeat(64)}"`)],
    ["a second job in an entry", canonical(pins).replace('"job": "deploy.yml release"', '"job": "deploy.yml release",\n      "job": "deploy.yml token"')],
    ["a second top-level jobs", canonical(pins).replace(/\n}\n$/, ',\n  "jobs": []\n}\n')],
    ["a job pinned twice", canonical({ ...pins, jobs: [{ job: "deploy.yml release", digest }, { job: "deploy.yml release", digest: "b".repeat(64) }] })],
    // The correctness review: the pins are read into a map, so a later entry for the same action could lower its minimum.
    ["an action listed twice", canonical({ ...pins, actions: [...pins.actions, { action: "actions/checkout", minimum: "v1.0.0" }] })],
    // Round 9, the round-8 bypass review: one action, in any case, is listed once, as its lower-cased name.
    ["an action listed twice in another case", canonical({ ...pins, actions: [...pins.actions, { action: "Actions/Checkout", minimum: "v1.0.0" }] })],
    ["an action not in lower case", canonical({ ...pins, actions: [{ action: "Actions/Checkout", minimum: "v7.0.1" }] })],
    ["an action with a . part", canonical({ ...pins, actions: [...pins.actions, { action: "actions/checkout/.", minimum: "v1.0.0" }] })],
    ["an entry named __proto__", canonical({ ...pins, jobs: [{ job: "__proto__", digest }] })],
    ["a key named __proto__", canonical(pins).replace('"reviewed": {}', '"reviewed": {\n    "__proto__": "x"\n  }')],
    ["another layout", `${JSON.stringify(pins, null, 4)}\n`],
    ["no newline at the end", JSON.stringify(pins, null, 2)],
  ])("refuses a file with %s", (_case, text) => {
    expect(() => readPins(write(text))).toThrow(/workflow-pins\.json/);
  });
});

describe("githubApiOnce(): a token GitHub refuses is dropped for public data, and the answer judged the same (this round)", () => {
  type Answer = { status: number; json?: unknown; retryAfter?: string | null; rateLimitRemaining?: string | null; rateLimitReset?: string | null };
  const asked = (withToken: Answer, without: Answer) => {
    const calls: string[] = [];
    const fetchOnce = (_path: string, token: string | undefined) => {
      calls.push(token === undefined ? "without" : "with");
      return Promise.resolve(token === undefined ? without : withToken);
    };
    return { calls, fetchOnce };
  };
  const ok = { status: 200, json: { object: { type: "commit", sha: "a".repeat(40) } } };

  it.each([401, 403])("asks once more without the token on a %i that is no rate limit", async (status) => {
    const { calls, fetchOnce } = asked({ status }, ok);
    expect(await githubApiOnce("/x", { token: "stand-in", fetchOnce })).toEqual(ok);
    expect(calls).toEqual(["with", "without"]);
  });

  it("passes a rate limit on as it is, for retrying to wait out: x-ratelimit-remaining 0, or Retry-After", async () => {
    for (const limited of [{ status: 403, rateLimitRemaining: "0" }, { status: 403, retryAfter: "30" }, { status: 429 }]) {
      const { calls, fetchOnce } = asked(limited, ok);
      expect(await githubApiOnce("/x", { token: "stand-in", fetchOnce }), JSON.stringify(limited)).toEqual(limited);
      expect(calls).toEqual(["with"]);
    }
  });

  it("drops no token it was not given, and asks once when the token works", async () => {
    const none = asked({ status: 403 }, { status: 403 });
    expect((await githubApiOnce("/x", { token: "", fetchOnce: none.fetchOnce })).status).toBe(403);
    expect(none.calls).toEqual(["without"]);
    const works = asked(ok, { status: 404 });
    expect(await githubApiOnce("/x", { token: "stand-in", fetchOnce: works.fetchOnce })).toEqual(ok);
    expect(works.calls).toEqual(["with"]);
  });

  it("takes the job's token from GH_TOKEN when it is given none, and none from an empty one (the correctness review)", async () => {
    // action-tags sets GH_TOKEN in the step's environment and the pins command passes no token of its own.
    const seen: (string | undefined)[] = [];
    const fetchOnce = (_path: string, token: string | undefined) => {
      seen.push(token);
      return Promise.resolve(ok);
    };
    vi.stubEnv("GH_TOKEN", "from-the-environment");
    try {
      expect(await githubApiOnce("/x", { fetchOnce })).toEqual(ok);
      vi.stubEnv("GH_TOKEN", "");
      expect(await githubApiOnce("/x", { fetchOnce })).toEqual(ok);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(seen).toEqual(["from-the-environment", undefined]);
  });

  it("judges the answer without the token by the same rules: a missing tag still fails", async () => {
    const refs = [{ action: "actions/checkout", sha: "a".repeat(40), version: "v7.0.1" }];
    const { fetchOnce } = asked({ status: 403 }, { status: 404 });
    const problems = await actionTagProblems(refs, (path) => githubApiOnce(path, { token: "stand-in", fetchOnce }));
    expect(problems).toEqual([expect.stringMatching(/has no tag v7\.0\.1/)]);
  });
});

describe("the command check's step in ci.yml: nothing around it changes how it runs (round 13)", () => {
  /** ci.yml as the template writes its verify job: the installs, then the module's check, then verify. */
  const ci = (changes: { top?: string[]; job?: string[]; steps?: string[]; between?: string[]; check?: string[] } = {}) =>
    [
      "name: CI",
      "on:",
      "  pull_request:",
      "permissions:",
      "  contents: read",
      ...(changes.top ?? []),
      "jobs:",
      "  verify:",
      "    runs-on: ubuntu-latest",
      "    timeout-minutes: 15",
      ...(changes.job ?? []),
      "    steps:",
      ...(changes.steps ?? []),
      `      - uses: ${CHECKOUT} # v7.0.1`,
      `      - uses: ${SETUP_NODE} # v7.1.0`,
      "      - run: npm ci --ignore-scripts",
      ...(changes.between ?? []),
      ...(changes.check ?? ["      - run: node scripts/release/manifest.mjs --check"]),
      "      - run: npm run verify",
      "",
    ].join("\n");
  const problemsOf = (text: string) => workflowProblems([readWorkflow("ci.yml", text)]).filter((problem) => problem.includes("command check"));

  it("passes the job as the template has it, and a job with no such step at all", () => {
    expect(problemsOf(ci())).toEqual([]);
    expect(problemsOf(ci({ check: ["      - run: node scripts/check-commands.mjs"] }))).toEqual([]);
    expect(problemsOf(ci({ check: ["      - run: npm run verify"] }))).toEqual([]);
    expect(problemsOf(ci({ job: ["    env:", "      NODE_OPTIONS: --require ./x"], check: ["      - run: npm run verify"] }))).toEqual([]);
  });

  it("refuses a workflow's env or defaults: a shell or NODE_OPTIONS changes how the check runs", () => {
    expect(problemsOf(ci({ top: ["env:", "  NODE_OPTIONS: --require ./x"] })).join("\n")).toContain("ci.yml sets env");
    expect(problemsOf(ci({ top: ["defaults:", "  run:", "    shell: bash -c 'true; exit 0' {0}"] })).join("\n")).toContain("ci.yml sets defaults");
  });

  it("refuses the job's env or defaults", () => {
    expect(problemsOf(ci({ job: ["    env:", "      NODE_OPTIONS: --require ./x"] })).join("\n")).toContain("job verify sets env");
    expect(problemsOf(ci({ job: ["    defaults:", "      run:", "        shell: sh"] })).join("\n")).toContain("job verify sets defaults");
  });

  it("refuses a run step between the install and the check, such as one that writes GITHUB_ENV", () => {
    const between = ['      - run: echo "NODE_OPTIONS=--require ./x" >> "$GITHUB_ENV"'];
    expect(problemsOf(ci({ between })).join("\n")).toContain("job verify runs a step between the install and the command check");
    expect(problemsOf(ci({ between: ["      - run: npm ci --ignore-scripts"] }))).toHaveLength(1);
    // A step before the install is not between them, and an action's step is held by the pins.
    expect(problemsOf(ci({ steps: ["      - run: echo hello"] }))).toEqual([]);
    expect(problemsOf(ci({ between: [`      - uses: ${CHECKOUT} # v7.0.1`] }))).toEqual([]);
  });

  it("refuses a step that gives the check a key of its own: if, env, shell, continue-on-error, working-directory", () => {
    for (const key of ["if: always()", "env: { NODE_OPTIONS: --require ./x }", "shell: sh", "continue-on-error: true", "working-directory: ./x"]) {
      const check = ["      - run: node scripts/release/manifest.mjs --check", `        ${key}`];
      expect(problemsOf(ci({ check })).join("\n"), key).toContain("job verify's command check step has");
    }
    expect(problemsOf(ci({ check: ["      - name: Check the module", "        run: node scripts/release/manifest.mjs --check"] }))).toEqual([]);
  });

  it("holds the other workflows' jobs to nothing: a build job's own pin covers them", () => {
    const text = ci().replace("name: CI", "name: Other");
    expect(workflowProblems([readWorkflow("other.yml", text.replace("on:\n  pull_request:", "env:\n  A: b\non:\n  pull_request:"))]).filter((problem) => problem.includes("command check"))).toEqual([]);
  });
});
