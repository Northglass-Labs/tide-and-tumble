/**
 * The rule for a GitHub Actions job that can see a secret (the app template's ADR-007 and ADR-012): it runs only
 * `npm ci --ignore-scripts`, a repository script as `node scripts/<path>.mjs` with literal arguments, and scripts a person
 * has reviewed, pinned by their SHA-256; and the whole job is pinned too, by the digest of what the parser makes of it
 * and of its workflow's `on`, `env`, `defaults`, `permissions` and `concurrency`, so a change to any key of it (an env
 * that runs code in bash, a trigger, a checkout, a download) is a new digest a person reviews and pins again. npm and
 * npx put node_modules/.bin ahead of the runner's own programs and run package scripts, and `npm ci --ignore-scripts`
 * still links every installed package's programs there: a package shipping a `node`, `git` or `gh` program would run in
 * their place, with the secret in reach. A runner holds every secret its job names, even one named only in an
 * expression, for every step of the job.
 *
 * Workflows are read as GitHub reads them, with a YAML 1.2 parser (the `yaml` package, as GitHub's own language
 * services use), and judged by the values it gives: escapes decoded, flow mappings, quoted and complex keys read as
 * keys. Anchors, aliases, merge keys, explicit tags, keys that are not text and more than one document are refused
 * outright, and so is every character YAML readers disagree on (NEL, LS, PS: a line break to libyaml, not to yaml), a
 * byte-order mark past the start, a control character and a lone carriage return. A reader of text missed what the
 * parser reads (the review of the first round); a parser can miss what another reads (the second).
 *
 * Every action is pinned to a commit, with its full version in a comment, the same commit wherever it is used; the
 * pins leave the commit out, and CI's action-tags job checks online that each version's tag is that commit.
 *
 * Also the rule for what people are told to run (`hintProblems`): Wrangler as
 * `node node_modules/wrangler/bin/wrangler.js`, and the release commands as `node scripts/release/<command>.mjs`, never
 * through a package manager's launcher or a `.bin` folder, where another package can take the link's name.
 *
 * A copy of the app template's release module file scripts/release/lib/workflows.mjs at fe5c2c3
 * (Northglass-Labs/app-template#22, ADR-012), with its test as test/scripts/workflow-rules.test.ts. Tide & Tumble does not carry the
 * module yet; when it adopts it, the module's copy replaces this one. Change it in the template first. Its pins are in
 * .github/workflow-pins.json, which its workflow tests and `node scripts/workflow-pins.mjs` read.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isScalar, parseAllDocuments, visit } from "yaml";
import { parseJsonc } from "./jsonc.mjs";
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
 * @typedef {object} Uses
 * @property {string} value     A `uses` as parsed.
 * @property {string} comment   The comment on its line, which names the action's version; "" for none.
 *
 * @typedef {object} Workflow
 * @property {string} name    The file's name in .github/workflows/.
 * @property {Record<string, unknown>} value   The workflow as parsed; empty when it could not be read.
 * @property {Job[]} jobs
 * @property {Uses[]} uses    Every `uses` in it, with its comment.
 * @property {string[]} problems   What could not be read.
 *
 * @typedef {object} TokenJob
 * @property {Workflow} workflow
 * @property {Job} job
 * @property {string} why      What lets it see a secret.
 *
 * @typedef {object} RuleOptions
 * @property {string[]} [actions]   The actions the repository's workflows may use, by name (`owner/name`): each is
 *   pinned to a commit where it is used, which Dependabot moves and CI's tag check holds to its version. A job that can
 *   see a secret may use only those of them this module has reviewed the inputs of.
 * @property {Record<string, string>} [reviewed]   Scripts a person has reviewed: the SHA-256 (hex) of a step's whole
 *   `run`, with what it is. A changed script is a new digest, and needs a new review.
 * @property {Record<string, string>} [jobs]   Every job that can see a secret, and any other job pinned beside them
 *   (the tag check), as "<file> <job>", with its digest (`jobDigest`) as a person reviewed it.
 *
 * @typedef {object} ActionRef
 * @property {string} action    `owner/name`, or `owner/name/path` for an action in a folder of its repository.
 * @property {string} sha       The commit it is pinned to.
 * @property {string} version   The version its comment names: `vX.Y.Z`.
 */

/** Where an app keeps its pins: the actions it uses, the scripts and the jobs a person has reviewed. */
export const PINS_FILE = ".github/workflow-pins.json";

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
  /** @type {Uses[]} */
  const uses = [];
  /** @type {Workflow} */
  const unread = { name, value: {}, jobs: [], uses: [], problems };
  const stray = STRAY.exec(text);
  if (stray) {
    const before = text.slice(0, stray.index);
    const line = before.split("\n").length;
    const column = stray.index - before.lastIndexOf("\n");
    const code = (stray[0].codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0");
    refuse(
      `it holds U+${code} at line ${line}, column ${column}: a character YAML readers disagree on (NEL, LS and PS are a ` +
        "line break to one and not to another), a byte-order mark past the start, a control character or a lone " +
        "carriage return",
    );
    return unread;
  }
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
      } else if (key === "uses" && isScalar(pair.value) && typeof pair.value.value === "string") {
        uses.push({ value: pair.value.value, comment: (pair.value.comment ?? "").trim() });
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
  return { name, value, jobs, uses, problems };
}

/**
 * What YAML readers disagree on, or no workflow needs: NEL (U+0085), LS (U+2028) and PS (U+2029), a line break to
 * libyaml and PyYAML and none to yaml and js-yaml, so a comment to one is a key to another; a byte-order mark anywhere
 * but first; every other control character but tab, LF and CR; and a CR that no LF follows.
 */
// eslint-disable-next-line no-control-regex -- control characters are what it finds
const STRAY = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u2028\u2029]|\r(?!\n)|(?<!^)\uFEFF/u;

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

/**
 * Variables that load code, or choose what runs, in every process of a step: never set in such a job. bash runs a
 * command in PS4 for each line once SHELLOPTS or BASHOPTS turn xtrace on, and takes a function for any program from an
 * env named BASH_FUNC_<name>%%; HOME and XDG_* move where git, gh and npm read their settings; GIT_* runs a program of
 * git's choosing (GIT_SSH_COMMAND, GIT_EXEC_PATH); ACTIONS_* changes what the runner does.
 */
const LOADING_ENV = /^(?:NODE_OPTIONS|NODE_PATH|BASH_ENV|ENV|PATH|SHELLOPTS|BASHOPTS|PS4|HOME|XDG_\w*|GIT_\w*|ACTIONS_\w*|LD_\w*|DYLD_\w*|npm_config_\w*)$/i;

/** An env name such a job may set: upper case letters, digits and underscores, starting with a letter. */
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;

/** The keys a step of such a job may have; `working-directory` is not one, nor any key this check does not know. */
const STEP_KEYS = new Set(["id", "name", "if", "uses", "with", "run", "env", "shell", "continue-on-error", "timeout-minutes"]);

/** Any value of an input. */
const ANY = Symbol("any value");

/** This run's commit, written out: the one ref such a job may check out. */
const THIS_COMMIT = /^\$\{\{\s*github\.sha\s*\}\}$/;

/** A folder under the runner's temporary one, where a download is only data: never the workspace, never ~/.ssh. */
const UNDER_RUNNER_TEMP = /^\$\{\{\s*runner\.temp\s*\}\}\/(?:[\w-][\w.-]*\/?)+$/;

/**
 * The actions such a job may use, by name, with the inputs each may be given (any value, only the value given, or a
 * value the pattern allows), and those it must be given. checkout keeps no token on disk and checks out this run's
 * commit of this repository only (a pull request's head, beside the token, is that pull request's code); setup-node
 * fetches no other Node and restores no npm cache (v7 caches npm by itself when package.json names a packageManager or
 * devEngines, unless package-manager-cache is false); download-artifact takes this run's artifacts only, into the
 * runner's temporary folder.
 */
const ACTIONS = {
  "actions/checkout": { inputs: { ref: THIS_COMMIT, "fetch-depth": ANY, "persist-credentials": false }, required: ["persist-credentials"] },
  "actions/setup-node": { inputs: { "node-version": ANY, "node-version-file": ANY, "package-manager-cache": false }, required: ["package-manager-cache"] },
  "actions/download-artifact": { inputs: { name: ANY, path: UNDER_RUNNER_TEMP }, required: ["path"] },
};

/** An action pinned to a commit: `owner/name` (or `owner/name/path`) `@` 40 hex digits. */
const PINNED_ACTION = /^([\w.-]+\/[\w.-]+(?:\/[\w.-]+)*)@([0-9a-f]{40})$/;

/** The version a pinned action's comment names: a full one, as Dependabot writes it. */
const VERSION = /^v\d+\.\d+\.\d+$/;

/** A workflow of this repository, called as a job: no action, and no commit to pin. */
const LOCAL_WORKFLOW = /^\.\/\.github\/workflows\/[^/@\s]+$/;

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
 * What an `env` of such a job sets against the rule: a name that is not upper case letters, digits and underscores
 * (BASH_FUNC_echo%% is a function bash runs for echo), and a name that loads code or chooses what runs.
 *
 * @param {unknown} env
 * @param {string} where   "its env", "its workflow's env", for the sentence.
 * @returns {string[]}
 */
function envProblems(env, where) {
  if (env === undefined) {
    return [];
  }
  if (!isRecord(env)) {
    return [`${where} is not a mapping of names, so what it sets could not be read`];
  }
  return Object.keys(env).flatMap((name) => {
    if (!ENV_NAME.test(name)) {
      return [`${where} sets ${JSON.stringify(name)}, which is not a name of upper case letters, digits and underscores: bash takes BASH_FUNC_<name>%% for a function it runs in place of that program`];
    }
    if (LOADING_ENV.test(name)) {
      return [`${where} sets ${name}, which loads code or chooses what runs in every process (bash runs PS4 for each line under xtrace)`];
    }
    return [];
  });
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
  const pinned = PINNED_ACTION.exec(uses);
  const name = pinned?.[1] ?? "";
  const reviewed = ACTIONS[/** @type {keyof typeof ACTIONS} */ (name)];
  if (!pinned || !actions.includes(name) || !reviewed) {
    return [
      `it uses ${JSON.stringify(step.uses)}, which is not one of the actions a job that can see a secret may use, pinned ` +
        `to a commit (${Object.keys(ACTIONS).filter((action) => actions.includes(action)).join(", ") || "none"}): a local ` +
        "or container action, and any other, runs code this check cannot read (actions/github-script can import a " +
        "dependency; actions/cache can restore node_modules)",
    ];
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
    } else if (allowed instanceof RegExp ? !(typeof value === "string" && allowed.test(value)) : allowed !== ANY && value !== allowed) {
      problems.push(
        `it gives ${name} ${input}: ${JSON.stringify(value)}, where such a job gives ` +
          (allowed instanceof RegExp ? (input === "ref" ? "${{ github.sha }}, this run's commit, or none" : "a folder under ${{ runner.temp }}") : JSON.stringify(allowed)),
      );
    }
  }
  for (const input of reviewed.required) {
    if (!(input in given)) {
      const what = /** @type {Record<string, unknown>} */ (reviewed.inputs)[input];
      problems.push(`it does not give ${name} ${input}${what === false ? ": false" : ""}, which such a job must write out`);
    }
  }
  return problems;
}

/** A reviewed script that runs node, a shell on a file, eval, or a file by its path: code its digest does not cover. */
const RUNS_CODE = /(?:^|[\s;&|(`]|\$\()(?:node|nodejs|bash|sh|dash|zsh|source|eval|exec|\.)(?=\s|$)|(?:^|[\s;&|(`=]|\$\()\.{0,2}\/[\w.$-]/m;

/**
 * A script with its plain quoted text taken out: a message that names node runs nothing, while a substitution in
 * double quotes (`"$(node -e ...)"`) runs, and stays.
 *
 * @param {string} script
 */
const withoutPlainStrings = (script) => script.replace(/'[^']*'/g, "''").replace(/"(?:[^"\\`$]|\\[\s\S]|\$(?!\())*"/g, '""');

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
    if (RUNS_CODE.test(withoutPlainStrings(run.replace(/\\\r?\n/g, " ")))) {
      problems.push(
        "it is a reviewed script that runs node, a shell on a file, or a file, whose code its digest does not cover: run " +
          "a repository script on a line of its own, as node scripts/<path>.mjs with literal arguments",
      );
    }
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
 * @param {{ actions: string[], reviewed: Record<string, string> }} options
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
  problems.push(...envProblems(value.env, "its env"));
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
 * A parsed value written as JSON with its keys sorted, and each action's commit written as `<sha>`: what a job's digest
 * is taken over. Dependabot moves an action's commit; CI's tag check holds it to its version (`actionTagProblems`).
 *
 * @param {unknown} value
 * @param {string} [key]   The key the value is under.
 * @returns {string}
 */
function canonical(value, key = "") {
  if (key === "uses" && typeof value === "string") {
    return JSON.stringify(value.replace(/@[0-9a-f]{40}$/, "@<sha>"));
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonical(entry)).join(",")}]`;
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((name) => `${JSON.stringify(name)}:${canonical(value[name], name)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The keys of a workflow that reach every job: what runs it, and what each job starts with. */
const WORKFLOW_KEYS = ["on", "env", "defaults", "permissions", "concurrency"];

/**
 * The digest a repository pins for a job: the SHA-256 (hex) of the job as parsed (every key: runs-on, if, needs,
 * environment, permissions, env, defaults, container, services, concurrency, timeout-minutes, continue-on-error,
 * strategy, outputs, and every step with all its keys) and of its workflow's `on`, `env`, `defaults`, `permissions` and
 * `concurrency`, with each action's commit left out. A comment, the order of keys and a quote change nothing; any
 * value does.
 *
 * @param {Workflow} workflow
 * @param {Job} job
 * @returns {string}
 */
export function jobDigest(workflow, job) {
  const top = Object.fromEntries(WORKFLOW_KEYS.filter((key) => key in workflow.value).map((key) => [key, workflow.value[key]]));
  return createHash("sha256")
    .update(canonical({ workflow: top, job: job.value }))
    .digest("hex");
}

/**
 * The events a workflow runs on.
 *
 * @param {unknown} on
 * @returns {string[]}
 */
function eventsOf(on) {
  if (typeof on === "string") {
    return [on];
  }
  if (Array.isArray(on)) {
    return on.filter((event) => typeof event === "string");
  }
  return isRecord(on) ? Object.keys(on) : [];
}

/** Events that run a workflow with this repository's secrets for code or a run a pull request controls. */
const UNSAFE_EVENTS = ["pull_request_target", "workflow_run"];

/** Events a pull request starts a workflow on: no job of such a workflow sees a secret or declares the environment. */
const PULL_REQUEST_EVENTS = ["pull_request", ...UNSAFE_EVENTS];

/**
 * The environment every job that can see a secret runs in. Where the plan allows environments (a public repository, or
 * a private one on GitHub Pro, Team or Enterprise), its deployment branches are main only and the token is its secret,
 * so a job naming it on any other branch is refused before a runner starts: a repository secret, by contrast, is read
 * by every run on every branch, and anyone with write access can push a branch with a workflow of their own.
 */
const ENVIRONMENT = "production";

/**
 * The environment a job declares, by name, in lower case (GitHub reads environment names in any case); "" for none.
 *
 * @param {Job} job
 */
function environmentOf(job) {
  const environment = job.value.environment;
  const name = typeof environment === "string" ? environment : isRecord(environment) && typeof environment.name === "string" ? environment.name : "";
  return name.trim().toLowerCase();
}

/**
 * What a repository's actions give against the rule, in every workflow: each `uses` an action on the repository's
 * list, pinned to a commit, with its full version in the comment on its line (`# vX.Y.Z`, which Dependabot keeps), and
 * one commit and one version for an action wherever it is used. A workflow of this repository called as a job is no
 * action.
 *
 * @param {Workflow[]} workflows
 * @param {string[]} actions
 * @returns {string[]}
 */
function actionPinProblems(workflows, actions) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Map<string, Set<string>>} */
  const seen = new Map();
  for (const workflow of workflows) {
    for (const { value, comment } of workflow.uses) {
      const uses = value.trim();
      if (LOCAL_WORKFLOW.test(uses)) {
        continue;
      }
      const pinned = PINNED_ACTION.exec(uses);
      if (!pinned) {
        problems.push(`${workflow.name}: it uses ${JSON.stringify(value)}, which is not an action pinned to a commit (owner/name@<40 hex digits>): a tag or a branch moves, and a local or container action is code no pin holds`);
        continue;
      }
      const [, action = "", sha = ""] = pinned;
      if (!actions.includes(action)) {
        problems.push(`${workflow.name}: it uses ${action}, which is not on this repository's list of actions (${PINS_FILE}, "actions": ${actions.join(", ") || "none"})`);
      }
      if (!VERSION.test(comment)) {
        problems.push(`${workflow.name}: its ${action}@${sha} has ${comment ? `the comment ${JSON.stringify(`# ${comment}`)}` : "no comment"}, where it names its full version (# vX.Y.Z), which CI's tag check holds the commit to`);
        continue;
      }
      seen.set(action, (seen.get(action) ?? new Set()).add(`${sha} # ${comment}`));
    }
  }
  for (const [action, pins] of seen) {
    if (pins.size > 1) {
      problems.push(`${action} is pinned as ${[...pins].sort().join(" and as ")}: one commit and one version for an action, wherever it is used`);
    }
  }
  return problems;
}

/**
 * Every action's commit and version, once each, as the workflows pin them: what CI's tag check asks GitHub about.
 *
 * @param {Workflow[]} workflows
 * @returns {ActionRef[]}
 */
export function actionRefs(workflows) {
  /** @type {Map<string, ActionRef>} */
  const refs = new Map();
  for (const workflow of workflows) {
    for (const { value, comment } of workflow.uses) {
      const pinned = PINNED_ACTION.exec(value.trim());
      if (pinned && VERSION.test(comment)) {
        const [, action = "", sha = ""] = pinned;
        refs.set(`${action}@${sha} # ${comment}`, { action, sha, version: comment });
      }
    }
  }
  return [...refs.values()].sort((a, b) => a.action.localeCompare(b.action) || a.version.localeCompare(b.version));
}

/**
 * Whether each action's commit is its version's tag, as GitHub's API answers: the tag's ref, and an annotated tag
 * peeled to its commit. A commit of a fork shares the action repository's object store, so `owner/name@<a fork's
 * commit>` runs the fork's code under the action's name; only the tag ties the commit to what was released. Fails on a
 * commit that is not the tag's, a missing tag, and any answer or error it cannot read: it never passes a check it could
 * not make.
 *
 * @param {ActionRef[]} refs
 * @param {(path: string) => Promise<{ status: number, json?: unknown }>} api   GET on GitHub's REST API.
 * @returns {Promise<string[]>}
 */
export async function actionTagProblems(refs, api) {
  /** @type {string[]} */
  const problems = [];
  for (const { action, sha, version } of refs) {
    const [owner, repository] = action.split("/");
    const where = `${action}@${sha} # ${version}`;
    try {
      let answer = await api(`/repos/${owner}/${repository}/git/ref/tags/${encodeURIComponent(version)}`);
      if (answer.status === 404) {
        problems.push(`${where}: ${owner}/${repository} has no tag ${version}`);
        continue;
      }
      let object = isRecord(answer.json) && isRecord(answer.json.object) ? answer.json.object : null;
      for (let depth = 0; answer.status === 200 && object?.type === "tag" && depth < 5; depth += 1) {
        answer = await api(`/repos/${owner}/${repository}/git/tags/${String(object.sha)}`);
        object = isRecord(answer.json) && isRecord(answer.json.object) ? answer.json.object : null;
      }
      if (answer.status !== 200 || object === null || object.type !== "commit" || typeof object.sha !== "string") {
        problems.push(`${where}: GitHub's answer for the tag ${version} could not be read (status ${answer.status}), so the commit was not checked: the check fails closed`);
      } else if (object.sha !== sha) {
        problems.push(`${where}: the tag ${version} of ${owner}/${repository} is the commit ${object.sha}, not ${sha}; a commit of a fork runs under the action's name, so a workflow names the tag's commit`);
      }
    } catch (error) {
      problems.push(`${where}: GitHub could not be asked about the tag ${version} (${firstLine(error instanceof Error ? error.message : error)}): the check fails closed`);
    }
  }
  return problems;
}

/**
 * What every job that can see a secret runs against the rule, in a repository's workflows, and what could not be read;
 * every action's pin; and every job's pin. One sentence each, each naming where, what, and why the job is held to it.
 * A job pinned beside the jobs that can see a secret (the tag check, which holds only its own read-only token) is held
 * to the same rules as they are.
 *
 * @param {Workflow[]} workflows
 * @param {RuleOptions} [options]
 * @returns {string[]}
 */
export function workflowProblems(workflows, options = {}) {
  const rules = { actions: options.actions ?? [], reviewed: options.reviewed ?? {} };
  const pins = options.jobs ?? {};
  const problems = workflows.flatMap((workflow) => workflow.problems);
  problems.push(...actionPinProblems(workflows, rules.actions));
  for (const workflow of workflows) {
    if (texts(workflow.value).some((text) => /ACTIONS_ALLOW_UNSECURE_COMMANDS/i.test(text))) {
      problems.push(`${workflow.name}: it names ACTIONS_ALLOW_UNSECURE_COMMANDS, which lets a step's output set any later step's env and PATH`);
    }
    const started = eventsOf(workflow.value.on).filter((event) => PULL_REQUEST_EVENTS.includes(event));
    if (started.length > 0) {
      for (const job of workflow.jobs) {
        if (environmentOf(job) === ENVIRONMENT) {
          problems.push(
            `${workflow.name} ${job.name}: it declares environment: ${ENVIRONMENT} in a workflow that ${started.join(" and ")} ` +
              "starts: the environment's main-only rule would refuse it, and the token has no business in a pull request's run",
          );
        }
      }
    }
  }
  /** @type {Map<string, { workflow: Workflow, job: Job, why: string }>} */
  const held = new Map(tokenJobs(workflows).map((found) => [`${found.workflow.name} ${found.job.name}`, found]));
  for (const workflow of workflows) {
    for (const job of workflow.jobs) {
      const where = `${workflow.name} ${job.name}`;
      if (Object.hasOwn(pins, where) && !held.has(where)) {
        held.set(where, { workflow, job, why: "" });
      }
    }
  }
  for (const where of Object.keys(pins)) {
    if (!held.has(where)) {
      problems.push(`${where}: ${PINS_FILE} pins a job that is not in the workflows: remove its pin`);
    }
  }
  const unsafe = new Set();
  for (const [where, { workflow, job, why }] of held) {
    const tag = why ? ` [it can see a secret: ${why}]` : " [it is pinned beside the jobs that can see a secret]";
    /** @param {string} at @param {string} what */
    const say = (at, what) => problems.push(`${at}: ${what}${tag}`);
    const events = eventsOf(workflow.value.on).filter((event) => (why ? PULL_REQUEST_EVENTS : UNSAFE_EVENTS).includes(event));
    if (events.length > 0 && !unsafe.has(workflow.name)) {
      unsafe.add(workflow.name);
      say(
        where,
        `its workflow runs on ${events.join(" and ")}, which a pull request starts (pull_request_target and workflow_run ` +
          "with this repository's secrets, for code or a run the pull request controls): run such a job on push, " +
          "schedule or workflow_dispatch only, and never in CI or the merge job",
      );
    }
    if (why && environmentOf(job) !== ENVIRONMENT) {
      say(
        where,
        `it declares ${environmentOf(job) ? `environment: ${environmentOf(job)}` : "no environment"}, where a job that can see a secret ` +
          `declares environment: ${ENVIRONMENT}: the token is that environment's secret, and its deployment branches are main ` +
          "only, so a run on any other branch is refused before a runner starts (where the plan allows environments)",
      );
    }
    if ("defaults" in workflow.value) {
      say(where, "its workflow sets defaults, which reach this job (a shell, a working directory): set them per step, or not at all");
    }
    for (const what of envProblems(workflow.value.env, "its workflow's env")) {
      say(where, what);
    }
    for (const key of ["container", "services", "defaults"]) {
      if (key in job.value) {
        say(where, `it sets ${key}: a container or a service is an image no review saw, and defaults change every step's shell or folder`);
      }
    }
    for (const what of envProblems(job.value.env, "its env")) {
      say(where, what);
    }
    const uses = typeof job.value.uses === "string" ? job.value.uses.trim() : "";
    if ("uses" in job.value && !LOCAL_WORKFLOW.test(uses)) {
      say(where, `it calls ${JSON.stringify(job.value.uses)}, another repository's workflow, whose steps cannot be read here: give it no secret, or bring its steps into this repository`);
    }
    for (const step of job.steps) {
      for (const what of stepProblems(step, rules)) {
        say(step.where, what);
      }
    }
    const digest = jobDigest(workflow, job);
    const pinned = pins[where];
    if (pinned === undefined) {
      say(
        where,
        `it is not pinned. A job that can see a secret is reviewed whole, then pinned in ${PINS_FILE} ("jobs") by its ` +
          `digest, now ${digest}: node scripts/workflow-pins.mjs --print prints every pin once no rule is broken`,
      );
    } else if (pinned !== digest) {
      say(
        where,
        `it has changed since it was pinned (pinned ${pinned}, now ${digest}). A job that can see a secret is reviewed ` +
          "whole, every key of it and of its steps, and its workflow's on, env, defaults, permissions and concurrency: " +
          `review the change, then pin it again in ${PINS_FILE} ("jobs"), a change the owner approves ` +
          "(node scripts/workflow-pins.mjs --print prints every pin once no rule is broken)",
      );
    }
  }
  return problems;
}

/**
 * The pins of every job held to the rules, as the workflows now stand, for a person to review and pin: none at all
 * while any rule is broken, whose problems are given instead. A re-pin can bless a change a person reviewed, never one
 * the rules refuse.
 *
 * @param {Workflow[]} workflows
 * @param {RuleOptions} [options]
 * @returns {{ problems: string[], jobs: Record<string, string> }}
 */
export function printablePins(workflows, options = {}) {
  /** @type {Record<string, string>} */
  const jobs = {};
  for (const { workflow, job } of tokenJobs(workflows)) {
    jobs[`${workflow.name} ${job.name}`] = jobDigest(workflow, job);
  }
  for (const workflow of workflows) {
    for (const job of workflow.jobs) {
      const where = `${workflow.name} ${job.name}`;
      if (Object.hasOwn(options.jobs ?? {}, where)) {
        jobs[where] = jobDigest(workflow, job);
      }
    }
  }
  const sorted = Object.fromEntries(Object.entries(jobs).sort(([a], [b]) => a.localeCompare(b)));
  const problems = workflowProblems(workflows, { ...options, jobs: sorted });
  return problems.length > 0 ? { problems, jobs: {} } : { problems: [], jobs: sorted };
}

/**
 * A repository's pins (`PINS_FILE`): its actions (`"actions": ["owner/name", ...]`), its reviewed scripts
 * (`"reviewed": { "<sha256>": "what it does" }`) and its jobs (`"jobs": [{ "job": "<file> <job>", "digest": "<sha256>" }]`,
 * a list, so that no line pairs a job's name with a digest the way a secret scanner reads a credential). A file that is
 * missing, or a part not of that shape, gives none, so every check that needs one fails.
 *
 * @param {string} root
 * @returns {Required<RuleOptions>}
 */
export function readPins(root) {
  const path = join(root, PINS_FILE);
  const read = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  const reviewed = isRecord(read.reviewed) ? Object.fromEntries(Object.entries(read.reviewed).filter((entry) => typeof entry[1] === "string")) : {};
  /** @type {Record<string, string>} */
  const jobs = {};
  for (const entry of Array.isArray(read.jobs) ? read.jobs : []) {
    if (isRecord(entry) && typeof entry.job === "string" && typeof entry.digest === "string") {
      jobs[entry.job] = entry.digest;
    }
  }
  return {
    actions: Array.isArray(read.actions) ? read.actions.filter((/** @type {unknown} */ action) => typeof action === "string") : [],
    reviewed: /** @type {Record<string, string>} */ (reviewed),
    jobs,
  };
}

/**
 * What a Wrangler configuration gives that runs code where Wrangler runs: a `build` (its command runs before every
 * deploy and versions upload, in the job that holds the token), at the top or in an environment. JSON with comments,
 * or TOML, read as each is written.
 *
 * @param {string} file
 * @param {string} text
 * @returns {string[]}
 */
export function wranglerConfigProblems(file, text) {
  const say = () => [`${file} sets build, whose command Wrangler runs before every deploy and versions upload, in the job that holds the token: build in the build job, never in Wrangler`];
  if (/\.toml$/.test(file)) {
    const keys = text
      .split(/\r?\n/)
      .map((line) => line.replace(/#.*$/, "").trim())
      .filter(Boolean);
    return keys.some((line) => /^\[\s*(?:env\.[^.\]]+\.)?build\s*(?:[.\]])/.test(line) || /^(?:env\.[^.=]+\.)?build\s*[.=]/.test(line)) ? say() : [];
  }
  /** @type {unknown} */
  let config;
  try {
    config = parseJsonc(text);
  } catch (error) {
    return [`${file} could not be read (${firstLine(error instanceof Error ? error.message : error)}), so what it runs could not be judged`];
  }
  const record = isRecord(config) ? config : {};
  const environments = isRecord(record.env) ? Object.values(record.env) : [];
  return "build" in record || environments.some((entry) => isRecord(entry) && "build" in entry) ? say() : [];
}

/** An npm script's name that says it releases, deploys or checks a release. */
const RELEASE_SCRIPT = /(?:^|[:_-])(?:deploy|promote|rollback|release|health|upload)(?:$|[:_-])/;

/**
 * What a package.json's scripts give against the rule: a script whose name says it deploys, promotes, rolls back,
 * releases, checks health or uploads runs `node scripts/<path>.mjs` with literal arguments, as the docs say to run it
 * (never Wrangler or a shell through npm, which puts node_modules/.bin first), and has no pre or post hook beside it.
 *
 * @param {string} file
 * @param {string} text
 * @returns {string[]}
 */
export function packageScriptProblems(file, text) {
  /** @type {unknown} */
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch (error) {
    return [`${file} could not be read (${firstLine(error instanceof Error ? error.message : error)})`];
  }
  const scripts = isRecord(manifest) && isRecord(manifest.scripts) ? manifest.scripts : {};
  /** @type {string[]} */
  const problems = [];
  for (const [name, command] of Object.entries(scripts)) {
    if (!RELEASE_SCRIPT.test(name)) {
      continue;
    }
    if (typeof command !== "string" || !NODE_LINE.test(command.trim())) {
      problems.push(`${file}'s script ${name} runs ${JSON.stringify(command)}: a script that releases, deploys or checks one runs node scripts/<path>.mjs with literal arguments, or is not an npm script at all`);
    }
    for (const hook of [`pre${name}`, `post${name}`]) {
      if (hook in scripts) {
        problems.push(`${file} has the script ${hook}, which npm runs around ${name}: remove it`);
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

/** What is not an instruction: tests and their fixtures, installed and built files, package manifests. */
const NOT_INSTRUCTIONS = /(?:^|\/)(?:node_modules|test|tests|__tests__|fixtures|e2e|dist|out)\/|\.(?:test|spec)\.[a-z]+$|(?:^|\/)package(?:-lock)?\.json$/;

/** A dated record under docs/ (a plan, a spec, a maintenance log: YYYY-MM-DD-*): history, kept as it was written. */
const DATED_RECORD = /(?:^|\/)docs\/(?:[^/]+\/)*\d{4}-\d{2}-\d{2}-[^/]*$/;

/**
 * The files of a repository that tell people how to work, of those it tracks (`git ls-files`): every doc, source file,
 * script, workflow, configuration and agents' note (.claude/, the progress record among them), but its tests and their
 * fixtures, which hold the forms they refuse, its package manifests (their release scripts are held by
 * `packageScriptProblems`), and its dated records under docs/ (YYYY-MM-DD-*), which say what was done then, as it was.
 *
 * @param {string[]} files  Paths relative to the repository.
 * @returns {string[]}
 */
export function instructionFiles(files) {
  return files.filter((file) => TEXT_FILE.test(file) && !NOT_INSTRUCTIONS.test(file) && !DATED_RECORD.test(file)).sort();
}
