/**
 * The rule for a GitHub Actions job that can see a secret (the app template's ADR-007 and ADR-012): it runs only
 * `npm ci --ignore-scripts`, a repository script as `node scripts/<path>.mjs` with literal arguments, and scripts a person
 * has reviewed, pinned by their SHA-256. npm and npx put node_modules/.bin ahead of the runner's own programs and run
 * package scripts, and `npm ci --ignore-scripts` still links every installed package's programs there: a package
 * shipping a `node`, `git` or `gh` program would run in their place, with the secret in reach. A runner holds every
 * secret its job names, even one named only in an expression, for every step of the job.
 *
 * Workflows are read as GitHub reads them, with a YAML 1.2 parser (the `yaml` package, as GitHub's own language
 * services use), and judged by the values it gives: escapes decoded, flow mappings, quoted and complex keys read as
 * keys. Anchors, aliases, merge keys, explicit tags, keys that are not text and more than one document are refused
 * outright: GitHub expands anchors since 2025-09-18, and a workflow here has no need of them. A reader of text missed
 * all of these (the review of the first round).
 *
 * Also the rule for what people are told to run (`hintProblems`): Wrangler as
 * `node node_modules/wrangler/bin/wrangler.js`, and the release commands as `node scripts/release/<command>.mjs`, never
 * through a package manager's launcher or a `.bin` folder, where another package can take the link's name.
 *
 * A copy of the app template's release module file scripts/release/lib/workflows.mjs at 5a2c6c3
 * (Northglass-Labs/app-template#22, ADR-012), with its test as test/scripts/workflow-rules.test.ts. Tide & Tumble does not carry the
 * module yet; when it adopts it, the module's copy replaces this one. Change it in the template first. No command runs
 * it: Tide & Tumble's own workflow tests do, with the actions and the reviewed scripts Tide & Tumble allows.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isScalar, parseAllDocuments, visit } from "yaml";
import { secretName } from "./secret-env.mjs";

/**
 * @typedef {object} Step
 * @property {string} where   "deploy.yml release, step 4 (Release)", for messages.
 * @property {Record<string, unknown>} value   The step as parsed.
 * @property {string} run     Its `run`, as the shell gets it before GitHub fills in expressions; "" for none.
 * @property {string} uses    Its `uses`; "" for none.
 *
 * @typedef {object} Job
 * @property {string} name
 * @property {Record<string, unknown>} value   The job as parsed.
 * @property {Step[]} steps
 *
 * @typedef {object} Workflow
 * @property {string} name    The file's name in .github/workflows/.
 * @property {Record<string, unknown>} value   The workflow as parsed; empty when it could not be read.
 * @property {Job[]} jobs
 * @property {string[]} problems   What could not be read.
 *
 * @typedef {object} TokenJob
 * @property {Workflow} workflow
 * @property {Job} job
 * @property {string} why      What lets it see a secret.
 *
 * @typedef {object} RuleOptions
 * @property {string[]} [actions]   The actions a job that can see a secret may use, each exactly as `uses` gives it:
 *   `owner/name@<the commit's 40 hex digits>`. Only actions this module has reviewed inputs for may be listed.
 * @property {Record<string, string>} [reviewed]   Scripts a person has reviewed: the SHA-256 (hex) of a step's whole
 *   `run`, with what it is. A changed script is a new digest, and needs a new review.
 */

/** The word `secrets` in any case: GitHub reads context names in any case (`toJSON(secrets)`, `SECRETS.X`). */
const SECRETS = /\bsecrets\b/i;

/**
 * A plain object, as YAML gives a mapping.
 *
 * @type {(value: unknown) => value is Record<string, unknown>}
 */
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * The first line of a message.
 *
 * @param {unknown} text
 */
const firstLine = (text) => String(text).split("\n")[0] ?? "";

/**
 * One workflow file, read as YAML 1.2.
 *
 * @param {string} name
 * @param {string} text
 * @returns {Workflow}
 */
export function readWorkflow(name, text) {
  /** @type {string[]} */
  const problems = [];
  /** @param {string} what */
  const refuse = (what) => problems.push(`${name}: ${what}, so what it runs could not be judged: write the workflow without it`);
  /** @type {Workflow} */
  const unread = { name, value: {}, jobs: [], problems };
  const documents = parseAllDocuments(text, { version: "1.2", uniqueKeys: true, merge: false, prettyErrors: false });
  const list = Array.isArray(documents) ? documents : [];
  if (list.length !== 1) {
    refuse(`it holds ${list.length} YAML documents, where a workflow is one`);
    return unread;
  }
  const document = list[0];
  if (!document) {
    return unread;
  }
  for (const error of [...document.errors, ...document.warnings]) {
    refuse(`YAML reads it with ${error.code} (${firstLine(error.message)})`);
  }
  visit(document, {
    Alias(_, node) {
      refuse(`it uses the YAML alias ${node.source ? `*${node.source}` : "*"}`);
    },
    Node(_, node) {
      if (node.anchor) {
        refuse(`it uses the YAML anchor &${node.anchor}`);
      }
      if (node.tag) {
        refuse(`it gives a value the explicit tag ${node.tag}`);
      }
    },
    Pair(_, pair) {
      const key = isScalar(pair.key) ? pair.key.value : pair.key;
      if (typeof key !== "string") {
        refuse(`it has a key that is not text (${JSON.stringify(key ?? null)})`);
      } else if (key === "<<") {
        refuse("it uses a YAML merge key (<<)");
      }
    },
  });
  if (problems.length > 0) {
    return unread;
  }
  const value = document.toJS({ maxAliasCount: 0 });
  if (!isRecord(value)) {
    refuse("it is not a mapping at its top");
    return unread;
  }
  if (!isRecord(value.jobs) || Object.keys(value.jobs).length === 0) {
    refuse("it lists no jobs");
  }
  const jobs = Object.entries(isRecord(value.jobs) ? value.jobs : {}).map(([jobName, raw]) => {
    const job = isRecord(raw) ? raw : {};
    if (!isRecord(raw)) {
      refuse(`its job ${jobName} is not a mapping`);
    }
    /** @type {Step[]} */
    let steps = [];
    if ("steps" in job) {
      if (Array.isArray(job.steps)) {
        steps = /** @type {unknown[]} */ (job.steps).map((rawStep, index) => {
          const step = isRecord(rawStep) ? rawStep : {};
          if (!isRecord(rawStep)) {
            refuse(`step ${index + 1} of its job ${jobName} is not a mapping`);
          }
          const stepName = typeof step.name === "string" ? step.name : "";
          return {
            where: `${name} ${jobName}, step ${index + 1}${stepName ? ` (${stepName})` : ""}`,
            value: step,
            run: typeof step.run === "string" ? step.run : "",
            uses: typeof step.uses === "string" ? step.uses : "",
          };
        });
      } else {
        refuse(`the steps of its job ${jobName} are not a list`);
      }
    } else if (!("uses" in job)) {
      refuse(`its job ${jobName} has neither steps nor uses`);
    }
    return { name: jobName, value: job, steps };
  });
  return { name, value, jobs, problems };
}

/**
 * Every workflow in a repository's .github/workflows/ (`.yml` and `.yaml`), by name.
 *
 * @param {string} root
 * @returns {Workflow[]}
 */
export function readWorkflows(root) {
  const dir = join(root, ".github", "workflows");
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort()
    .map((name) => readWorkflow(name, readFileSync(join(dir, name), "utf8")));
}

/**
 * Every string in a parsed value, its keys included.
 *
 * @param {unknown} value
 * @returns {string[]}
 */
function texts(value) {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(texts);
  }
  if (isRecord(value)) {
    return Object.entries(value).flatMap(([key, entry]) => [key, ...texts(entry)]);
  }
  return [];
}

/**
 * Whether a parsed value names `secrets` anywhere.
 *
 * @param {unknown} value
 */
const namesSecrets = (value) => texts(value).some((text) => SECRETS.test(text));

/**
 * Whether an `env` holds a token: a value that names a secret, or a name that says it holds one (`secretName`), but for
 * the job's own GitHub token (`${{ github.token }}`), which every job's runner holds whatever its `env` says, with the
 * job's `permissions`. An `env` written as one expression holds one when it names `secrets`.
 *
 * @param {unknown} env
 * @returns {string | null} The first such name.
 */
function tokenIn(env) {
  if (typeof env === "string") {
    return SECRETS.test(env) ? "an expression that names secrets" : null;
  }
  if (!isRecord(env)) {
    return null;
  }
  for (const [name, value] of Object.entries(env)) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    const own = text.replace(/\s+/g, "").toLowerCase() === "${{github.token}}";
    if (SECRETS.test(text) || (secretName(name) && !own)) {
      return name;
    }
  }
  return null;
}

/**
 * The jobs that can see a secret, in every workflow: a job any of whose values names `secrets` in any way
 * (`secrets.X`, `secrets['X']`, `toJSON(secrets)`, `secrets: inherit`, an escape the parser decodes), whose `env` or a
 * step's holds a token, every job of a workflow whose own keys do (its `env`, a `workflow_call` that takes secrets),
 * and every job of a workflow in this repository that such a job calls.
 *
 * @param {Workflow[]} workflows
 * @returns {TokenJob[]}
 */
export function tokenJobs(workflows) {
  /** @type {Map<string, string>} the workflows a job that can see a secret calls, with that job */
  const called = new Map();
  /** @type {TokenJob[]} */
  let found = [];
  let size = -1;
  // A call found adds a workflow; read again until nothing more is added.
  while (size !== called.size) {
    size = called.size;
    found = [];
    for (const workflow of workflows) {
      const top = Object.fromEntries(Object.entries(workflow.value).filter(([key]) => key !== "jobs"));
      const whole =
        (namesSecrets(top) && "the workflow names secrets outside its jobs") ||
        (tokenIn(workflow.value.env) && `the workflow's env holds ${tokenIn(workflow.value.env)}`) ||
        (called.has(workflow.name) && `${called.get(workflow.name)} calls it`) ||
        "";
      for (const job of workflow.jobs) {
        const step = job.steps.find((candidate) => tokenIn(candidate.value.env) !== null);
        const why =
          whole ||
          (namesSecrets(job.value) && "it names secrets") ||
          (tokenIn(job.value.env) && `its env holds ${tokenIn(job.value.env)}`) ||
          (step && `${step.where}'s env holds ${tokenIn(step.value.env)}`) ||
          "";
        if (why) {
          found.push({ workflow, job, why });
          const uses = typeof job.value.uses === "string" ? job.value.uses.trim() : "";
          const local = /^\.\/\.github\/workflows\/([^/@\s]+)$/.exec(uses);
          if (local && !called.has(local[1] ?? "")) {
            called.set(local[1] ?? "", `${workflow.name} ${job.name}`);
          }
        }
      }
    }
  }
  return found;
}

/** Variables that load code, or choose what runs, in every process of a step: never set in such a job. */
const LOADING_ENV = /^(?:NODE_OPTIONS|NODE_PATH|BASH_ENV|ENV|PATH|LD_\w*|DYLD_\w*|npm_config_\w*)$/i;

/** The keys a step of such a job may have; `working-directory` is not one, nor any key this check does not know. */
const STEP_KEYS = new Set(["id", "name", "if", "uses", "with", "run", "env", "shell", "continue-on-error", "timeout-minutes"]);

/** Any value of an input. */
const ANY = Symbol("any value");

/**
 * The actions such a job may use, by name, with the inputs each may be given (any value, or only the value given),
 * and those it must be given. checkout keeps no token on disk and checks out this repository only; setup-node fetches
 * no other Node and restores no npm cache (v7 caches npm by itself when package.json names a packageManager or
 * devEngines, unless package-manager-cache is false); download-artifact takes this run's artifacts only.
 */
const ACTIONS = {
  "actions/checkout": { inputs: { ref: ANY, "fetch-depth": ANY, "persist-credentials": false }, required: ["persist-credentials"] },
  "actions/setup-node": { inputs: { "node-version": ANY, "node-version-file": ANY, "package-manager-cache": false }, required: ["package-manager-cache"] },
  "actions/download-artifact": { inputs: { name: ANY, path: ANY }, required: [] },
};

/** The one way npm runs in such a job. */
const INSTALL = "npm ci --ignore-scripts";

/** A repository script, run by node itself, with literal arguments only: no variable, quote, substitution or glob. */
const NODE_LINE = /^node scripts\/(?:[\w-]+\/)*[\w-][\w.-]*\.mjs(?: +[\w./:=@%+,-]+)*$/;

/** A command that changes the working directory, anywhere in a script. */
const CD = /(?:^|[\n;&|({`]|\$\(|\b(?:then|do|else)\b)\s*(?:cd|pushd|popd)(?=\s|$|;)/;

/**
 * The SHA-256 of a step's `run`, in hex: what a repository pins once a person has reviewed the script.
 *
 * @param {string} run
 * @returns {string}
 */
export function scriptDigest(run) {
  return createHash("sha256").update(run).digest("hex");
}

/**
 * The names an `env` sets that load code or choose what runs.
 *
 * @param {unknown} env
 * @returns {string[]}
 */
function loadingNames(env) {
  return isRecord(env) ? Object.keys(env).filter((name) => LOADING_ENV.test(name)) : [];
}

/**
 * What a step's `uses` and `with` give against the rule.
 *
 * @param {Record<string, unknown>} step
 * @param {string[]} actions
 * @returns {string[]}
 */
function actionProblems(step, actions) {
  const uses = typeof step.uses === "string" ? step.uses.trim() : "";
  if (!/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/.test(uses) || !actions.includes(uses)) {
    return [
      `it uses ${JSON.stringify(step.uses)}, which is not on this repository's list of actions a job that can see a secret ` +
        `may use, each pinned to a commit (${actions.join(", ") || "none"}): a local or container action, and any other, ` +
        "runs code this check cannot read (actions/github-script can import a dependency; actions/cache can restore node_modules)",
    ];
  }
  const name = uses.slice(0, uses.indexOf("@"));
  const reviewed = ACTIONS[/** @type {keyof typeof ACTIONS} */ (name)];
  if (!reviewed) {
    return [`it uses ${uses}, an action whose inputs this check has not reviewed (it knows ${Object.keys(ACTIONS).join(", ")})`];
  }
  const given = step.with === undefined ? {} : step.with;
  if (!isRecord(given)) {
    return [`its with is not a mapping of ${name}'s inputs`];
  }
  /** @type {string[]} */
  const problems = [];
  for (const [input, value] of Object.entries(given)) {
    const allowed = /** @type {Record<string, unknown>} */ (reviewed.inputs)[input];
    if (allowed === undefined) {
      problems.push(
        `it gives ${name} the input ${input}, which such a job may not (it may give ${Object.keys(reviewed.inputs).join(", ")}): ` +
          "a cache, a mirror, a registry, another repository or another run's artifact brings in what no review saw",
      );
    } else if (allowed !== ANY && value !== allowed) {
      problems.push(`it gives ${name} ${input}: ${JSON.stringify(value)}, where such a job gives ${JSON.stringify(allowed)}`);
    }
  }
  for (const input of reviewed.required) {
    if (!(input in given)) {
      problems.push(`it does not give ${name} ${input}: false, which such a job must write out`);
    }
  }
  return problems;
}

/**
 * What a step's `run` gives against the rule: one sentence for an expression, one for GITHUB_ENV or GITHUB_PATH, one
 * for cd, and one for the lines no rule allows, unless the whole script is reviewed.
 *
 * @param {unknown} run
 * @param {Record<string, string>} reviewed
 * @returns {string[]}
 */
function scriptProblems(run, reviewed) {
  if (typeof run !== "string") {
    return ["its run is not text"];
  }
  /** @type {string[]} */
  const problems = [];
  if (run.includes("${{")) {
    problems.push(
      "its run holds an expression (${{ }}), which GitHub fills in before the shell starts, so the script that runs is " +
        "not the one reviewed (a build's output pasted in runs as code): pass the value through env, and name the variable",
    );
  }
  if (/GITHUB_ENV|GITHUB_PATH/.test(run)) {
    problems.push(
      "its run names GITHUB_ENV or GITHUB_PATH, through which a step sets the environment or PATH of every later step " +
        "(BASH_ENV, NODE_OPTIONS, a folder of programs)",
    );
  }
  if (CD.test(run)) {
    problems.push("its run changes directory (cd), after which node bin/... or a relative program is a package's code");
  }
  const digest = scriptDigest(run);
  if (Object.hasOwn(reviewed, digest)) {
    return problems;
  }
  const lines = run
    .replace(/\\\r?\n/g, " ")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  const refused = lines.filter((line) => line !== INSTALL && !NODE_LINE.test(line));
  if (refused.length > 0) {
    problems.push(
      `its run has ${refused.length === 1 ? "a line" : "lines"} no rule allows in a job that can see a secret ` +
        `(${refused.map((line) => JSON.stringify(line)).join(", ")}). Such a job runs only ${INSTALL} and ` +
        "node scripts/<path>.mjs with literal arguments, each on a line of its own: anything else, npm in any other form, " +
        "node with an option or a script outside scripts/, npx, pnpm, yarn, bun, corepack, a program by its path, bash " +
        "with a script, runs code no one reviewed here, or puts node_modules/.bin first, with the secret in the runner. " +
        "Run Wrangler through a repository script, as promote does. A script a person has reviewed is allowed by its " +
        `digest: sha256 ${digest}`,
    );
  }
  return problems;
}

/**
 * What a step of a job that can see a secret runs against the rule, one sentence each.
 *
 * @param {Step} step
 * @param {Required<RuleOptions>} options
 * @returns {string[]}
 */
function stepProblems(step, options) {
  const value = step.value;
  /** @type {string[]} */
  const problems = [];
  for (const key of Object.keys(value)) {
    if (key === "working-directory") {
      problems.push(`it sets working-directory: ${JSON.stringify(value[key])}, from where a relative program is a package's code`);
    } else if (!STEP_KEYS.has(key)) {
      problems.push(`it sets ${key}, which this check does not know (a step of such a job has ${[...STEP_KEYS].join(", ")})`);
    }
  }
  if (value.env !== undefined && !isRecord(value.env)) {
    problems.push("its env is not a mapping of names, so what it sets could not be read");
  }
  for (const name of loadingNames(value.env)) {
    problems.push(`its env sets ${name}, which loads code or chooses what runs in every process of the step`);
  }
  if ("shell" in value && value.shell !== "bash") {
    problems.push(`its shell is ${JSON.stringify(value.shell)}: such a job's scripts run in the runner's bash`);
  }
  if ("uses" in value && "run" in value) {
    problems.push("it has both uses and run");
  } else if ("uses" in value) {
    problems.push(...actionProblems(value, options.actions));
  } else if ("run" in value) {
    problems.push(...scriptProblems(value.run, options.reviewed));
  } else {
    problems.push("it has neither uses nor run");
  }
  return problems;
}

/**
 * What every job that can see a secret runs against the rule, in a repository's workflows, and what could not be read.
 * One sentence each, each naming where, what, and why the job can see a secret.
 *
 * @param {Workflow[]} workflows
 * @param {RuleOptions} [options]
 * @returns {string[]}
 */
export function workflowProblems(workflows, options = {}) {
  const rules = { actions: options.actions ?? [], reviewed: options.reviewed ?? {} };
  const problems = workflows.flatMap((workflow) => workflow.problems);
  for (const { workflow, job, why } of tokenJobs(workflows)) {
    const tag = ` [it can see a secret: ${why}]`;
    const where = `${workflow.name} ${job.name}`;
    /** @param {string} at @param {string} what */
    const say = (at, what) => problems.push(`${at}: ${what}${tag}`);
    if ("defaults" in workflow.value) {
      say(where, "its workflow sets defaults, which reach this job (a shell, a working directory): set them per step, or not at all");
    }
    if (workflow.value.env !== undefined && !isRecord(workflow.value.env)) {
      say(where, "its workflow's env is not a mapping of names, so what it sets could not be read");
    }
    for (const name of loadingNames(workflow.value.env)) {
      say(where, `its workflow's env sets ${name}, which loads code or chooses what runs in every step`);
    }
    for (const key of ["container", "services", "defaults"]) {
      if (key in job.value) {
        say(where, `it sets ${key}: a container or a service is an image no review saw, and defaults change every step's shell or folder`);
      }
    }
    if (job.value.env !== undefined && !isRecord(job.value.env)) {
      say(where, "its env is not a mapping of names, so what it sets could not be read");
    }
    for (const name of loadingNames(job.value.env)) {
      say(where, `its env sets ${name}, which loads code or chooses what runs in every step`);
    }
    const uses = typeof job.value.uses === "string" ? job.value.uses.trim() : "";
    if ("uses" in job.value && !/^\.\/\.github\/workflows\/[^/@\s]+$/.test(uses)) {
      say(where, `it calls ${JSON.stringify(job.value.uses)}, another repository's workflow, whose steps cannot be read here: give it no secret, or bring its steps into this repository`);
    }
    for (const step of job.steps) {
      for (const what of stepProblems(step, rules)) {
        say(step.where, what);
      }
    }
  }
  return problems;
}

/** What a release command or Wrangler is named as after a launcher, quoted or not. */
const TARGET = String.raw`["'\x60]?(?:(?:(?:@[\w.-]+\/)?wrangler|promote|rollback|prepare-release|health)(?![\w-])|scripts\/release\/)`;

/** A launcher's options before what it runs: `-y`, `--yes`, `-s`, `--package=wrangler`, `--prefix .`, `-p wrangler`, `--`. */
const FLAGS = String.raw`(?:\s+(?:--?[\w-]+(?:=\S*)?(?:\s+(?![-'"\x60])[^\s'"\x60]+)?|--))*`;

/** The launchers, up to what they run: npx, npm exec, npm run (and its aliases), node --run, pnpm, yarn, bun. */
const LAUNCHER = String.raw`(?<![\w./@$-])(?:npx|pnpx|bunx|npm${FLAGS}\s+(?:exec|x|run|run-script|rum|urn)|node${FLAGS}\s+--run(?=[\s=])|pnpm${FLAGS}(?:\s+(?:dlx|exec|run))?|yarn${FLAGS}(?:\s+(?:dlx|exec|run))?|bun${FLAGS}(?:\s+(?:x|run))?)`;

/** Wrangler or a release command through a launcher. */
const LAUNCHED = new RegExp(String.raw`${LAUNCHER}(?:=|${FLAGS}\s+)${TARGET}`, "g");

/** A shell command given to npx, or to npm's exec, with -c or --call, whatever it is. */
const CALLED = new RegExp(String.raw`(?<![\w./@$-])(?:npx|npm${FLAGS}\s+(?:exec|x))${FLAGS}\s+(?:-c|--call)(?=[\s=])`, "g");

/** Any path through a .bin folder, however its parent is written (node_modules, `$(npm root)`, node_modules/.), or one put on PATH. */
const BIN_PATH = /(?<![\w-])\.bin(?=[/:])/g;

/** Wrangler's commands, from its own help (4.167.0) and the older names it still takes. */
const WRANGLER_COMMANDS = [
  "agent-memory", "ai", "ai-search", "artifacts", "auth", "basin", "browser", "build", "cert", "check", "cloudchamber",
  "complete", "containers", "d1", "delete", "deploy", "deployments", "dev", "dispatch-namespace", "docs", "email",
  "flagship", "generate", "hyperdrive", "init", "k2", "kv", "login", "logout", "mtls-certificate", "pages", "preview",
  "publish", "pubsub", "queues", "r2", "rollback", "secret", "secrets-store", "setup", "tail", "telemetry", "triggers",
  "tunnel", "turnstile", "types", "vectorize", "versions", "vpc", "whoami", "workflows",
];

/** A bare Wrangler command, which runs whatever wrangler is on PATH: a global one, or a package's link. */
const BARE = new RegExp(String.raw`(?<![\w./@$-])wrangler\s+(?:${WRANGLER_COMMANDS.join("|")})(?![\w-])`, "g");

/** A file whose comments are its own, not what it prints or runs. */
const CODE = /\.(?:mjs|cjs|js|ts|tsx|mts|cts|jsx)$/;

/**
 * A script's text without its comments: `/* *\/` blocks, and `//` to the end of a line unless a colon, a quote or a
 * backslash is right before it (`https://`).
 *
 * @param {string} text
 */
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");

/**
 * The text read as one line: a line break, with a shell's `\` before it or a comment's `*`, `//`, `#` or `>` after
 * it, reads as a space, so a command broken over lines is read whole.
 *
 * @param {string} text
 */
const flatten = (text) => text.replace(/[ \t]*\\?\r?\n[ \t]*(?:(?:\*|\/\/|#+|>)[ \t]+)?/g, " ");

/**
 * What a text people read tells them to run against the rule: Wrangler or a release command through npx, npm exec,
 * npm run (any options before or after its subcommand, the target quoted or not), node --run, pnpm, yarn or bun; a
 * command given to npx or npm's exec with -c; any path through a `.bin` folder or one put on PATH; and a bare Wrangler
 * command. Wrangler is `node node_modules/wrangler/bin/wrangler.js`, a release command
 * `node scripts/release/<command>.mjs`, and Wrangler named in prose is "Wrangler's `<command>`". In a script's code a
 * bare Wrangler command is read outside its comments, which describe what the code reads; every other rule reads the
 * comments too. A launcher named alone (`npx`, `npm exec`) is not a command.
 *
 * @param {string} text
 * @param {string} where  The file, for messages; its extension says whether it is code.
 * @returns {string[]}
 */
export function hintProblems(text, where) {
  const flat = flatten(text);
  /** @type {string[]} */
  const problems = [];
  for (const match of flat.matchAll(LAUNCHED)) {
    problems.push(
      `${where} gives ${JSON.stringify(match[0])}: run Wrangler as node node_modules/wrangler/bin/wrangler.js and a ` +
        "release command as node scripts/release/<command>.mjs. A launcher reads npm's configuration and puts " +
        "node_modules/.bin first, where any package can take a program's name, with the credential in reach",
    );
  }
  for (const match of flat.matchAll(CALLED)) {
    problems.push(`${where} gives ${JSON.stringify(match[0])}: a command given to npx, or to npm's exec, runs with node_modules/.bin first on PATH`);
  }
  for (const match of flat.matchAll(BIN_PATH)) {
    const start = Math.max(0, (match.index ?? 0) - 24);
    const shown = flat.slice(start, (match.index ?? 0) + 24).trim();
    problems.push(
      `${where} gives a path through a .bin folder (${JSON.stringify(shown)}): any package can take a name there (one whose ` +
        "folder sorts first takes the link). Name the package's own file: node node_modules/wrangler/bin/wrangler.js",
    );
  }
  for (const match of (CODE.test(where) ? flatten(withoutComments(text)) : flat).matchAll(BARE)) {
    problems.push(
      `${where} gives the bare Wrangler command ${JSON.stringify(match[0])}, which runs whatever wrangler is on PATH: write ` +
        "node node_modules/wrangler/bin/wrangler.js, or, naming the command in prose, Wrangler's `<command>`",
    );
  }
  return problems;
}

/** The text files people read for how to work, by their names. */
const TEXT_FILE = /\.(?:md|mdx|mjs|cjs|js|ts|tsx|mts|cts|jsx|jsonc|toml|ya?ml|sh)$|(?:^|\/)\.?assetsignore$|(?:^|\/)\.npmrc$/;

/** What is not an instruction: tests and their fixtures, installed and built files, package manifests, agents' notes. */
const NOT_INSTRUCTIONS = /(?:^|\/)(?:node_modules|test|tests|__tests__|fixtures|e2e|dist|out|\.claude)\/|\.(?:test|spec)\.[a-z]+$|(?:^|\/)package(?:-lock)?\.json$/;

/**
 * The files of a repository that tell people how to work, of those it tracks (`git ls-files`): every doc (everything
 * under docs/ included), source file, script, workflow and configuration, but its tests and their fixtures, which
 * hold the forms they refuse, its package manifests (npm's scripts run their programs with npm's PATH, never with a
 * credential), and its agents' notes (.claude/).
 *
 * @param {string[]} files  Paths relative to the repository.
 * @returns {string[]}
 */
export function instructionFiles(files) {
  return files.filter((file) => TEXT_FILE.test(file) && !NOT_INSTRUCTIONS.test(file)).sort();
}
