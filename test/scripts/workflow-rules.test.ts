// A copy of the app template's scripts/release/test/workflows.test.ts at c674013 (Northglass-Labs/app-template#22), the
// test of scripts/lib/workflows.mjs, itself a copy of the template module's file. Change both in the template first.
import { describe, expect, it } from "vitest";
import { hintProblems, readWorkflow, tokenJobs, tokenStepProblems, workflowProblems } from "../../scripts/lib/workflows.mjs";

/** A workflow in the estate's layout: the given text for its top, then its jobs. */
const workflow = (jobs: string, top = "name: Deploy\n\non:\n  push:\n\npermissions:\n  contents: read\n") =>
  `${top}\njobs:\n${jobs}`;

/** A job of steps, each given as its lines below `- `, at a step's indentation. */
const job = (name: string, steps: string[], keys = "    runs-on: ubuntu-latest\n") =>
  `  ${name}:\n${keys}    steps:\n${steps.map((step) => `      - ${step.replace(/\n/g, "\n        ")}`).join("\n")}\n`;

/** The names of the jobs that can see a secret, as "file job". */
const tokenJobNames = (...files: [string, string][]) =>
  tokenJobs(files.map(([name, text]) => readWorkflow(name, text))).map(({ workflow: w, job: j }) => `${w.name} ${j.name}`);

/** A step of a job that can see a secret, with this script. */
const runs = (script: string) =>
  readWorkflow("deploy.yml", workflow(job("release", [`name: Release\nrun: ${script.includes("\n") ? `|\n  ${script.replace(/\n/g, "\n  ")}` : script}\nenv:\n  CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}`])))
    .jobs[0]!.steps[0]!;

/** What the rule says of a step of a job that can see a secret, with this script. */
const problemsOf = (script: string) => tokenStepProblems(runs(script));

const BUILD = job("build", ["name: Install\nrun: npm ci --ignore-scripts", "name: Verify\nrun: npm run verify"]);
const RELEASE = job("release", [
  "name: Install\nrun: npm ci --ignore-scripts",
  "name: Release\nrun: node scripts/release/promote.mjs\nenv:\n  CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n  GH_TOKEN: ${{ github.token }}",
]);

describe("readWorkflow(), a workflow read as the estate writes them", () => {
  it("reads jobs, steps and each step's keys, env and with, with the comments outside a script left out", () => {
    const read = readWorkflow(
      "deploy.yml",
      workflow(
        "  # a comment that names secrets is not a secret\n" +
          job("release", [
            "name: Check out\nuses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\nwith:\n  persist-credentials: false",
            "name: Release\n# promote holds the token\nrun: |\n  # a shell comment is the script's own: ${{ secrets.X }} is filled in here too\n  node scripts/release/promote.mjs\nenv:\n  CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}",
          ]),
      ),
    );
    expect(read.problems).toEqual([]);
    expect(read.jobs.map((j) => j.name)).toEqual(["release"]);
    const [checkout, release] = read.jobs[0]!.steps;
    expect(checkout?.uses).toBe("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1");
    expect(checkout?.with).toEqual({ "persist-credentials": "false" });
    expect(release?.where).toBe("deploy.yml release, step 2 (Release)");
    expect(release?.run).toBe("# a shell comment is the script's own: ${{ secrets.X }} is filled in here too\nnode scripts/release/promote.mjs");
    expect(release?.env).toEqual({ CLOUDFLARE_API_TOKEN: "${{ secrets.CLOUDFLARE_API_TOKEN }}" });
    expect(read.jobs[0]!.text).not.toContain("promote holds the token");
    expect(read.top).not.toContain("a comment");
  });

  it("reads a workflow written as JSON, which YAML reads too (northglass.io's IONOS release)", () => {
    const read = readWorkflow(
      "release.yml",
      JSON.stringify({
        name: "Release",
        on: { workflow_dispatch: {} },
        defaults: { run: { shell: "bash" } },
        jobs: {
          staging: {
            "runs-on": "ubuntu-latest",
            env: { VPS_HOST: "release" },
            steps: [{ name: "Deploy", run: "node scripts/deploy.mjs", env: { SSH_KEY: "${{ secrets.VPS_SSH_KEY }}" } }],
          },
        },
      }),
    );
    expect(read.problems).toEqual([]);
    expect(read.shell).toBe("bash");
    expect(read.jobs[0]?.steps[0]).toMatchObject({ where: "release.yml staging, step 1 (Deploy)", run: "node scripts/deploy.mjs", env: { SSH_KEY: "${{ secrets.VPS_SSH_KEY }}" } });
  });

  it("refuses what is not the estate's layout, rather than read a job wrong and pass it", () => {
    const problems = (text: string) => readWorkflow("x.yml", text).problems;
    for (const text of [
      // Steps at the key's own indentation, which YAML allows: read as the estate's, the job would have no steps.
      workflow("  release:\n    runs-on: ubuntu-latest\n    steps:\n    - run: npm run promote\n"),
      workflow("  release:\n    steps: [{ run: npm run promote }]\n"),
      workflow("  release:\n    steps:\n      - name: Release\n       run: npm run promote\n"),
      workflow("   release:\n    steps:\n      - run: npm run promote\n"),
      workflow("  release:\n    runs-on: ubuntu-latest\n"),
      "name: x\non: push\n",
      "{ not json",
      // An anchor or an alias can carry a secret from one job into another, which a reader of text would not follow.
      workflow(`${job("a", ["run: echo\nenv: &shared\n  TOKEN: ${{ secrets.X }}"])}${job("b", ["run: npm test\nenv: *shared"])}`),
    ]) {
      expect(problems(text), text).not.toEqual([]);
    }
    // A star in a script, or in a quoted value, is not one.
    expect(problems(workflow(job("a", ["run: |\n  rm -rf dist/*\n  echo *x", 'name: "a *b"']), 'name: x\non:\n  schedule:\n    - cron: "41 11 * * *"\n'))).toEqual([]);
  });
});

describe("tokenJobs(), the jobs that can see a secret", () => {
  it("finds the jobs that name a secret, and only those", () => {
    expect(tokenJobNames(["deploy.yml", workflow(`${BUILD}${RELEASE}`)])).toEqual(["deploy.yml release"]);
  });

  it("finds a job however it names a secret: toJSON(secrets) (the review's), secrets[...], any letter case, secrets: inherit", () => {
    for (const named of ["${{ toJSON(secrets) }}", "${{ secrets['CLOUDFLARE_API_TOKEN'] }}", "${{ secrets[format('{0}_TOKEN', 'CLOUDFLARE_API')] }}", "${{ SECRETS.CLOUDFLARE_API_TOKEN }}", "${{ fromJSON(toJSON(Secrets)).X }}"]) {
      const build = job("build", ["name: Install\nrun: npm ci --ignore-scripts", `name: Verify\nrun: npm run verify\nenv:\n  ALL: ${named}`]);
      expect(tokenJobNames(["deploy.yml", workflow(`${build}${RELEASE}`)]), named).toEqual(["deploy.yml build", "deploy.yml release"]);
    }
    const call = "  call:\n    uses: ./.github/workflows/release.yml\n    secrets: inherit\n";
    expect(tokenJobNames(["deploy.yml", workflow(call)], ["release.yml", workflow(BUILD)])).toEqual(["deploy.yml call", "release.yml build"]);
  });

  it("makes every job of a workflow one that can see a secret when the workflow's own env holds one (the review's)", () => {
    const top = "name: Deploy\n\non:\n  push:\n\nenv:\n  CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n";
    expect(tokenJobNames(["deploy.yml", workflow(`${BUILD}${RELEASE}`, top)])).toEqual(["deploy.yml build", "deploy.yml release"]);
    // A reusable workflow given secrets by its callers, by its trigger.
    const called = "name: Release\n\non:\n  workflow_call:\n    secrets:\n      CLOUDFLARE_API_TOKEN:\n        required: true\n";
    expect(tokenJobNames(["release.yml", workflow(BUILD, called)])).toEqual(["release.yml build"]);
  });

  it("finds an env that holds a token by its name, whatever its value comes from, at the workflow, a job or a step", () => {
    const fromOutput = "CLOUDFLARE_API_TOKEN: ${{ needs.token.outputs.value }}";
    expect(tokenJobNames(["deploy.yml", workflow(BUILD, `name: x\non: push\nenv:\n  ${fromOutput}\n`)])).toEqual(["deploy.yml build"]);
    expect(tokenJobNames(["deploy.yml", workflow(job("build", ["run: npm run verify"], `    runs-on: ubuntu-latest\n    env:\n      ${fromOutput}\n`))])).toEqual(["deploy.yml build"]);
    expect(tokenJobNames(["deploy.yml", workflow(job("build", [`run: npm run verify\nenv:\n  ${fromOutput}`]))])).toEqual(["deploy.yml build"]);
    expect(tokenJobNames(["deploy.yml", workflow(job("build", ["run: npm run verify\nenv:\n  NPM_TOKEN: abc123"]))])).toEqual(["deploy.yml build"]);
  });

  it("passes over the job's own GitHub token, a comment that names secrets, and a script that says secret", () => {
    const head = job("build", ["name: Check the head of main\nrun: gh api repos/x/commits/main\nenv:\n  GH_TOKEN: ${{ github.token }}\n  GITHUB_TOKEN: ${{github.token}}"]);
    expect(tokenJobNames(["deploy.yml", workflow(head)])).toEqual([]);
    expect(tokenJobNames(["deploy.yml", workflow(`  # this job reads no secrets\n${BUILD}`, "# Deploy: secrets only in the release job\nname: x\non: push\n")])).toEqual([]);
    expect(tokenJobNames(["deploy.yml", workflow(job("build", ['run: echo "the CLOUDFLARE_API_TOKEN secret is not set"']))])).toEqual([]);
  });

  it("reads a workflow written as JSON the same way", () => {
    const json = JSON.stringify({ on: "push", jobs: { build: { steps: [{ run: "npm run build" }] }, staging: { steps: [{ run: "rsync", env: { KEY: "${{ secrets.VPS_SSH_KEY }}" } }] } } });
    expect(tokenJobNames(["release.yml", json])).toEqual(["release.yml staging"]);
    const top = JSON.stringify({ on: "push", env: { TOKEN: "${{ secrets.X }}" }, jobs: { build: { steps: [{ run: "npm run build" }] } } });
    expect(tokenJobNames(["release.yml", top])).toEqual(["release.yml build"]);
  });
});

describe("tokenStepProblems(), what a step of a job that can see a secret may run", () => {
  it("allows the runner's own programs, a repository script with node, and npm ci --ignore-scripts", () => {
    expect(problemsOf("npm ci --ignore-scripts")).toEqual([]);
    expect(problemsOf("node scripts/release/promote.mjs")).toEqual([]);
    expect(problemsOf("node ./scripts/health.mjs https://example.workers.dev --expect-tag abc")).toEqual([]);
    expect(
      problemsOf(
        'main="$(gh api "repos/$GITHUB_REPOSITORY/commits/main" --jq .sha)"\nif [ "$main" = "$GITHUB_SHA" ]; then\n  echo "current=true" >> "$GITHUB_OUTPUT"\nfi\n' +
          'echo "::notice::Release from a workstation: node scripts/release/prepare-release.mjs, then node scripts/release/promote.mjs."\n' +
          'rm -rf dist\ncp -R "$RUNNER_TEMP/release/dist" dist\nmkdir -p node_modules/.cache',
      ),
    ).toEqual([]);
  });

  it("refuses npm in every form but the whole command npm ci --ignore-scripts, flags before the subcommand included (the review's)", () => {
    for (const script of [
      "npm -s run promote",
      "npm --silent run promote",
      "npm --loglevel=silent run-script promote",
      "npm run promote",
      "npm rum promote",
      "npm exec wrangler deploy",
      "npm x -- wrangler deploy",
      "npm test",
      "npm start",
      "npm ci",
      "npm install --ignore-scripts",
      "npm ci --ignore-scripts && npm test",
      "npm ci --ignore-scripts; npm run promote",
      'echo "$(npm -s run promote)"',
    ]) {
      expect(problemsOf(script), script).not.toEqual([]);
    }
  });

  it("refuses node in every form but node <script>: node --run (the review's), flags, inline code, a script in node_modules", () => {
    for (const script of [
      "node --run promote",
      "node --run=promote",
      "node -e 'require(\"wrangler\")'",
      "node --import ./register.mjs scripts/release/promote.mjs",
      "node -r dotenv/config scripts/release/promote.mjs",
      "node --env-file .env scripts/release/promote.mjs",
      "node node_modules/wrangler/bin/wrangler.js deploy",
      "node ./node_modules/wrangler/bin/wrangler.js deploy",
      "node scripts/../node_modules/x.js",
      'node "$SCRIPT"',
      "node --input-type=module <<'NODE'\nconsole.log(1)\nNODE",
    ]) {
      expect(problemsOf(script), script).not.toEqual([]);
    }
  });

  it("refuses npx, pnpm, yarn, bun, bunx and corepack outright, a .bin folder, a change to PATH, and a repository's other code", () => {
    for (const script of [
      "npx wrangler deploy",
      "npx -y wrangler deploy",
      "pnpm wrangler deploy",
      "pnpx wrangler",
      "yarn wrangler deploy",
      "bun x wrangler",
      "bunx wrangler",
      "corepack pnpm install",
      "./node_modules/.bin/wrangler deploy",
      "node_modules/.bin/wrangler deploy",
      'cd node_modules && .bin/wrangler deploy',
      'echo "$PWD/node_modules/.bin" >> "$GITHUB_PATH"',
      'PATH="$PWD/node_modules/wrangler/bin:$PATH" wrangler deploy',
      "scripts/build-release.sh",
      "bash scripts/release.sh",
      "./deploy",
      "python3 scripts/deploy.py",
    ]) {
      expect(problemsOf(script), script).not.toEqual([]);
    }
  });

  it("reads every value of the step, not only its script: an npm cache, a .bin folder to work in, a shell, an action", () => {
    const step = runs("node scripts/release/promote.mjs");
    expect(tokenStepProblems({ ...step, with: { cache: "npm" } })).toHaveLength(1);
    expect(tokenStepProblems({ ...step, workingDirectory: "node_modules/.bin" })).toHaveLength(1);
    expect(tokenStepProblems({ ...step, env: { ...step.env, PATH: "/tmp/bin" } })).toHaveLength(1);
    expect(tokenStepProblems({ ...step, shell: "node {0}" })).toHaveLength(2);
    expect(tokenStepProblems({ ...step, shell: "bash" })).toEqual([]);
    expect(tokenStepProblems({ ...step, run: "", uses: "./.github/actions/release" })).toHaveLength(1);
    expect(tokenStepProblems({ ...step, run: "", uses: "docker://node:24" })).toHaveLength(1);
    expect(tokenStepProblems({ ...step, run: "", uses: "actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1" })).toEqual([]);
  });
});

describe("workflowProblems(), the rule held over every job that can see a secret", () => {
  it("passes a release job that runs only what the rule allows, and checks nothing of a job with no secret", () => {
    expect(workflowProblems([readWorkflow("deploy.yml", workflow(`${BUILD}${RELEASE}`))])).toEqual([]);
  });

  it("names the step, what it runs and why the job can see a secret", () => {
    const release = RELEASE.replace("run: node scripts/release/promote.mjs", "run: npm -s run promote");
    const [problem, ...rest] = workflowProblems([readWorkflow("deploy.yml", workflow(`${BUILD}${release}`))]);
    expect(rest).toEqual([]);
    expect(problem).toMatch(/^deploy\.yml release, step 2 \(Release\): npm in its run \("npm -s run promote"\)\./);
    expect(problem).toMatch(/\[it can see a secret: it names secrets\]$/);
  });

  it("refuses a shell other than bash set for the job or the workflow, and another repository's workflow given a secret", () => {
    const shell = RELEASE.replace("    runs-on: ubuntu-latest\n", "    runs-on: ubuntu-latest\n    defaults:\n      run:\n        shell: pwsh\n");
    expect(workflowProblems([readWorkflow("deploy.yml", workflow(shell))])).toHaveLength(1);
    const remote = "  call:\n    uses: someone/else/.github/workflows/release.yml@3d3c42e5aac5ba805825da76410c181273ba90b1\n    secrets: inherit\n";
    expect(workflowProblems([readWorkflow("deploy.yml", workflow(remote))])).toHaveLength(1);
  });

  it("names what it could not read", () => {
    expect(workflowProblems([readWorkflow("deploy.yml", workflow("  release:\n    steps:\n    - run: npm run promote\n"))])).not.toEqual([]);
  });
});

describe("hintProblems(), what people are told to run", () => {
  it("refuses Wrangler or a release command through a launcher: npx -y, npm exec, node --run (the review's)", () => {
    for (const text of [
      "Run `npx -y wrangler deploy`.",
      "Run `npm exec wrangler versions list`.",
      "Run `node --run promote`.",
      "Run `npx wrangler deploy`.",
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
      expect(hintProblems(text, "DELIVERY.md"), text).not.toEqual([]);
    }
  });

  it("refuses any path through node_modules/.bin, which another package can take (the review's)", () => {
    expect(hintProblems("Run ./node_modules/.bin/wrangler versions list.", "release.mjs")).toHaveLength(1);
    expect(hintProblems("`node_modules/.bin/vitest run`", "README.md")).toHaveLength(1);
  });

  it("passes the node forms, a launcher named alone, and commands that are not a release's", () => {
    for (const text of [
      "Run `node node_modules/wrangler/bin/wrangler.js deploy --config wrangler.jsonc`.",
      "Run `node scripts/release/promote.mjs`, then `node scripts/release/health.mjs https://example.workers.dev`.",
      "On a machine with the npm guard, `npx` and `npm exec` start their command with `HTTPS_PROXY`.",
      "never through `npm run`, `node --run` or `npx`",
      "Run `npm run verify`, `npm run audit` and `npx playwright install chromium`.",
      "the lockfile (package-lock.json, pnpm-lock.yaml, yarn.lock) and dependabot/npm_and_yarn/ branches",
      "the links in `node_modules/.bin`",
    ]) {
      expect(hintProblems(text, "DELIVERY.md"), text).toEqual([]);
    }
  });
});
