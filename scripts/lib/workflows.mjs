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
 * pins leave the commit out, and CI's action-tags job checks online that each version's tag is that commit. The pins
 * set each action's minimum version, below which a pin fails offline (a downgrade to a release with a known flaw passes
 * the tag check, since its tag is its commit), and the action-tags job fails on any advisory GitHub's database has for
 * a pinned version. A job that can see a secret runs only on a push to main, a schedule or workflow_dispatch, and no
 * workflow a pull request starts, nor one it calls, names the token or declares the environment.
 *
 * Also the rule for what people are told to run (`hintProblems`): Wrangler as
 * `node node_modules/wrangler/bin/wrangler.js`, and the release commands as `node scripts/release/<command>.mjs`, never
 * through a package manager's launcher or a `.bin` folder, where another package can take the link's name.
 *
 * A copy of the app template's release module file scripts/release/lib/workflows.mjs at 71c05b2 (its ADR-012), with
 * its test as test/scripts/workflow-rules.test.ts. This repository does not carry the module yet; when it adopts it,
 * the module's copy replaces this one. Change it in the template first. Its pins are in
 * .github/workflow-pins.json, which its workflow tests and `node scripts/workflow-pins.mjs` read.
 */
import { execFileSync } from "node:child_process";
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
 * @typedef {object} PrivilegedJob
 * @property {Workflow} workflow
 * @property {Job} job
 * @property {string} why      What makes it privileged: "it can see a secret: ..." or "its token can write: ...".
 * @property {boolean} secret  Whether it can see a secret (then held to every rule of such a job), or only writes.
 *
 * @typedef {object} RuleOptions
 * @property {string[]} [actions]   The actions the repository's workflows may use, by name (`owner/name`): each is
 *   pinned to a commit where it is used, which Dependabot moves and CI's tag check holds to its version. A job that can
 *   see a secret may use only those of them this module has reviewed the inputs of.
 * @property {Record<string, string>} [minimums]   Each action's minimum version (`vX.Y.Z`): a pin below it fails, and
 *   so does an action used with none. Dependabot's bumps upward pass; raising one is a deliberate edit of the pins.
 * @property {unknown} [acceptedAdvisories]   Advisories the owner has accepted for an action until a date, for an
 *   advisory with no fixed version: a list of `{ advisory, action, approved, expires, why }`, the expiry 30 days at
 *   most after the owner's approval (`acceptedAdvisoryProblems`), never for malware. Empty by default; as written in
 *   the pins, so that anything but a list fails.
 * @property {string} [today]   The day the accepted list is judged on (YYYY-MM-DD); today's UTC date when not given.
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
 * The jobs that can see a secret, in every workflow: a job that declares an environment (whose secrets reach it), any of
 * whose values names `secrets` in any way (`secrets.X`, `secrets['X']`, `toJSON(secrets)`, `secrets: inherit`, an
 * escape the parser decodes), whose `env` or a step's holds a token, every job of a workflow whose own keys do (its
 * `env`, a `workflow_call` that takes secrets), and every job of a workflow in this repository that such a job calls.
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
          ("environment" in job.value && "it declares an environment, whose secrets reach it") ||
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

/** A job's or a workflow's permissions written nowhere: the repository's default, which could be write. */
const UNDECLARED = Symbol("no permissions");

/**
 * Whether a token with these permissions can write: undeclared (the repository's default could be write), `write-all`,
 * any scope at `write`, and anything else but `read-all` or a mapping whose every level is exactly `read` or `none` (a
 * bare `permissions:`, another case, another form), which fails closed.
 *
 * @param {unknown} permissions
 */
function canWrite(permissions) {
  if (permissions === UNDECLARED || permissions === null || permissions === undefined) {
    return true;
  }
  if (typeof permissions === "string") {
    return permissions !== "read-all";
  }
  if (isRecord(permissions)) {
    return Object.values(permissions).some((level) => level !== "read" && level !== "none");
  }
  return true;
}

/**
 * The permissions a job's token has: its own, written on the job, else its workflow's, else none written.
 *
 * @param {Workflow} workflow
 * @param {Job} job
 */
const permissionsOf = (workflow, job) =>
  "permissions" in job.value ? job.value.permissions : "permissions" in workflow.value ? workflow.value.permissions : UNDECLARED;

/**
 * Every privileged job, with why: one that can see a secret (`tokenJobs`, held to every rule of such a job), and one
 * whose own token can write, by its job's permissions, else its workflow's, else the repository's default, which could
 * write (held to its pin, whole). A job's token is a credential too: the merge job's merges, labels and starts Deploy.
 *
 * @param {Workflow[]} workflows
 * @returns {PrivilegedJob[]}
 */
export function privilegedJobs(workflows) {
  const seeing = new Map(tokenJobs(workflows).map(({ workflow, job, why }) => [`${workflow.name} ${job.name}`, why]));
  /** @type {PrivilegedJob[]} */
  const found = [];
  for (const workflow of workflows) {
    for (const job of workflow.jobs) {
      const why = seeing.get(`${workflow.name} ${job.name}`);
      const permissions = permissionsOf(workflow, job);
      if (why !== undefined) {
        found.push({ workflow, job, why: `it can see a secret: ${why}`, secret: true });
      } else if (canWrite(permissions)) {
        const said =
          permissions === UNDECLARED
            ? "no permissions are written for it, so it has the repository's default, which could write"
            : `its permissions are ${JSON.stringify(permissions)}`;
        found.push({ workflow, job, why: `its token can write: ${said}`, secret: false });
      }
    }
  }
  return found;
}

/** The one job that may write: the merge job, by its workflow's name and its own, both. */
const MERGE_JOB = { workflow: "ci.yml", job: "merge-dependabot" };

/** The levels a scope may have where it is written out. */
const LEVELS = ["read", "write", "none"];

/**
 * What the workflows' token permissions give against the rule: every workflow declares permissions that read at most
 * (`read-all`, or a mapping whose every level is `read` or `none`; one written nowhere is the repository's default,
 * which could write), every job that declares its own reads at most, and only ci.yml's merge-dependabot, matched by
 * both names, writes, with its scopes written out, each `read`, `write` or `none` (never `write-all`).
 *
 * @param {Workflow[]} workflows
 * @returns {string[]}
 */
export function permissionProblems(workflows) {
  /** @type {string[]} */
  const problems = [];
  for (const workflow of workflows) {
    if (!("permissions" in workflow.value) || canWrite(workflow.value.permissions)) {
      problems.push(
        `${workflow.name}: ${"permissions" in workflow.value ? `its permissions are ${JSON.stringify(workflow.value.permissions)}` : "it declares no permissions, so every job has the repository's default, which could write"}: ` +
          "a workflow declares permissions that read at most (read or none, or read-all), and only ci.yml's merge-dependabot writes",
      );
    }
    for (const job of workflow.jobs) {
      if (!("permissions" in job.value)) {
        continue;
      }
      const permissions = job.value.permissions;
      const where = `${workflow.name} ${job.name}`;
      if (workflow.name === MERGE_JOB.workflow && job.name === MERGE_JOB.job) {
        if (!isRecord(permissions) || Object.values(permissions).some((level) => !LEVELS.includes(/** @type {string} */ (level)))) {
          problems.push(`${where}: its permissions are ${JSON.stringify(permissions)}: the merge job writes its scopes out, each read, write or none, never write-all`);
        }
      } else if (canWrite(permissions)) {
        problems.push(
          `${where}: its permissions are ${JSON.stringify(permissions)}: a job's permissions read at most (read or none, or read-all); ` +
            "only ci.yml's merge-dependabot writes",
        );
      }
    }
  }
  return problems;
}

/**
 * Variables that load code, or choose what runs, in every process of a step: never set in such a job. bash runs a
 * command in PS4 for each line once SHELLOPTS or BASHOPTS turn xtrace on, and takes a function for any program from an
 * env named BASH_FUNC_<name>%%; HOME and XDG_* move where git, gh and npm read their settings; GIT_* runs a program of
 * git's choosing (GIT_SSH_COMMAND, GIT_EXEC_PATH); ACTIONS_* changes what the runner does.
 */
const LOADING_ENV = /^(?:NODE_OPTIONS|NODE_PATH|BASH_ENV|ENV|PATH|SHELLOPTS|BASHOPTS|PS4|HOME|XDG_\w*|GIT_\w*|ACTIONS_\w*|LD_\w*|DYLD_\w*|npm_config_\w*)$/i;

/**
 * Variables that send a job's requests through another host, or make it trust another certificate: a proxy reads every
 * request the token is sent with (Wrangler's, gh's, git's, curl's), and a certificate of its own lets it read TLS too.
 * Never set in such a job, in any case (a lower case name is refused anyway, as not upper case).
 */
const TRUST_ENV = /^(?:HTTPS?_PROXY|ALL_PROXY|NO_PROXY|NODE_USE_ENV_PROXY|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|SSL_CERT_FILE|SSL_CERT_DIR|CURL_CA_BUNDLE|REQUESTS_CA_BUNDLE|GIT_SSL_CAINFO|GIT_SSL_NO_VERIFY)$/i;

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

/**
 * An action's identity: its owner, repository and path, in lower case (round 9, the round-8 bypass review). GitHub runs
 * an action whatever the case of its owner and repository, so `Actions/Checkout` is actions/checkout: the pins' list,
 * their minimums and the rule of one commit for an action hold it by this.
 *
 * @param {unknown} action owner/repository[/path]
 * @returns {string}
 */
export const actionIdentity = (action) => String(action).toLowerCase();

/**
 * What is wrong with how an action is named, as a phrase, or "": each part of its name is a name (an empty, `.` or `..`
 * part names the same action another way: `actions/checkout/.` is actions/checkout), and its owner and repository are
 * in lower case. GitHub runs an action whatever their case, but its advisory database matches a name only as the
 * advisory was filed: `tj-actions/changed-files@45.0.7` finds GHSA-mrrh-fwg8-r2c3, and `TJ-Actions/Changed-Files@45.0.7`
 * finds nothing.
 *
 * @param {string} action
 * @returns {string}
 */
function actionNameProblem(action) {
  const parts = action.split("/");
  if (parts.length < 2 || parts.some((part) => part === "" || part === "." || part === "..")) {
    return `${JSON.stringify(action)} has an empty, . or .. part, which names an action another way: write each part out`;
  }
  const repository = parts.slice(0, 2).join("/");
  if (repository !== repository.toLowerCase()) {
    return (
      `${JSON.stringify(action)} is not in lower case: GitHub runs an action whatever the case of its owner and ` +
      `repository, but its advisory database finds an advisory only as it was filed, so write it ${repository.toLowerCase()}`
    );
  }
  return "";
}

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
    if (TRUST_ENV.test(name)) {
      return [`${where} sets ${name}, which sends the job's requests, the token's among them, through another host or makes it trust another certificate`];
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

/**
 * The only events a workflow here may run on. Any other fails until the rules, and their tests, are extended for it:
 * each new kind of trigger is a new way for someone else's input to start a run.
 */
const ALLOWED_EVENTS = ["pull_request", "push", "schedule", "workflow_dispatch"];

/** Events a pull request starts a workflow on: no job of such a workflow sees a secret or declares the environment. */
const PULL_REQUEST_EVENTS = ["pull_request", ...UNSAFE_EVENTS];

/**
 * The events a workflow with a job that can see a secret may run on: a push to the default branch, a schedule (which
 * runs on it), and workflow_dispatch, which only those with write access start. Any other is refused: issue_comment,
 * for one, lets anyone who can comment start a run on main's ref, which an environment that deploys from main allows.
 */
const TOKEN_EVENTS = ["push", "schedule", "workflow_dispatch"];

/** The default branch, which every repository this module serves calls main. */
const DEFAULT_BRANCH = "main";

/**
 * What a workflow's triggers give against the rule for a job that can see a secret, past the events a pull request
 * starts (said apart): any other event but a push to main, a schedule and workflow_dispatch; and a push to any branch
 * but main, to a tag, or to every branch.
 *
 * @param {unknown} on
 * @returns {string[]}
 */
function tokenTriggerProblems(on) {
  const events = eventsOf(on);
  /** @type {string[]} */
  const problems = [];
  const others = events.filter((event) => !TOKEN_EVENTS.includes(event) && !PULL_REQUEST_EVENTS.includes(event));
  if (others.length > 0) {
    problems.push(
      `its workflow runs on ${others.join(" and ")}: a job that can see a secret runs only on a push to ${DEFAULT_BRANCH}, ` +
        "schedule or workflow_dispatch (issue_comment, for one, lets anyone who can comment start a run on main's ref, " +
        "which an environment that deploys from main allows)",
    );
  }
  if (events.includes("push")) {
    const push = isRecord(on) ? on.push : undefined;
    const branches = isRecord(push) ? push.branches : undefined;
    const list = typeof branches === "string" ? [branches] : Array.isArray(branches) ? branches : [];
    const wider = isRecord(push) ? ["tags", "branches-ignore", "tags-ignore"].filter((key) => key in push) : [];
    if (list.length !== 1 || list[0] !== DEFAULT_BRANCH || wider.length > 0) {
      problems.push(
        `its workflow runs on a push ${list.length > 0 ? `to ${list.map((branch) => JSON.stringify(branch)).join(", ")}` : "to any branch"}` +
          `${wider.length > 0 ? ` with ${wider.join(" and ")}` : ""}: a job that can see a secret runs on a push to ` +
          `${DEFAULT_BRANCH} alone (push: branches: [${DEFAULT_BRANCH}], no tags)`,
      );
    }
  }
  return problems;
}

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
 * A full version's parts, as numbers: `v8.0.10` is [8, 0, 10].
 *
 * @param {string} version   `vX.Y.Z`.
 */
const versionParts = (version) => version.slice(1).split(".").map(Number);

/**
 * Whether a version is below another, part by part, as numbers (v8.0.9 is below v8.0.10).
 *
 * @param {string} version
 * @param {string} minimum
 */
function isBelow(version, minimum) {
  const [a, b] = [versionParts(version), versionParts(minimum)];
  const index = a.findIndex((part, at) => part !== b[at]);
  return index !== -1 && (a[index] ?? 0) < (b[index] ?? 0);
}

/**
 * The workflows a pull request starts (`pull_request`, `pull_request_target`, `workflow_run`), and every workflow of this
 * repository a job of one calls with `uses: ./.github/workflows/<file>`, however deep, each with how a pull request
 * reaches it ("pull_request starts", or "ci.yml call calls, and pull_request starts") and whether it is called.
 *
 * @param {Workflow[]} workflows
 * @returns {Map<string, { how: string, called: boolean }>}
 */
function pullRequestReach(workflows) {
  /** @type {Map<string, { how: string, called: boolean }>} */
  const reach = new Map();
  for (const workflow of workflows) {
    const started = eventsOf(workflow.value.on).filter((event) => PULL_REQUEST_EVENTS.includes(event));
    if (started.length > 0) {
      reach.set(workflow.name, { how: `${started.join(" and ")} starts`, called: false });
    }
  }
  let size = -1;
  while (size !== reach.size) {
    size = reach.size;
    for (const workflow of workflows) {
      const caller = reach.get(workflow.name);
      if (caller === undefined) {
        continue;
      }
      for (const job of workflow.jobs) {
        const uses = typeof job.value.uses === "string" ? job.value.uses.trim() : "";
        const called = /^\.\/\.github\/workflows\/([^/@\s]+)$/.exec(uses)?.[1];
        if (called !== undefined && !reach.has(called)) {
          reach.set(called, { how: `${workflow.name} ${job.name} calls, and ${caller.how}`, called: true });
        }
      }
    }
  }
  return reach;
}

/**
 * The minimum that holds for an action, of those the pins give it: none for none, the first that is not a full version
 * (which the check refuses), else the highest, so that a second one cannot lower it.
 *
 * @param {string[]} given
 * @returns {string | undefined}
 */
function floorOf(given) {
  const odd = given.find((floor) => !VERSION.test(floor));
  if (odd !== undefined) {
    return odd;
  }
  return given.reduce((/** @type {string | undefined} */ high, floor) => (high === undefined || isBelow(high, floor) ? floor : high), undefined);
}

/**
 * What a repository's actions give against the rule, in every workflow: each `uses` an action on the repository's
 * list, pinned to a commit, with its full version in the comment on its line (`# vX.Y.Z`, which Dependabot keeps), at
 * or above the minimum version the pins set for it, and one commit and one version for an action wherever it is used.
 * A workflow of this repository called as a job is no action.
 *
 * @param {Workflow[]} workflows
 * @param {string[]} actions
 * @param {Record<string, string>} minimums
 * @returns {string[]}
 */
function actionPinProblems(workflows, actions, minimums) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Map<string, Set<string>>} */
  const seen = new Map();
  const listed = new Set(actions.map(actionIdentity));
  // Each action's minimums, by its identity: two for one action, in any case, are refused, and the higher holds.
  /** @type {Map<string, string[]>} */
  const floors = new Map();
  for (const [action, minimum] of Object.entries(minimums)) {
    floors.set(actionIdentity(action), [...(floors.get(actionIdentity(action)) ?? []), minimum]);
  }
  for (const [identity, given] of floors) {
    if (given.length > 1) {
      problems.push(`${identity} has ${given.length} minimums in ${PINS_FILE} (${given.join(", ")}): one action, in any case, has one`);
    }
  }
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
      const named = actionNameProblem(action);
      if (named) {
        problems.push(`${workflow.name}: it uses ${named}`);
      }
      const identity = actionIdentity(action);
      if (!listed.has(identity)) {
        problems.push(`${workflow.name}: it uses ${action}, which is not on this repository's list of actions (${PINS_FILE}, "actions": ${actions.join(", ") || "none"})`);
      }
      if (!VERSION.test(comment)) {
        problems.push(`${workflow.name}: its ${action}@${sha} has ${comment ? `the comment ${JSON.stringify(`# ${comment}`)}` : "no comment"}, where it names its full version (# vX.Y.Z), which CI's tag check holds the commit to`);
        continue;
      }
      const minimum = floorOf(floors.get(identity) ?? []);
      if (minimum === undefined || !VERSION.test(minimum)) {
        problems.push(
          `${workflow.name}: ${action} has ${minimum === undefined ? "no minimum version" : `the minimum ${JSON.stringify(minimum)}, not a full version (vX.Y.Z),`} ` +
            `in ${PINS_FILE}: each action has one, at or below the version pinned now, and a pin below it fails`,
        );
      } else if (isBelow(comment, minimum)) {
        problems.push(
          `${workflow.name}: its ${action}@${sha} # ${comment} is below the minimum version ${minimum} that ${PINS_FILE} ` +
            "sets for it: a downgrade, which the job's pin and the tag check pass (the commit is written <sha> in a pin, and " +
            "an old version's tag is its commit), brings back what later versions fixed. Pin the action at or above it; " +
            "lowering the minimum is a deliberate edit of the pins, never a way to make this pass",
        );
      }
      seen.set(identity, (seen.get(identity) ?? new Set()).add(`${sha} # ${comment}`));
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

/** How many times in all one request to GitHub's API is made, at most. */
const API_ATTEMPTS = 4;

/** The longest wait between two tries, whatever Retry-After or a rate limit's reset says. */
const API_MAX_WAIT_MS = 60_000;

/**
 * The time every request of one run of the online checks shares, tries and waits together (`retrying`): past it, no
 * request is made and no wait begun. With one request's timeout past it at most, a run is over by 6.5 min, inside the
 * action-tags job's 10 min (ci.yml): the job's timeout is never what ends it.
 */
export const GITHUB_API_BUDGET_MS = 6 * 60_000;

/** The longest one request to GitHub's API may take, and never more than the budget has left. */
export const GITHUB_API_TIMEOUT_MS = 30_000;

/**
 * @typedef {object} ApiAnswer
 * @property {number} status
 * @property {unknown} [json]
 * @property {string | null} [retryAfter]           The Retry-After header.
 * @property {string | null} [rateLimitRemaining]   The x-ratelimit-remaining header.
 * @property {string | null} [rateLimitReset]       The x-ratelimit-reset header: when the limit resets, in seconds since 1970.
 */

/**
 * A length of time as the reasons give it: "6 min", or "45 s".
 *
 * @param {number} ms
 */
const span = (ms) => (ms % 60_000 === 0 ? `${ms / 60_000} min` : `${Math.round(ms / 1000)} s`);

/**
 * What Retry-After asks, in ms: seconds, or an HTTP date. 0 for a value that is neither, or not in the future.
 *
 * @param {string | null | undefined} value
 * @param {number} now
 */
function retryAfterMs(value, now) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "") {
    return 0;
  }
  const seconds = Number(text);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(text) - now;
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/**
 * Why an answer is asked again, and how long to wait first; null when it is passed on as it is. Asked again: a rate
 * limit, the primary one (a 403 or 429 with x-ratelimit-remaining 0) or another (a 429, or a 403 that carries
 * Retry-After: GitHub's secondary limit), and a server error (5xx). The wait is the backoff (1 s, 2 s, 4 s by the try)
 * at least, longer when Retry-After asks it or the primary limit resets later, and a minute at most; a reset further
 * away than that is not waited for (an infinite wait).
 *
 * @param {ApiAnswer} answer
 * @param {number} attempt   The try that gave it, from 1.
 * @param {number} now
 * @returns {{ reason: string, wait: number } | null}
 */
function retryOf(answer, attempt, now) {
  const backoff = 1000 * 2 ** (attempt - 1);
  const remaining = typeof answer.rateLimitRemaining === "string" ? answer.rateLimitRemaining.trim() : "";
  if ((answer.status === 403 || answer.status === 429) && remaining === "0") {
    const text = typeof answer.rateLimitReset === "string" ? answer.rateLimitReset.trim() : "";
    const reset = /^\d+$/.test(text) ? Number(text) * 1000 : Number.NaN;
    const at = Number.isFinite(reset) ? `, resets at ${new Date(reset).toISOString().replace(/\.\d{3}Z$/, "Z")}` : "";
    const until = Number.isFinite(reset) ? reset - now + 1000 : 0;
    return {
      reason: `rate limited (${answer.status}, x-ratelimit-remaining 0${at})`,
      wait: until > API_MAX_WAIT_MS ? Number.POSITIVE_INFINITY : Math.max(backoff, until),
    };
  }
  const secondary = answer.status === 403 && typeof answer.retryAfter === "string" && answer.retryAfter.trim() !== "";
  if (answer.status !== 429 && !secondary && answer.status < 500) {
    return null;
  }
  return {
    reason: answer.status >= 500 ? `server error (${answer.status})` : `rate limited (${answer.status})`,
    wait: Math.min(Math.max(backoff, retryAfterMs(answer.retryAfter, now)), API_MAX_WAIT_MS),
  };
}

/**
 * GitHub's REST API through `api`, each request asked again on a rate limit, a server error or a network error
 * (`retryOf`), four tries at most, every request made through it sharing one budget (`GITHUB_API_BUDGET_MS`, from the
 * first): a wait that would end past it is not begun, no request is made once it is spent, and no request is given
 * more time than it has left. Every other answer is passed on as it is. Giving up, it throws an error that names what
 * GitHub last answered ("rate limited (429), gave up after 6 min", "server error (502), gave up after 4 tries", a
 * primary limit with its reset time), and each check fails closed on it.
 *
 * @param {(path: string, options: { timeoutMs: number }) => Promise<ApiAnswer>} api
 * @param {{ attempts?: number, budgetMs?: number, now?: () => number, sleep?: (ms: number) => Promise<unknown> }} [options]
 * @returns {(path: string) => Promise<ApiAnswer>}
 */
export function retrying(api, options = {}) {
  const attempts = options.attempts ?? API_ATTEMPTS;
  const budgetMs = options.budgetMs ?? GITHUB_API_BUDGET_MS;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  /** @type {number | undefined} */
  let deadline;
  /** What GitHub last answered that was asked again: the reason a request gives up once the budget is spent. */
  let last = "no answer in time";
  return async (path) => {
    deadline ??= now() + budgetMs;
    for (let attempt = 1; ; attempt += 1) {
      const left = deadline - now();
      if (left <= 0) {
        throw new Error(`${last}, gave up after ${span(budgetMs)}`);
      }
      /** @type {{ reason: string, wait: number } | null} */
      let retry;
      try {
        const answer = await api(path, { timeoutMs: Math.min(GITHUB_API_TIMEOUT_MS, left) });
        retry = retryOf(answer, attempt, now());
        if (retry === null) {
          return answer;
        }
      } catch (error) {
        retry = { reason: `network error (${firstLine(error instanceof Error ? error.message : error)})`, wait: 1000 * 2 ** (attempt - 1) };
      }
      last = retry.reason;
      if (attempt >= attempts) {
        throw new Error(`${retry.reason}, gave up after ${attempts} tries`);
      }
      if (retry.wait === Number.POSITIVE_INFINITY) {
        throw new Error(`${retry.reason}, gave up: the reset is more than ${span(API_MAX_WAIT_MS)} away`);
      }
      if (now() + retry.wait >= deadline) {
        throw new Error(`${retry.reason}, gave up after ${span(budgetMs)}`);
      }
      await sleep(retry.wait);
    }
  };
}

/**
 * One GET on GitHub's REST API, with the token when one is given: its answer, with the headers that say when to ask
 * again (Retry-After, and the primary rate limit's x-ratelimit-remaining and x-ratelimit-reset). A redirect is refused,
 * never followed.
 *
 * @param {string} path
 * @param {string | undefined} token
 * @param {{ timeoutMs: number }} options
 * @returns {Promise<ApiAnswer>}
 */
async function fetchFromGitHub(path, token, options) {
  /** @type {Record<string, string>} */
  const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "workflow-pins" };
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  const response = await fetch(`https://api.github.com${path}`, { headers, redirect: "error", signal: AbortSignal.timeout(options.timeoutMs) });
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

/**
 * GET on GitHub's REST API, once, with the job's token when one is set (GH_TOKEN). A token GitHub refuses (a 401, or a
 * 403 that is no rate limit: no x-ratelimit-remaining 0, no Retry-After) is not needed for the public data the checks
 * read, an action's tags and GitHub's advisories, so such a request is asked once more without it, and its answer is
 * judged by the same rules: a missing tag or an advisory still fails. A rate limit is passed on as it is, for
 * `retrying` to wait out. CI's own token was refused for another organization's public tags in a public app's and a
 * private app's first runs, though GitHub answers anyone without one.
 *
 * @param {string} path
 * @param {{ timeoutMs?: number, token?: string, fetchOnce?: (path: string, token: string | undefined, options: { timeoutMs: number }) => Promise<ApiAnswer> }} [options]
 * @returns {Promise<ApiAnswer>}
 */
export async function githubApiOnce(path, options = {}) {
  const token = (options.token ?? process.env.GH_TOKEN) || undefined;
  const fetchOnce = options.fetchOnce ?? fetchFromGitHub;
  const timing = { timeoutMs: options.timeoutMs ?? GITHUB_API_TIMEOUT_MS };
  const answer = await fetchOnce(path, token, timing);
  const remaining = typeof answer.rateLimitRemaining === "string" ? answer.rateLimitRemaining.trim() : "";
  const retryAfter = typeof answer.retryAfter === "string" ? answer.retryAfter.trim() : "";
  const refused = (answer.status === 401 || answer.status === 403) && remaining !== "0" && retryAfter === "";
  return token !== undefined && refused ? fetchOnce(path, undefined, timing) : answer;
}

/** A GitHub advisory's id. */
const GHSA = /^GHSA(?:-[23456789cfghjmpqrvwx]{4}){3}$/;

/** A date, as the pins write one. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The longest an accepted advisory stays accepted, from the owner's approval. */
const ACCEPTED_DAYS = 30;

/**
 * A date written YYYY-MM-DD, as days since 1970, or NaN when it is no such date (2026-02-30 is not).
 *
 * @param {unknown} value
 */
function dayNumber(value) {
  if (typeof value !== "string" || !DAY.test(value)) {
    return Number.NaN;
  }
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time / 86_400_000 : Number.NaN;
}

/** Today's date, UTC, as the pins write one. */
const todayUtc = () => new Date().toISOString().slice(0, 10);

/** A reason that says the advisory is malware, which no entry may accept. */
const MALWARE = /\bmalware\b/i;

/**
 * What is wrong with one accepted entry, but its expiry; "" when nothing is.
 *
 * @param {unknown} entry
 * @param {string[]} actions
 * @param {number} today   As days since 1970.
 */
function entryProblem(entry, actions, today) {
  if (!isRecord(entry)) {
    return "is not a mapping of advisory, action, approved, expires and why";
  }
  const keys = Object.keys(entry).filter((key) => !["advisory", "action", "approved", "expires", "why"].includes(key));
  const approved = dayNumber(entry.approved);
  const expires = dayNumber(entry.expires);
  return !(typeof entry.advisory === "string" && GHSA.test(entry.advisory))
    ? "names no GitHub advisory (GHSA-xxxx-xxxx-xxxx)"
    : typeof entry.action !== "string" || !actions.includes(entry.action)
      ? "names an action not on this repository's list"
      : Number.isNaN(approved) || Number.isNaN(expires)
        ? "has no owner's approval date and expiry, each a date written YYYY-MM-DD"
        : expires <= approved || expires - approved > ACCEPTED_DAYS
          ? `expires ${String(entry.expires)}, where an acceptance lasts ${ACCEPTED_DAYS} days at most from the owner's approval (${String(entry.approved)})`
          : approved > today
            ? `is approved for ${String(entry.approved)}, a date still to come`
            : typeof entry.why !== "string" || entry.why.trim() === ""
              ? "gives no reason (why)"
              : MALWARE.test(entry.why)
                ? "is for malware, by its reason: no entry covers malware, as the pinned commit itself is hostile; pin another commit"
                : keys.length > 0
                  ? `has ${keys.join(", ")}, which no one reviewed`
                  : "";
}

/**
 * Where an entry is, and what it names.
 *
 * @param {number} index
 * @param {unknown} entry
 */
const entryName = (index, entry) =>
  `${PINS_FILE} acceptedAdvisories[${index}]${isRecord(entry) ? ` (${String(entry.advisory)} for ${String(entry.action)})` : ""}`;

/**
 * What the pins' accepted advisories give against the rule, offline (`verify`). The list is a list (one entry written
 * alone is not), and each entry `{ advisory, action, approved, expires, why }` and nothing else: a GHSA id, an action
 * on the repository's list, the date the owner approved it (not after today), an expiry after it and 30 days at most
 * after it (exactly 30 is valid), and a reason, which may not say the advisory is malware. An advisory with no fixed
 * version would otherwise fail every run of the tag check, and with it every merge job; an entry lets one pass, from
 * its approval day through its expiry day (UTC). An entry that breaks a rule fails here and accepts nothing online. One
 * past its expiry is no failure here but a warning (`acceptedAdvisoryWarnings`): it accepts nothing online, where the
 * advisory fails the tag check again.
 *
 * @param {unknown} entries
 * @param {{ actions: string[], today?: string }} options
 * @returns {string[]}
 */
export function acceptedAdvisoryProblems(entries, options) {
  if (!Array.isArray(entries)) {
    return [`${PINS_FILE} acceptedAdvisories is not a list: write [] for none, or a list of { advisory, action, approved, expires, why }`];
  }
  const today = dayNumber(options.today ?? todayUtc());
  return entries.flatMap((entry, index) => {
    const what = entryProblem(entry, options.actions, today);
    return what ? [`${entryName(index, entry)} ${what}`] : [];
  });
}

/**
 * The accepted entries past their expiry day (UTC) that keep every other rule: a loud warning in `verify`, never a
 * failure there. Such an entry accepts nothing: online the advisory fails the tag check again. Whoever sees the warning
 * removes the entry, which needs no approval; accepting it again is the owner's, with new dates.
 *
 * @param {unknown} entries
 * @param {{ actions: string[], today?: string }} options
 * @returns {string[]}
 */
export function acceptedAdvisoryWarnings(entries, options) {
  if (!Array.isArray(entries)) {
    return [];
  }
  const today = dayNumber(options.today ?? todayUtc());
  return entries.flatMap((entry, index) =>
    isRecord(entry) && entryProblem(entry, options.actions, today) === "" && dayNumber(entry.expires) < today
      ? [
          `${entryName(index, entry)} expired on ${String(entry.expires)} and accepts nothing: remove it, or the owner ` +
            "approves it again with new dates",
        ]
      : [],
  );
}

/**
 * The accepted entries that accept today (UTC): those that keep every rule, from their approval day through their
 * expiry day.
 *
 * @param {unknown} entries
 * @param {string} [today]
 * @returns {{ advisory: string, action: string, expires: string }[]}
 */
export function acceptingEntries(entries, today = todayUtc()) {
  const day = dayNumber(today);
  return (Array.isArray(entries) ? entries : [])
    .filter((entry) => isRecord(entry) && entryProblem(entry, [String(entry.action)], day) === "" && dayNumber(entry.expires) >= day)
    .map((entry) => {
      const { advisory, action, expires } = /** @type {Record<string, unknown>} */ (entry);
      return { advisory: String(advisory), action: String(action), expires: String(expires) };
    });
}

/** The kinds of advisory GitHub's database keeps; a request asks for one kind, reviewed when it names none. */
const ADVISORY_TYPES = ["reviewed", "malware", "unreviewed"];

/**
 * Whether any advisory in GitHub's database affects each action's pinned version, as its global advisories API answers
 * (GET /advisories, `ecosystem=actions`, `affects=owner/name@X.Y.Z`, one request for each kind of advisory). Any
 * advisory not withdrawn fails it, with what it is and the first version that fixed it; so does any answer or error it
 * cannot read: it never passes a check it could not make. Online, in CI's action-tags job.
 *
 * The database matches `affects` as the advisory was filed, case and all (`tj-actions/changed-files@45.0.7` finds
 * GHSA-mrrh-fwg8-r2c3, `TJ-Actions/Changed-Files@45.0.7` nothing), so each version is asked about under two names, once
 * each: the lower-cased one the workflows write, and GitHub's own for the repository (`full_name`, from GET
 * /repos/{owner}/{repo}), and an advisory found under both is named once (round 9). A repository whose own name cannot
 * be read fails the check.
 *
 * An advisory the pins' accepted list accepts for that action (`acceptingEntries`) passes, from the entry's approval
 * day through its expiry day; never a malware advisory, whose pinned commit is itself hostile: the list is not
 * consulted for one, whether the answer is to the question for malware or the advisory's own `type` says so.
 *
 * @param {ActionRef[]} refs
 * @param {(path: string) => Promise<{ status: number, json?: unknown }>} api   GET on GitHub's REST API.
 * @param {{ accepted?: unknown, today?: string }} [options]
 * @returns {Promise<string[]>}
 */
export async function actionAdvisoryProblems(refs, api, options = {}) {
  /** @type {Set<string>} "<advisory> <action>" for each entry that accepts today */
  const accepted = new Set(acceptingEntries(options.accepted ?? [], options.today).map(({ advisory, action }) => `${advisory} ${action}`));
  /** @type {string[]} */
  const problems = [];
  /** @type {Map<string, { name: string } | { failure: string }>} GitHub's own name for each repository, asked once */
  const own = new Map();
  for (const { action, sha, version } of refs) {
    const where = `${action}@${sha} # ${version}`;
    // The database names an action by its repository; an action in a folder of one shares its advisories.
    const repository = action.split("/").slice(0, 2).join("/");
    if (!own.has(repository)) {
      try {
        const answer = await api(`/repos/${repository}`);
        own.set(
          repository,
          answer.status === 200 && isRecord(answer.json) && typeof answer.json.full_name === "string" && answer.json.full_name !== ""
            ? { name: answer.json.full_name }
            : { failure: `status ${answer.status}` },
        );
      } catch (error) {
        own.set(repository, { failure: firstLine(error instanceof Error ? error.message : error) });
      }
    }
    const named = own.get(repository) ?? { failure: "not asked" };
    if ("failure" in named) {
      problems.push(
        `${where}: GitHub's own name for ${repository} could not be read (${named.failure}), so its advisories filed under ` +
          "that name were not asked about: the check fails closed",
      );
    }
    const names = [...new Set([repository.toLowerCase(), ...("name" in named ? [named.name] : [])])];
    /** @type {Set<string>} the advisories this version has been failed for, by id */
    const reported = new Set();
    for (const name of names) {
      const pinned = `${name}@${version.replace(/^v/, "")}`;
      for (const type of ADVISORY_TYPES) {
        const path = `/advisories?ecosystem=actions&affects=${encodeURIComponent(pinned)}&type=${type}&per_page=100`;
        try {
          const answer = await api(path);
          if (answer.status !== 200 || !Array.isArray(answer.json) || !answer.json.every(isRecord)) {
            problems.push(`${where}: GitHub's advisory database could not be read for ${pinned} (${type}, status ${answer.status}): the check fails closed`);
            continue;
          }
          for (const advisory of answer.json.filter((entry) => entry.withdrawn_at === null || entry.withdrawn_at === undefined)) {
            const id = String(advisory.ghsa_id);
            // Malware by the kind asked for, or by the advisory's own kind, whatever was asked.
            if (type === "malware" || advisory.type === "malware") {
              if (!reported.has(id)) {
                reported.add(id);
                problems.push(
                  `${where}: GitHub's advisory database has ${id} (${String(advisory.severity)}, malware) for ` +
                    `${pinned}: ${firstLine(advisory.summary)}. The pinned commit itself is hostile: pin another commit. An accepted ` +
                    `entry never covers malware: ${PINS_FILE}'s acceptedAdvisories is not consulted for it`,
                );
              }
              continue;
            }
            if (accepted.has(`${id} ${action}`) || reported.has(id)) {
              continue;
            }
            reported.add(id);
            const fixed = (Array.isArray(advisory.vulnerabilities) ? advisory.vulnerabilities : [])
              .filter(isRecord)
              .map((vulnerability) => vulnerability.first_patched_version)
              .filter((patched) => typeof patched === "string");
            problems.push(
              `${where}: GitHub's advisory database has ${id} (${String(advisory.severity)}, ${type}) for ` +
                `${pinned}: ${firstLine(advisory.summary)}. Pin a version it does not affect` +
                `${fixed.length > 0 ? ` (first fixed in ${fixed.join(", ")})` : ""}, and raise the minimum in ${PINS_FILE}`,
            );
          }
        } catch (error) {
          problems.push(`${where}: GitHub's advisory database could not be asked about ${pinned} (${type}: ${firstLine(error instanceof Error ? error.message : error)}): the check fails closed`);
        }
      }
    }
  }
  return problems;
}

/**
 * The steps CI runs the command check as (round 13): the module's check by node itself, and the copies' own script.
 * The check runs `commandProblems`, which no job that changes how it runs may be trusted to have run.
 */
const COMMAND_CHECK_RUNS = Object.freeze(["node scripts/release/manifest.mjs --check", "node scripts/check-commands.mjs"]);

/** The install that comes before it, as every workflow writes it. */
const INSTALL_RUN = "npm ci --ignore-scripts";

/**
 * What changes how ci.yml's command check runs, in each of its jobs with that step (round 13; round 12 pinned the
 * step in the copies' own tests, which looked at the job's keys and at the steps' `uses:`): a workflow's `env` or
 * `defaults` (a `defaults.run.shell`, `NODE_OPTIONS`), the job's, a `run:` step between the install and the check (one
 * that appends to `$GITHUB_ENV`), and a key on the check's own step but its name. Only ci.yml is read: the jobs of the
 * others that hold a secret, or write, are pinned whole.
 *
 * @param {Workflow[]} workflows
 * @returns {string[]}
 */
function commandCheckProblems(workflows) {
  /** @type {string[]} */
  const problems = [];
  for (const workflow of workflows.filter((each) => each.name === "ci.yml")) {
    for (const job of workflow.jobs) {
      const at = job.steps.findIndex((step) => COMMAND_CHECK_RUNS.includes(step.run.trim()));
      if (at === -1) {
        continue;
      }
      const where = `ci.yml job ${job.name}`;
      const why = "it changes how the command check runs (a shell, NODE_OPTIONS, a variable the check reads)";
      for (const key of ["env", "defaults"]) {
        if (key in workflow.value) {
          problems.push(`${where}: the command check's workflow, ci.yml sets ${key}, and ${why}: set it per step, in a step that is not the check, or not at all`);
        }
        if (key in job.value) {
          problems.push(`${where}: the command check's job ${job.name} sets ${key}, and ${why}: set it per step, in a step that is not the check, or not at all`);
        }
      }
      const install = job.steps.findIndex((step) => step.run.trim() === INSTALL_RUN);
      const between = install === -1 || install > at ? [] : job.steps.slice(install + 1, at).filter((step) => step.run !== "");
      for (const step of between) {
        problems.push(
          `${step.where}: job ${job.name} runs a step between the install and the command check, and it can change how the check runs ` +
            "(echo to $GITHUB_ENV or $GITHUB_PATH, a file the check reads): put it after the check",
        );
      }
      const extra = Object.keys(job.steps[at]?.value ?? {}).filter((key) => key !== "run" && key !== "name");
      if (extra.length > 0) {
        problems.push(
          `${job.steps[at]?.where}: job ${job.name}'s command check step has ${extra.join(", ")}, where it is a name and its run alone: an if, env, shell, ` +
            "working-directory or continue-on-error makes it skip, pass or read what it should not",
        );
      }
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
  problems.push(...actionPinProblems(workflows, rules.actions, options.minimums ?? {}));
  problems.push(...acceptedAdvisoryProblems(options.acceptedAdvisories === undefined ? [] : options.acceptedAdvisories, { actions: rules.actions, today: options.today }));
  const found = tokenJobs(workflows);
  problems.push(...permissionProblems(workflows));
  problems.push(...commandCheckProblems(workflows));
  for (const workflow of workflows) {
    if (texts(workflow.value).some((text) => /ACTIONS_ALLOW_UNSECURE_COMMANDS/i.test(text))) {
      problems.push(`${workflow.name}: it names ACTIONS_ALLOW_UNSECURE_COMMANDS, which lets a step's output set any later step's env and PATH`);
    }
    const others = eventsOf(workflow.value.on).filter((event) => !ALLOWED_EVENTS.includes(event));
    if (others.length > 0) {
      problems.push(
        `${workflow.name}: ${others.join(" and ")} ${others.length > 1 ? "start" : "starts"} it, where the rules know only ` +
          `${ALLOWED_EVENTS.slice(0, -1).join(", ")} and ${ALLOWED_EVENTS.at(-1)}: extend them, with their tests, before a workflow runs on another`,
      );
    }
  }
  // The workflows a pull request starts, and every workflow of this repository one of them calls, however deep: none
  // declares the environment, none of a called one's jobs can see a secret, and none calls another repository's.
  const seeing = new Set(found.map(({ workflow, job }) => `${workflow.name} ${job.name}`));
  for (const [name, { how, called }] of pullRequestReach(workflows)) {
    const workflow = workflows.find((candidate) => candidate.name === name);
    for (const job of workflow?.jobs ?? []) {
      const where = `${name} ${job.name}`;
      if (environmentOf(job) === ENVIRONMENT) {
        problems.push(
          `${where}: it declares environment: ${ENVIRONMENT} in a workflow that ${how}: the environment's main-only rule ` +
            "would refuse it, and the token has no business in a pull request's run",
        );
      }
      if (called && seeing.has(where)) {
        problems.push(`${where}: it can see a secret, in a workflow that ${how}: the token has no business in a pull request's run`);
      }
      const uses = typeof job.value.uses === "string" ? job.value.uses.trim() : "";
      if ("uses" in job.value && !LOCAL_WORKFLOW.test(uses)) {
        problems.push(
          `${where}: it calls ${JSON.stringify(job.value.uses)}, another repository's workflow, from a workflow that ${how}: its ` +
            "jobs cannot be read here, and one could declare the environment or take a secret",
        );
      }
    }
  }
  /** @type {Map<string, { workflow: Workflow, job: Job, why: string }>} */
  const held = new Map(found.map((entry) => [`${entry.workflow.name} ${entry.job.name}`, entry]));
  // A job whose token can write, and sees no secret (the merge job), is held to its pin, whole; not to the rules of what
  // a job that can see a secret runs.
  const writing = new Map(
    privilegedJobs(workflows)
      .filter((entry) => !entry.secret)
      .map((entry) => [`${entry.workflow.name} ${entry.job.name}`, entry]),
  );
  for (const workflow of workflows) {
    for (const job of workflow.jobs) {
      const where = `${workflow.name} ${job.name}`;
      if (Object.hasOwn(pins, where) && !held.has(where) && !writing.has(where)) {
        held.set(where, { workflow, job, why: "" });
      }
    }
  }
  for (const where of Object.keys(pins)) {
    if (!held.has(where) && !writing.has(where)) {
      problems.push(`${where}: ${PINS_FILE} pins a job that is not in the workflows: remove its pin`);
    }
  }
  for (const [where, { workflow, job, why }] of writing) {
    const digest = jobDigest(workflow, job);
    const pinned = Object.hasOwn(pins, where) ? pins[where] : undefined;
    if (pinned === undefined) {
      problems.push(
        `${where}: ${why}, and it is not pinned. A job whose token can write is reviewed whole, then pinned in ${PINS_FILE} ` +
          `("jobs") by its digest, now ${digest}: node scripts/workflow-pins.mjs --print prints every pin once no rule is broken`,
      );
    } else if (pinned !== digest) {
      problems.push(
        `${where}: it has changed since it was pinned (pinned ${pinned}, now ${digest}), and ${why}. Review the whole job, every ` +
          "key of it and of its steps, and its workflow's on, env, defaults, permissions and concurrency, then pin it again in " +
          `${PINS_FILE} ("jobs"), a change the owner approves (node scripts/workflow-pins.mjs --print)`,
      );
    }
  }
  const unsafe = new Set();
  const triggered = new Set();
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
    if (why && !triggered.has(workflow.name)) {
      triggered.add(workflow.name);
      for (const what of tokenTriggerProblems(workflow.value.on)) {
        say(where, what);
      }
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
    const pinned = Object.hasOwn(pins, where) ? pins[where] : undefined;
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
  for (const { workflow, job } of privilegedJobs(workflows)) {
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
 * Every own key named `__proto__`, anywhere in a parsed JSON value: assigned to a plain object, such a name sets its
 * prototype instead of a value, and the entry is gone.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function hasProtoKey(value) {
  if (Array.isArray(value)) {
    return value.some(hasProtoKey);
  }
  return isRecord(value) && Object.keys(value).some((key) => key === "__proto__" || hasProtoKey(value[key]));
}

/**
 * What the pins file's text gives against the rule, whatever its content: it is exactly `JSON.stringify(pins, null, 2)`
 * and a newline (a key written twice, only the last of which JSON keeps, always breaks that, and so does any other
 * layout); no key and no job or action is named `__proto__`; and `jobs` is a list of exactly `{ job, digest }`, the
 * digest a SHA-256 in hex, with no job twice.
 *
 * @param {string} text
 * @param {unknown} read   The text, parsed.
 * @returns {string[]}
 */
export function pinsFileProblems(text, read) {
  /** @type {string[]} */
  const problems = [];
  if (text !== `${JSON.stringify(read, null, 2)}\n`) {
    problems.push(
      "it is not written as JSON.stringify(pins, null, 2) and a newline would write it: a key written twice (JSON keeps only " +
        "the last), or another layout; write it so",
    );
  }
  const record = isRecord(read) ? read : {};
  const names = [
    ...(Array.isArray(record.jobs) ? record.jobs : []).map((entry) => (isRecord(entry) ? entry.job : undefined)),
    ...(Array.isArray(record.actions) ? record.actions : []).map((entry) => (isRecord(entry) ? entry.action : entry)),
  ];
  if (hasProtoKey(read) || names.includes("__proto__")) {
    problems.push("it names __proto__, which sets an object's prototype rather than a value: a job or a pin so named would vanish");
  }
  if (record.jobs !== undefined && !Array.isArray(record.jobs)) {
    problems.push('"jobs" is not a list of { job, digest }');
  }
  // The pins are read into a map, so a later entry for the same action could lower its minimum (the correctness review);
  // and an action is the same in any case (round 9): each is listed once, written as its lower-cased name.
  const listed = (Array.isArray(record.actions) ? record.actions : []).map((entry) => (isRecord(entry) ? entry.action : entry));
  /** @type {Map<string, unknown[]>} */
  const byIdentity = new Map();
  for (const action of listed) {
    byIdentity.set(actionIdentity(action), [...(byIdentity.get(actionIdentity(action)) ?? []), action]);
    if (typeof action === "string") {
      const named = actionNameProblem(action);
      if (named) {
        problems.push(`the action ${named}`);
      } else if (action !== actionIdentity(action)) {
        problems.push(`the action ${JSON.stringify(action)} is not written in lower case, as its identity is: write ${actionIdentity(action)}`);
      }
    }
  }
  for (const [identity, names] of byIdentity) {
    if (names.length > 1) {
      problems.push(`${identity} is listed ${names.length} times in actions (${names.map((name) => JSON.stringify(name)).join(", ")}): a later entry could lower its minimum`);
    }
  }
  /** @type {Set<unknown>} */
  const seen = new Set();
  for (const entry of Array.isArray(record.jobs) ? record.jobs : []) {
    const keys = isRecord(entry) ? Object.keys(entry).sort().join(",") : "";
    if (keys !== "digest,job" || !isRecord(entry) || typeof entry.job !== "string" || typeof entry.digest !== "string" || !/^[0-9a-f]{64}$/.test(entry.digest)) {
      problems.push(`a job is not { job, digest }, the job as "<file> <job>" and its digest a SHA-256 in hex: ${JSON.stringify(entry)}`);
    } else if (seen.has(entry.job)) {
      problems.push(`${entry.job} is pinned twice`);
    } else {
      seen.add(entry.job);
    }
  }
  return problems;
}

/**
 * A repository's pins (`PINS_FILE`): its actions, each with its minimum version
 * (`"actions": [{ "action": "owner/name", "minimum": "vX.Y.Z" }, ...]`; one named alone has none, which fails it), its
 * reviewed scripts (`"reviewed": { "<sha256>": "what it does" }`) and its jobs
 * (`"jobs": [{ "job": "<file> <job>", "digest": "<sha256>" }]`, a list, so that no line pairs a job's name with a digest
 * the way a secret scanner reads a credential), and the advisories the owner has accepted for a while
 * (`"acceptedAdvisories": [{ "advisory", "action", "approved", "expires", "why" }]`, none by default;
 * `acceptedAdvisoryProblems`). A file that is missing gives none, so every check that needs one fails; the accepted
 * list is read as written, so that one that is not a list fails. The file itself is read strictly, and any of these
 * throws (`pinsFileProblems`): a layout other than `JSON.stringify(pins, null, 2)` and a newline (which a key written
 * twice, only the last of which JSON keeps, always breaks), a key named `__proto__`, a job entry that is not exactly
 * `{ job, digest }`, or a job pinned twice: an entry skipped or overwritten would unpin a job without a word; and an
 * action listed twice, whose later entry could lower its minimum.
 *
 * @param {string} root
 * @returns {Required<Omit<RuleOptions, "today">>}
 */
export function readPins(root) {
  const path = join(root, PINS_FILE);
  const text = existsSync(path) ? readFileSync(path, "utf8") : "{}\n";
  const read = JSON.parse(text);
  const wrong = existsSync(path) ? pinsFileProblems(text, read) : [];
  if (wrong.length > 0) {
    throw new Error(`${PINS_FILE}: ${wrong.join("; ")}`);
  }
  const reviewed = isRecord(read.reviewed) ? Object.fromEntries(Object.entries(read.reviewed).filter((entry) => typeof entry[1] === "string")) : {};
  /** @type {Record<string, string>} */
  const jobs = {};
  for (const entry of Array.isArray(read.jobs) ? read.jobs : []) {
    if (isRecord(entry) && typeof entry.job === "string" && typeof entry.digest === "string") {
      jobs[entry.job] = entry.digest;
    }
  }
  /** @type {string[]} */
  const actions = [];
  /** @type {Record<string, string>} */
  const minimums = {};
  for (const entry of Array.isArray(read.actions) ? read.actions : []) {
    if (typeof entry === "string") {
      actions.push(entry);
    } else if (isRecord(entry) && typeof entry.action === "string") {
      actions.push(entry.action);
      if (typeof entry.minimum === "string") {
        minimums[entry.action] = entry.minimum;
      }
    }
  }
  // As written: none when it is not there, and anything but a list fails the rule (`acceptedAdvisoryProblems`).
  const acceptedAdvisories = read.acceptedAdvisories === undefined ? [] : read.acceptedAdvisories;
  return { actions, minimums, reviewed: /** @type {Record<string, string>} */ (reviewed), jobs, acceptedAdvisories };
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

/** A word of an exact Wrangler command: what stands for a name, a file or a folder in an entry of the list. */
const WORD = {
  "<name>": /^[A-Za-z_][A-Za-z0-9_-]*$/,
  "<config>": /^wrangler(?:\.[\w-]+)?\.(?:jsonc?|toml)$/,
  "<argument>": /^[A-Za-z0-9_@%+=:,./-]+$/,
};

/**
 * The Wrangler commands a package script may run, each an exact list of words, the whole script and nothing else: local
 * development (dev) and types, with any arguments (`...`); D1's migrations applied to the local database, `--local` a
 * bare flag; and the dry-run build a private app's game server uses. Nothing else, and no other spelling: `--dry-run=false`
 * and `--no-local` are other words, and Wrangler's program by any path (node_modules/wrangler/..., wrangler-dist/cli.js)
 * is not `wrangler`.
 */
const WRANGLER_SCRIPTS = [
  ["wrangler", "dev", "..."],
  ["wrangler", "types", "..."],
  ["wrangler", "d1", "migrations", "apply", "<name>", "--local"],
  ["wrangler", "d1", "migrations", "apply", "<name>", "--local", "--config", "<config>"],
  ["wrangler", "deploy", "--config", "wrangler.toml", "--dry-run", "--outdir", "dist"],
];

/**
 * Whether a script's words are exactly one entry of the list.
 *
 * @param {string[]} words
 */
function isListedWranglerScript(words) {
  return WRANGLER_SCRIPTS.some((entry) => {
    const rest = entry.at(-1) === "...";
    const fixed = rest ? entry.slice(0, -1) : entry;
    if (rest ? words.length < fixed.length : words.length !== fixed.length) {
      return false;
    }
    const matches = fixed.every((part, at) => {
      const word = words[at] ?? "";
      const pattern = WORD[/** @type {keyof typeof WORD} */ (part)];
      return pattern ? pattern.test(word) : word === part;
    });
    return matches && words.slice(fixed.length).every((word) => WORD["<argument>"].test(word));
  });
}

/** Characters a shell reads as more than a word: a variable, an escape, a substitution, quotes, a second command. */
const SHELL_TEXT = /[$\\`'"!;&|<>(){}[\]*?~#\n\r]|\beval\b/;

/**
 * What a script gives against the rule for Wrangler: a script that names Wrangler in any form, in any case (`wrangler`,
 * a path through node_modules/wrangler or wrangler-dist, `\wrangler`, a variable or eval that holds it) is exactly one
 * command of `WRANGLER_SCRIPTS`, with none of a shell's own text in it; and in a package that names Wrangler anywhere,
 * its dependencies included, no script holds `$`, a backslash, a backtick or eval, with which it could build a command
 * this check never reads (npm puts package.json's config into the environment as npm_package_config_*).
 *
 * @param {string} command
 * @param {boolean} wranglerPackage   Whether the package names Wrangler anywhere.
 * @returns {string[]} One sentence's end for each.
 */
function wranglerScriptProblems(command, wranglerPackage) {
  const names = /wrangler/i.test(command);
  if (names) {
    const words = command.trim().split(/\s+/);
    if (SHELL_TEXT.test(command) || !isListedWranglerScript(words)) {
      return [
        "names Wrangler, and is not exactly one command of the list, with no variable, escape, quote, substitution " +
          "or second command: Wrangler's `dev` or `types` with any arguments, Wrangler's `d1 migrations apply <name> " +
          "--local` (and `--config <config>`), and the dry-run build, Wrangler's `deploy --config wrangler.toml " +
          "--dry-run --outdir dist`. A release runs only as node scripts/release/<file>.mjs, by hand or from " +
          "deploy.yml, never from an npm script",
      ];
    }
    return [];
  }
  if (wranglerPackage && /[$\\`]|\beval\b/.test(command)) {
    return [
      "holds $, a backslash, a backtick or eval, in a package that names Wrangler: with them a script builds a command " +
        "no check reads (package.json's config reaches it as npm_package_config_*)",
    ];
  }
  return [];
}

/**
 * What a package.json's scripts give against the rule: a script whose name says it deploys, promotes, rolls back,
 * releases, checks health or uploads runs `node scripts/<path>.mjs` with literal arguments, as the docs say to run it
 * (never Wrangler or a shell through npm, which puts node_modules/.bin first), and has no pre or post hook beside it;
 * and every script, under any name, a hook's included, that names Wrangler is exactly one command of an explicit list
 * (`wranglerScriptProblems`). The literal `node scripts/release/<file>.mjs` form is how a release runs.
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
  const wranglerPackage = /wrangler/i.test(text);
  /** @type {string[]} */
  const problems = [];
  for (const [name, command] of Object.entries(scripts)) {
    if (typeof command !== "string") {
      problems.push(`${file}'s script ${name} is not text`);
    } else {
      for (const what of wranglerScriptProblems(command, wranglerPackage)) {
        problems.push(`${file}'s script ${name} ${what} (${JSON.stringify(command)})`);
      }
    }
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

/** A dated record under docs/ (a plan, a spec, a maintenance log: YYYY-MM-DD-*): history, kept as it was written. */
const DATED_RECORD = /(?:^|\/)docs\/(?:[^/]+\/)*\d{4}-\d{2}-\d{2}-[^/]*$/;

/** A file in a binary format, by its name: an image, a font, audio or video, an archive, a database, compiled code. */
const BINARY_FILE =
  /\.(?:png|jpe?g|gif|webp|avif|ico|icns|bmp|tiff?|heic|psd|woff2?|ttf|otf|eot|mp3|m4a|aac|wav|ogg|oga|opus|flac|mp4|m4v|mov|webm|avi|zip|gz|tgz|bz2|xz|zst|7z|tar|jar|jsdos|wasm|pdf|sqlite3?|db|bin|exe|dll|so|dylib|o|a|class|pyc)$/i;

/**
 * What is not an instruction, by an explicit list: tests and their fixtures, which hold the forms they refuse; installed
 * and built files; the package manifests, whose scripts `packageScriptProblems` holds, and the lockfile, which is data;
 * dated records, which `datedAdditionProblems` reads on a pull request; and files in a binary format.
 */
const NOT_INSTRUCTIONS = [
  /(?:^|\/)(?:node_modules|test|tests|__tests__|fixtures|e2e|dist|out)\//,
  /\.(?:test|spec)\.[a-z]+$/,
  /(?:^|\/)package(?:-lock)?\.json$/,
  DATED_RECORD,
  BINARY_FILE,
];

/** Folders whose every file is an agent's or an editor's instruction, whatever its name: never left out. */
const AGENT_FOLDER = /(?:^|\/)\.(?:claude|cursor|vscode|devcontainer|agents|codex|gemini)\//;

/**
 * Files named for instructions to people or agents, in any case: read wherever they sit but under fixtures/. An agent's
 * file with a part between its name and `.md` is one too: Codex reads AGENTS.override.md before AGENTS.md in each
 * folder, and Claude Code reads CLAUDE.local.md.
 */
const INSTRUCTION_NAME = /(?:^|\/)(?:(?:AGENTS|CLAUDE|GEMINI)(?:\.[^/]+)?\.md|README[^/]*|SKILL\.md|[^/]+\.instructions\.md|[^/]+\.prompt\.md)$/i;

/** A test's fixtures: the forms its tests refuse, held as data. */
const FIXTURES = /(?:^|\/)fixtures\//;

/**
 * The files of a repository that tell people (and agents, and editors) how to work, of those it tracks
 * (`git ls-files`): every one but those `NOT_INSTRUCTIONS` leaves out, so a new kind of file is read until it is
 * listed there, never the other way round. Everything under .claude/, .cursor/, .vscode/, .devcontainer/, .agents/,
 * .codex/ and .gemini/ is read whatever its name, and a file named for instructions (AGENTS.md, CLAUDE.md, GEMINI.md and
 * their variants such as AGENTS.override.md, README*, SKILL.md, *.instructions.md, *.prompt.md) wherever it sits, in a
 * test's or a build's folder too, but under fixtures/. Read as text whatever it holds: a NUL byte does not make a file binary here.
 *
 * @param {string[]} files  Paths relative to the repository.
 * @returns {string[]}
 */
export function instructionFiles(files) {
  return files
    .filter((file) => AGENT_FOLDER.test(file) || (INSTRUCTION_NAME.test(file) && !FIXTURES.test(file)) || !NOT_INSTRUCTIONS.some((rule) => rule.test(file)))
    .sort();
}

/**
 * What the lines a change adds to a dated record under docs/ (YYYY-MM-DD-*) tell people to run, against the rule for
 * what people are told to run (`hintProblems`), read from git against `base`: a dated record is history, kept as it
 * was written, and left out of `instructionFiles`, but a change could add a new instruction to one. The records come
 * from `git diff --name-only -z` (a name with a space or a pattern's characters is read as it is, never as git quotes
 * it in a header), and each one's diff is read with `--text`, so a .gitattributes -diff rule or a NUL byte cannot turn
 * it into "Binary files differ". Each run of added lines is read whole, named by its file and its first line with text.
 * In CI on a pull request the base is the merge commit's first parent (`HEAD^1`), so only what the pull request adds
 * is read; a push to main is not read at all. Throws when the base cannot be read: the check fails closed.
 *
 * @param {string} root   The repository.
 * @param {string} base   The commit the change is read against.
 * @returns {string[]}
 */
export function datedAdditionProblems(root, base) {
  const git = (/** @type {string[]} */ args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  /** @type {string[]} */
  let names;
  try {
    names = git(["diff", "--name-only", "-z", "--no-renames", "--diff-filter=AM", base, "HEAD", "--"]).split("\0").filter(Boolean);
  } catch (error) {
    const said = isRecord(error) && typeof error.stderr === "string" && error.stderr.trim() !== "" ? error.stderr : error instanceof Error ? error.message : error;
    throw new Error(`the lines a change adds to a dated record could not be read against ${base} (${firstLine(String(said).trim())}): the check fails closed`, { cause: error });
  }
  /** @type {string[]} */
  const problems = [];
  for (const name of names.filter((path) => DATED_RECORD.test(path) && !BINARY_FILE.test(path))) {
    /** @type {string} */
    let diff;
    try {
      diff = git(["diff", "--text", "--unified=0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", base, "HEAD", "--", `:(literal)${name}`]);
    } catch (error) {
      throw new Error(`the lines ${name} adds could not be read against ${base}: the check fails closed`, { cause: error });
    }
    /** @type {{ line: number, text: string }[]} */
    const added = [];
    let line = 0;
    let adds = 0;
    let removes = 0;
    for (const text of diff.split("\n")) {
      if (adds > 0 || removes > 0) {
        if (text.startsWith("+")) {
          adds -= 1;
          added.push({ line, text: text.slice(1) });
          line += 1;
        } else if (text.startsWith("-")) {
          removes -= 1;
        } else if (!text.startsWith("\\")) {
          adds = 0;
          removes = 0;
        }
        continue;
      }
      const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
      if (hunk) {
        removes = hunk[1] === undefined ? 1 : Number(hunk[1]);
        line = Number(hunk[2]);
        adds = hunk[3] === undefined ? 1 : Number(hunk[3]);
      }
    }
    /** @type {{ line: number, text: string }[][]} */
    const runs = [];
    for (const entry of added) {
      const last = runs.at(-1);
      if (last && last.at(-1)?.line === entry.line - 1) {
        last.push(entry);
      } else {
        runs.push([entry]);
      }
    }
    for (const run of runs) {
      // Named by its first line with text: a run often starts with the blank line before what it adds.
      const where = `${name}:${(run.find((entry) => entry.text.trim() !== "") ?? run[0])?.line ?? 0}`;
      for (const problem of hintProblems(run.map((entry) => entry.text).join("\n"), where)) {
        problems.push(`${problem} (a line this change adds to a dated record, read against ${base})`);
      }
    }
  }
  return problems;
}
