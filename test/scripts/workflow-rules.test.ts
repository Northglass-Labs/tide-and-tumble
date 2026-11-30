// A copy of the app template's scripts/release/test/workflows.test.ts at 5a2c6c3 (Northglass-Labs/app-template#22), the
// test of scripts/lib/workflows.mjs, itself a copy of the template module's file. Change both in the template first.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hintProblems, instructionFiles, readWorkflow, tokenJobs, workflowProblems } from "../../scripts/lib/workflows.mjs";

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

/** Each repository names the actions its jobs that can see a secret may use, and the scripts it has reviewed. */
const OPTIONS = { actions: [CHECKOUT, SETUP_NODE, DOWNLOAD], reviewed: { [sha256(TOKEN_SCRIPT)]: "deploy.yml token: Check for a Cloudflare token" } };

const RELEASE_STEP = "      - name: Release\n";
const VERIFY_STEP = "      - name: Verify\n        run: npm run verify\n";
const SETUP_WITH = "        with:\n          node-version-file: .node-version\n          package-manager-cache: false\n";
const RELEASE_JOB = "  release:\n    needs: build\n    runs-on: ubuntu-latest\n";

/** What the rule says of the workflow. */
const problemsOf = (text: string) => workflowProblems([readWorkflow("deploy.yml", text)], OPTIONS);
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

describe("readWorkflow(), a workflow as YAML 1.2 reads it", () => {
  it("reads jobs and steps from the parsed file, JSON included (northglass.io's IONOS release)", () => {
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
    expect(workflowProblems([readWorkflow("deploy.yml", releaseStep(step))], { ...OPTIONS, reviewed: { ...OPTIONS.reviewed, [sha256(reviewed)]: "head" } })).toEqual([]);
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
      const options = { ...OPTIONS, reviewed: { ...OPTIONS.reviewed, [sha256(script)]: "reviewed" } };
      expect(workflowProblems([readWorkflow("deploy.yml", releaseStep(step))], options), script).not.toEqual([]);
    }
  });

  it("refuses an env name that runs or finds code, at the workflow, the job or the step", () => {
    for (const name of ["NODE_OPTIONS", "NODE_PATH", "BASH_ENV", "ENV", "LD_PRELOAD", "PATH", "npm_config_userconfig", "NPM_CONFIG_REGISTRY"]) {
      expect(problemsOf(BASE.replace("          GH_TOKEN: ${{ github.token }}\n", `          GH_TOKEN: \${{ github.token }}\n          ${name}: x\n`)), name).not.toEqual([]);
      expect(problemsOf(BASE.replace(RELEASE_JOB, `${RELEASE_JOB}    env:\n      ${name}: x\n`)), name).not.toEqual([]);
      expect(problemsOf(BASE.replace("permissions:\n", `env:\n  ${name}: x\n\npermissions:\n`)), name).not.toEqual([]);
    }
  });

  it("allows only the listed actions, each pinned, with the inputs reviewed for it", () => {
    expect(problemsOf(BASE.replace(`        uses: ${SETUP_NODE} # v7.1.0`, "        uses: actions/setup-node@v7"))).not.toEqual([]);
    expect(problemsOf(BASE.replace(`        uses: ${SETUP_NODE} # v7.1.0`, `        uses: actions/setup-node@${"0".repeat(40)}`))).not.toEqual([]);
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
    expect(workflowProblems([readWorkflow("deploy.yml", remote)], OPTIONS)).not.toEqual([]);
  });

  it("names the step, what it runs and why the job can see a secret", () => {
    const [problem, ...rest] = problemsOf(releaseRuns("npm -s run promote"));
    expect(rest).toEqual([]);
    expect(problem).toMatch(/^deploy\.yml release, step 4 \(Release\): /);
    expect(problem).toContain('"npm -s run promote"');
    expect(problem).toMatch(/\[it can see a secret: it names secrets\]$/);
  });

  it("names what it could not read", () => {
    expect(workflowProblems([readWorkflow("deploy.yml", "jobs: [")], OPTIONS)).not.toEqual([]);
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

describe("instructionFiles(), what people read for how to work", () => {
  it("takes every doc, source file, script, workflow and configuration a repository tracks, and leaves out its tests", () => {
    expect(
      instructionFiles([
        "AGENTS.md",
        "README.md",
        "docs/DELIVERY.md",
        "docs/plans/2026-11-27-plan.md",
        "docs/maintenance/notes.md",
        "src/worker/routes/health.ts",
        "src/client/App.tsx",
        "scripts/release/lib/release.mjs",
        "scripts/deploy.sh",
        ".github/workflows/deploy.yml",
        "wrangler.jsonc",
        "release.config.jsonc",
        "public/.assetsignore",
        ".npmrc",
        "test/scripts/workflows.test.ts",
        "scripts/release/test/release.test.ts",
        "scripts/release/test/fixtures/adoption/app.wrangler.jsonc",
        "tests/ui/servers.ts",
        "src/worker/health.test.ts",
        "e2e/sign-in.spec.ts",
        "package.json",
        "package-lock.json",
        ".claude/context/progress.md",
        "public/images/logo.png",
      ]),
    ).toEqual([
      ".github/workflows/deploy.yml",
      ".npmrc",
      "AGENTS.md",
      "README.md",
      "docs/DELIVERY.md",
      "docs/maintenance/notes.md",
      "docs/plans/2026-11-27-plan.md",
      "public/.assetsignore",
      "release.config.jsonc",
      "scripts/deploy.sh",
      "scripts/release/lib/release.mjs",
      "src/client/App.tsx",
      "src/worker/routes/health.ts",
      "wrangler.jsonc",
    ]);
  });
});
