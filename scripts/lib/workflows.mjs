/**
 * The rule for a GitHub Actions job that can see a secret (the app template's ADR-007 and ADR-012): it runs only the
 * runner's own programs, a repository script as `node <script>`, and `npm ci --ignore-scripts`. npm and npx put
 * node_modules/.bin ahead of the runner's own programs and run package scripts, and `npm ci --ignore-scripts` still
 * links every installed package's programs there, an indirect dependency's included: a package shipping a `node`,
 * `git` or `gh` program would run in their place, with the secret in reach. A runner holds every secret its job names,
 * even one named only in an expression, for all of the job's steps, so the rule holds for every step of such a job.
 *
 * Also the rule for what people are told to run (`hintProblems`): Wrangler as
 * `node node_modules/wrangler/bin/wrangler.js`, and the release commands as `node scripts/release/<command>.mjs`, never
 * through npm, npx or node_modules/.bin, where another package can take the link's name.
 *
 * Workflows are read as text in the estate's layout (block YAML with jobs at two spaces, their keys at four, steps at
 * six, a step's keys at eight), or as JSON, which is YAML too (northglass.io's IONOS release). What is not in that
 * layout is a problem, never passed over: an unread job could hold the secret.
 *
 * A copy of the app template's release module file scripts/release/lib/workflows.mjs at c674013
 * (Northglass-Labs/app-template#22, ADR-012), with its test as test/scripts/workflow-rules.test.ts, and secret-env.mjs
 * beside it. Tide & Tumble does not carry the module yet; when it adopts it, the module's copies replace these. Change
 * them in the template first.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { secretName } from "./secret-env.mjs";

/**
 * @typedef {object} Step
 * @property {string} where             "deploy.yml release, step 6 (Release)", for messages.
 * @property {string} text              The step as written, its comments left out.
 * @property {string} run               Its `run` script, as the shell gets it; "" for none.
 * @property {string} shell             Its `shell`; "" for none.
 * @property {string} uses              Its `uses`; "" for none.
 * @property {string} workingDirectory  Its `working-directory`; "" for none.
 * @property {Record<string, string>} env   Its `env`, each value as written.
 * @property {Record<string, string>} with  Its `with`, each value as written.
 *
 * @typedef {object} Job
 * @property {string} name
 * @property {string} text              The job as written, its comments left out.
 * @property {Record<string, string>} env
 * @property {string} shell             Its `defaults.run.shell`; "" for none.
 * @property {string} workingDirectory  Its `defaults.run.working-directory`; "" for none.
 * @property {string} uses              The reusable workflow it calls; "" for none.
 * @property {Step[]} steps
 *
 * @typedef {object} Workflow
 * @property {string} name              The file's name in .github/workflows/.
 * @property {string} top               Everything but its jobs, its comments left out.
 * @property {Record<string, string>} env
 * @property {string} shell             Its `defaults.run.shell`; "" for none.
 * @property {string} workingDirectory  Its `defaults.run.working-directory`; "" for none.
 * @property {Job[]} jobs
 * @property {string[]} problems        What could not be read.
 *
 * @typedef {object} TokenJob
 * @property {Workflow} workflow
 * @property {Job} job
 * @property {string} why               What lets it see a secret.
 */

/** The word `secrets` in any case: GitHub reads context names in any case (`toJSON(secrets)`, `SECRETS.X`). */
const SECRETS = /\bsecrets\b/i;

/** A key whose value is a block scalar: `run: |`, `script: >-`, `- run: |2`. */
const BLOCK_KEY = /^(\s*)(?:-\s+)?[^\s#][^:#]*:\s*[|>][-+0-9]*\s*(?:#.*)?$/;

/** An anchor or alias in YAML's structure (`env: &shared`, `env: *shared`, `- *step`, `<<: *base`). */
const ANCHOR = /(?::|^\s*-)\s+[&*][\w-]+|<<\s*:/;

/**
 * The lines of a YAML text without its comment lines, and which of those left are a block scalar's text. A comment
 * line inside a block scalar (`run: |`) stays: it is the value's own text, and GitHub fills in the ${{ }} expressions
 * of a shell comment too. A comment after a value stays as well: it can only add text to read.
 *
 * @param {string[]} lines
 * @returns {{ lines: string[], text: boolean[] }}
 */
function uncommented(lines) {
  /** @type {string[]} */
  const kept = [];
  /** @type {boolean[]} */
  const text = [];
  let block = -1;
  for (const line of lines) {
    const indent = /^ */.exec(line)?.[0].length ?? 0;
    if (block >= 0) {
      if (line.trim() === "" || indent > block) {
        kept.push(line);
        text.push(true);
        continue;
      }
      block = -1;
    }
    if (/^\s*#/.test(line)) {
      continue;
    }
    kept.push(line);
    text.push(false);
    const opens = BLOCK_KEY.exec(line);
    if (opens) {
      // The key's own column: after "- " when the key starts a sequence item.
      const dash = /^\s*-\s+/.exec(line);
      block = dash ? dash[0].length : (opens[1]?.length ?? 0);
    }
  }
  return { lines: kept, text };
}

/**
 * The value of a key at one indentation in some lines: the rest of its line, with the lines of a block value joined
 * to it. A block scalar (`|`, `>`) comes back as its text, its indentation removed; a quoted one-line value unquoted;
 * a plain one without the comment YAML reads after ` #`.
 *
 * @param {string[]} lines
 * @param {number} index   The key's line.
 * @param {number} indent  The key's column.
 * @returns {string}
 */
function valueAt(lines, index, indent) {
  const line = lines[index] ?? "";
  const head = line.slice(line.indexOf(":", indent) + 1).trim();
  /** @type {string[]} */
  const more = [];
  for (const next of lines.slice(index + 1)) {
    if (next.trim() !== "" && (/^ */.exec(next)?.[0].length ?? 0) <= indent) {
      break;
    }
    more.push(next);
  }
  while (more.length > 0 && more.at(-1)?.trim() === "") {
    more.pop();
  }
  if (/^[|>][-+0-9]*(?:\s+#.*)?$/.test(head)) {
    const filled = more.filter((next) => next.trim() !== "");
    const strip = Math.min(...filled.map((next) => /^ */.exec(next)?.[0].length ?? 0));
    return more.map((next) => next.slice(Math.min(strip, /^ */.exec(next)?.[0].length ?? 0))).join("\n");
  }
  if (/^["']/.test(head)) {
    const quoted = /^(["'])(.*)\1$/.exec(head);
    return quoted && more.length === 0 ? (quoted[2] ?? "") : [head, ...more.map((next) => next.trim())].join("\n");
  }
  return [head, ...more.map((next) => next.trim())]
    .map((part) => part.replace(/(?:^|\s+)#.*$/, ""))
    .filter((part) => part !== "")
    .join("\n");
}

/**
 * The keys at one indentation of some lines, each with its value.
 *
 * @param {string[]} lines
 * @param {number} indent
 * @returns {Record<string, string>}
 */
function keysAt(lines, indent) {
  /** @type {Record<string, string>} */
  const keys = {};
  const pattern = new RegExp(`^ {${indent}}([^\\s#:][^:]*?):(?:\\s|$)`);
  lines.forEach((line, index) => {
    const key = pattern.exec(line);
    if (key) {
      keys[key[1] ?? ""] = valueAt(lines, index, indent);
    }
  });
  return keys;
}

/**
 * The lines under a key at one indentation: the block it opens.
 *
 * @param {string[]} lines
 * @param {string} key
 * @param {number} indent
 * @returns {string[]}
 */
function blockOf(lines, key, indent) {
  const start = lines.findIndex((line) => new RegExp(`^ {${indent}}${key}:\\s*(?:#.*)?$`).test(line));
  if (start === -1) {
    return [];
  }
  const after = lines.slice(start + 1);
  const end = after.findIndex((line) => line.trim() !== "" && (/^ */.exec(line)?.[0].length ?? 0) <= indent);
  return end === -1 ? after : after.slice(0, end);
}

/**
 * A mapping at one indentation, under a key: `env:` or `with:`.
 *
 * @param {string[]} lines
 * @param {string} key
 * @param {number} indent
 * @returns {Record<string, string>}
 */
function mappingOf(lines, key, indent) {
  return keysAt(blockOf(lines, key, indent), indent + 2);
}

/**
 * `defaults.run.shell` and `defaults.run.working-directory` at one indentation.
 *
 * @param {string[]} lines
 * @param {number} indent
 */
function defaultsOf(lines, indent) {
  const run = mappingOf(blockOf(lines, "defaults", indent), "run", indent + 2);
  return { shell: run.shell ?? "", workingDirectory: run["working-directory"] ?? "" };
}

/**
 * A workflow in the estate's block YAML.
 *
 * @param {string} name
 * @param {string} text
 * @returns {Workflow}
 */
function fromYaml(name, text) {
  /** @type {string[]} */
  const problems = [];
  /** @param {string} what */
  const layout = (what) =>
    problems.push(
      `${name}: ${what}, which is not the estate's layout (jobs at two spaces, their keys at four, steps at six, a ` +
        "step's keys at eight), so what it runs could not be read",
    );
  const read = uncommented(text.split(/\r\n|\r|\n/));
  const lines = read.lines;
  const anchored = lines.find((line, index) => !read.text[index] && ANCHOR.test(line) && !/^\s*(?:-\s+)?[\w-]+:\s*["']/.test(line));
  if (anchored !== undefined) {
    layout(`it uses a YAML anchor or alias (${JSON.stringify(anchored.trim())})`);
  }
  const at = lines.findIndex((line) => /^jobs:\s*(?:#.*)?$/.test(line));
  if (at === -1) {
    layout("it has no jobs: line at the top level");
    return { name, top: lines.join("\n"), env: {}, shell: "", workingDirectory: "", jobs: [], problems };
  }
  const after = lines.slice(at + 1);
  const length = after.findIndex((line) => /^\S/.test(line));
  const body = length === -1 ? after : after.slice(0, length);
  const topLines = [...lines.slice(0, at), ...(length === -1 ? [] : after.slice(length))];

  /** @type {{ name: string, lines: string[] }[]} */
  const sections = [];
  for (const line of body) {
    const job = /^ {2}([A-Za-z_][\w-]*):\s*(?:#.*)?$/.exec(line);
    if (job) {
      sections.push({ name: job[1] ?? "", lines: [] });
    } else if (line.trim() === "") {
      sections.at(-1)?.lines.push(line);
    } else if (/^ {4}/.test(line) && sections.length > 0) {
      sections.at(-1)?.lines.push(line);
    } else {
      layout(`a line of its jobs reads ${JSON.stringify(line.trim())}`);
    }
  }

  const jobs = sections.map((section) => {
    const keys = keysAt(section.lines, 4);
    const defaults = defaultsOf(section.lines, 4);
    const where = `${name} ${section.name}`;
    /** @type {Step[]} */
    const steps = [];
    for (const line of section.lines.filter((candidate) => /^ {4}-/.test(candidate))) {
      layout(`a line of ${where} reads ${JSON.stringify(line.trim())}`);
    }
    if ("steps" in keys) {
      const block = blockOf(section.lines, "steps", 4);
      if (block.every((line) => !/^ {6}- /.test(line))) {
        layout(`${where} has no step at six spaces under steps:`);
      }
      /** @type {string[][]} */
      const items = [];
      for (const line of block) {
        if (/^ {6}- /.test(line)) {
          items.push([line.replace(/^ {6}- /, "        ")]);
        } else if (line.trim() === "") {
          items.at(-1)?.push(line);
        } else if (/^ {8}/.test(line) && items.length > 0) {
          items.at(-1)?.push(line);
        } else {
          layout(`a line of ${where}'s steps reads ${JSON.stringify(line.trim())}`);
        }
      }
      items.forEach((item, index) => {
        const fields = keysAt(item, 8);
        steps.push({
          where: `${where}, step ${index + 1}${fields.name ? ` (${fields.name})` : ""}`,
          text: item.join("\n"),
          run: fields.run ?? "",
          shell: fields.shell ?? "",
          uses: fields.uses ?? "",
          workingDirectory: fields["working-directory"] ?? "",
          env: mappingOf(item, "env", 8),
          with: mappingOf(item, "with", 8),
        });
      });
    } else if (!("uses" in keys)) {
      layout(`${where} has neither steps: nor uses: at four spaces`);
    }
    return {
      name: section.name,
      text: section.lines.join("\n"),
      env: mappingOf(section.lines, "env", 4),
      shell: defaults.shell,
      workingDirectory: defaults.workingDirectory,
      uses: keys.uses ?? "",
      steps,
    };
  });
  if (jobs.length === 0) {
    layout("it lists no job at two spaces under jobs:");
  }
  const defaults = defaultsOf(topLines, 0);
  return {
    name,
    top: topLines.join("\n"),
    env: mappingOf(topLines, "env", 0),
    shell: defaults.shell,
    workingDirectory: defaults.workingDirectory,
    jobs,
    problems,
  };
}

/**
 * Values as text: a mapping's strings, numbers and booleans as written, anything else as JSON.
 *
 * @param {unknown} value
 * @returns {Record<string, string>}
 */
function texts(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, typeof entry === "string" ? entry : JSON.stringify(entry)]),
  );
}

/**
 * `defaults.run` of a workflow or job written as JSON.
 *
 * @param {unknown} defaults
 */
function jsonDefaults(defaults) {
  const run = defaults !== null && typeof defaults === "object" ? /** @type {Record<string, unknown>} */ (defaults).run : undefined;
  const settings = texts(run);
  return { shell: settings.shell ?? "", workingDirectory: settings["working-directory"] ?? "" };
}

/**
 * A workflow written as JSON.
 *
 * @param {string} name
 * @param {string} text
 * @returns {Workflow}
 */
function fromJson(name, text) {
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { name, top: text, env: {}, shell: "", workingDirectory: "", jobs: [], problems: [`${name} starts as JSON but is not JSON (${reason}), so what it runs could not be read`] };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { name, top: text, env: {}, shell: "", workingDirectory: "", jobs: [], problems: [`${name} is JSON but not a workflow`] };
  }
  const workflow = /** @type {Record<string, unknown>} */ (parsed);
  const { jobs: rawJobs, ...rest } = workflow;
  /** @type {string[]} */
  const problems = [];
  const entries = rawJobs !== null && typeof rawJobs === "object" && !Array.isArray(rawJobs) ? Object.entries(rawJobs) : [];
  if (entries.length === 0) {
    problems.push(`${name} lists no jobs, so what it runs could not be read`);
  }
  const jobs = entries.map(([jobName, raw]) => {
    const job = raw !== null && typeof raw === "object" ? /** @type {Record<string, unknown>} */ (raw) : {};
    const defaults = jsonDefaults(job.defaults);
    const rawSteps = Array.isArray(job.steps) ? job.steps : [];
    if (!Array.isArray(job.steps) && typeof job.uses !== "string") {
      problems.push(`${name} ${jobName} has neither steps nor uses, so what it runs could not be read`);
    }
    return {
      name: jobName,
      text: JSON.stringify(job),
      env: texts(job.env),
      shell: defaults.shell,
      workingDirectory: defaults.workingDirectory,
      uses: typeof job.uses === "string" ? job.uses : "",
      steps: rawSteps.map((rawStep, index) => {
        const step = rawStep !== null && typeof rawStep === "object" ? /** @type {Record<string, unknown>} */ (rawStep) : {};
        const fields = texts(step);
        return {
          where: `${name} ${jobName}, step ${index + 1}${fields.name ? ` (${fields.name})` : ""}`,
          text: JSON.stringify(step),
          run: fields.run ?? "",
          shell: fields.shell ?? "",
          uses: fields.uses ?? "",
          workingDirectory: fields["working-directory"] ?? "",
          env: texts(step.env),
          with: texts(step.with),
        };
      }),
    };
  });
  const defaults = jsonDefaults(workflow.defaults);
  return { name, top: JSON.stringify(rest), env: texts(workflow.env), shell: defaults.shell, workingDirectory: defaults.workingDirectory, jobs, problems };
}

/**
 * One workflow file, read as YAML in the estate's layout or as JSON.
 *
 * @param {string} name
 * @param {string} text
 * @returns {Workflow}
 */
export function readWorkflow(name, text) {
  return text.trimStart().startsWith("{") ? fromJson(name, text) : fromYaml(name, text);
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
 * Whether an `env` holds a token: a value that names a secret, or a name that says it holds one (`secretName`), but for
 * the job's own GitHub token (`${{ github.token }}`), which every job's runner holds whatever its `env` says, with the
 * job's `permissions`.
 *
 * @param {Record<string, string>} env
 * @returns {string | null} The first such name.
 */
function tokenIn(env) {
  for (const [name, value] of Object.entries(env)) {
    const own = value.replace(/\s+/g, "").toLowerCase() === "${{github.token}}";
    if (SECRETS.test(value) || (secretName(name) && !own)) {
      return name;
    }
  }
  return null;
}

/**
 * The jobs that can see a secret, in every workflow: a job whose text names `secrets` in any way (`secrets.X`,
 * `secrets['X']`, `toJSON(secrets)`, `secrets: inherit`), whose `env` or a step's holds a token, every job of a
 * workflow whose own `env` or other keys do, and every job of a workflow in this repository that such a job calls.
 *
 * @param {Workflow[]} workflows
 * @returns {TokenJob[]}
 */
export function tokenJobs(workflows) {
  /** @type {Map<string, string>} the workflows a job that can see a secret calls, with that job */
  const called = new Map();
  /** @type {TokenJob[]} */
  const found = [];
  const judge = () => {
    found.length = 0;
    for (const workflow of workflows) {
      const whole =
        (SECRETS.test(workflow.top) && "the workflow names secrets outside its jobs") ||
        (tokenIn(workflow.env) && `the workflow's env holds ${tokenIn(workflow.env)}`) ||
        (called.has(workflow.name) && `${called.get(workflow.name)} calls it`);
      for (const job of workflow.jobs) {
        const step = job.steps.find((candidate) => tokenIn(candidate.env) !== null);
        const why =
          whole ||
          (SECRETS.test(job.text) && "it names secrets") ||
          (tokenIn(job.env) && `its env holds ${tokenIn(job.env)}`) ||
          (step && `${step.where}'s env holds ${tokenIn(step.env)}`) ||
          "";
        if (why) {
          found.push({ workflow, job, why });
          const local = /^\.\/\.github\/workflows\/([^/@\s]+)$/.exec(job.uses.trim());
          if (local && !called.has(local[1] ?? "")) {
            called.set(local[1] ?? "", `${workflow.name} ${job.name}`);
          }
        }
      }
    }
  };
  // A call found adds a workflow; read again until nothing more is added.
  let size = -1;
  while (size !== called.size) {
    size = called.size;
    judge();
  }
  return found;
}

/** Programs that run a package's code or put node_modules/.bin first: never in a job that can see a secret. */
const LAUNCHERS = ["npx", "pnpm", "pnpx", "yarn", "yarnpkg", "bun", "bunx", "corepack"];

/**
 * A word in a script: not part of a longer name, a path or a file name (`node_modules`, `setup-node`, `.npmrc`).
 *
 * @param {string} name
 */
const word = (name) => new RegExp(`(?<![\\w./@$-])${name}(?![\\w.@-])`, "g");

/** After `node`, a script of the repository's: a relative path, not into node_modules, ending .mjs, .cjs or .js. */
const SCRIPT = /^\s+(?:\.\/)?(?!node_modules\/)([\w@][\w@./-]*\.(?:mjs|cjs|js))(?![\w/-])/;

/** A file a shell or an interpreter runs, by its extension, wherever a script names it. */
const SCRIPT_FILE = String.raw`(?<![\w./@$-])(?:\.{0,2}\/)?(?:[\w@.-]+\/)*[\w@-][\w@.-]*\.(?:sh|bash|zsh|ksh|py|rb|pl|php|ps1|mjs|cjs|js|ts|mts|cts|jsx|tsx)(?![\w/-])`;

/** A line that starts by running a relative path (`./deploy`, `../tools/x`), after any shell keywords. */
const RELATIVE_COMMAND = /^\s*(?:(?:if|then|else|elif|do|while|until|!|time|exec|command)\s+)*(\.{1,2}\/[^\s;|&)]+)/;

/** The one way npm runs in such a job. */
const INSTALL = "npm ci --ignore-scripts";

/**
 * What a step's script runs of the repository's other than as `node <script>`: a script file named anywhere but straight
 * after `node`, and a line that starts by running a relative path.
 *
 * @param {string} script
 * @returns {string[]} what each is, as written
 */
function repositoryCode(script) {
  /** @type {string[]} */
  const found = [];
  for (const file of script.matchAll(new RegExp(SCRIPT_FILE, "g"))) {
    if (!/(?<![\w./@$-])node\s+(?:\.\/)?$/.test(script.slice(0, file.index))) {
      found.push(file[0]);
    }
  }
  for (const line of script.split("\n")) {
    const command = RELATIVE_COMMAND.exec(line);
    if (command && !new RegExp(`^${SCRIPT_FILE}$`).test(command[1] ?? "")) {
      found.push(command[1] ?? "");
    }
  }
  return found;
}

/**
 * What a step of a job that can see a secret runs that the rule does not allow, one sentence each.
 *
 * - npm only as the whole line `npm ci --ignore-scripts`: an allow-list, since npm takes its subcommand after any
 *   number of flags (`npm -s run`), under aliases (`rum`, `urn`, `run-script`, `x`, `tst`, `cit`) and from
 *   configuration, so a list of forms to refuse would only name the ones someone thought of;
 * - node only as `node <script>`, a repository script with nothing between: an allow-list too, for the same reason
 *   (`node --run`, `-e`, `-r`, `--import`, `--env-file`, a script in node_modules);
 * - none of npx, pnpm, pnpx, yarn, yarnpkg, bun, bunx or corepack, by name: a deny-list, as these are whole programs,
 *   each of which runs package code or puts node_modules/.bin first, and none has a safe form;
 * - no path through a `.bin` folder, no change to PATH (`PATH=`, `$GITHUB_PATH`), no shell but bash, and only actions
 *   pinned to a commit of another repository: these keep the runner's own programs the ones that run.
 *
 * Every value of the step is read (its script, `with`, `env`, `shell`, `working-directory`), so `cache: npm` is refused
 * too: the npm cache another job wrote is not this job's to read.
 *
 * @param {Step} step
 * @returns {string[]}
 */
export function tokenStepProblems(step) {
  /** @type {string[]} */
  const problems = [];
  /** @param {string} what */
  const say = (what) => problems.push(`${step.where}: ${what}`);
  /** @type {[string, string][]} every value the step gives, by where it is */
  const values = [
    ["run", step.run],
    ["shell", step.shell],
    ["working-directory", step.workingDirectory],
    ...Object.entries(step.env).map(([key, value]) => /** @type {[string, string]} */ ([`env ${key}`, value])),
    ...Object.entries(step.with).map(([key, value]) => /** @type {[string, string]} */ ([`with ${key}`, value])),
  ];
  for (const [field, value] of values) {
    for (const match of value.matchAll(word("npm"))) {
      const start = value.lastIndexOf("\n", match.index) + 1;
      const end = value.indexOf("\n", match.index);
      const line = value.slice(start, end === -1 ? undefined : end).trim();
      if (line !== INSTALL || field !== "run") {
        say(
          `npm in its ${field} (${JSON.stringify(line)}). In a job that can see a secret npm runs only as the whole ` +
            `command ${INSTALL}: anything else (npm run, npm exec, npm test, flags before the subcommand) runs package ` +
            "code or puts node_modules/.bin ahead of the runner's node, git and gh, with the secret in the runner. Run a " +
            "repository script as node <script> (template ADR-007)",
        );
      }
    }
    for (const match of value.matchAll(word("node"))) {
      const rest = value.slice((match.index ?? 0) + match[0].length);
      const script = SCRIPT.exec(rest);
      if (!script || field !== "run" || (script[1] ?? "").split("/").includes("..")) {
        const shown = value.slice(match.index).split("\n")[0]?.trim() ?? "";
        say(
          `node in its ${field} as ${JSON.stringify(shown)}. In a job that can see a secret node runs only a script ` +
            "of the repository's, written straight after it (node scripts/<name>.mjs): node --run runs a package " +
            "script with node_modules/.bin first, and a flag before the script (-e, -r, --import, --env-file) or a " +
            "script in node_modules runs code no one reviewed here (template ADR-007)",
        );
      }
    }
    for (const launcher of LAUNCHERS) {
      if (word(launcher).test(value)) {
        say(
          `${launcher} in its ${field}. In a job that can see a secret nothing runs through ${launcher}: it runs ` +
            "package code, or puts node_modules/.bin ahead of the runner's own programs (template ADR-007)",
        );
      }
    }
    for (const code of field === "run" ? repositoryCode(value) : []) {
      say(
        `${JSON.stringify(code)} in its run, a file run other than as node <script>. In a job that can see a secret ` +
          "the repository's own code runs only as node <script>, whose file the release's reviewers read: a shell " +
          "script, or another interpreter's, may run npm with the secret in reach (template ADR-007)",
      );
    }
    if (/(?<![\w-])\.bin(?![\w-])/.test(value)) {
      say(
        `a path through a .bin folder in its ${field}. Another package can take a program's name in node_modules/.bin; ` +
          "in a job that can see a secret run Wrangler as node node_modules/wrangler/bin/wrangler.js, or better through " +
          "a repository script (template ADR-007)",
      );
    }
    if (/\bGITHUB_PATH\b|(?<![\w$-])PATH\s*=/.test(value) || field === "env PATH") {
      say(
        `a change to PATH in its ${field}. In a job that can see a secret the runner's own programs run, from the ` +
          "runner's own PATH (template ADR-007)",
      );
    }
  }
  if (step.shell !== "" && step.shell.trim() !== "bash") {
    say(`shell: ${step.shell}. In a job that can see a secret a step's script runs in the runner's bash`);
  }
  if (step.uses !== "" && !/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(step.uses.trim())) {
    say(
      `uses: ${step.uses}. In a job that can see a secret an action is another repository's, pinned to a commit: a ` +
        "local action or a container runs code this check cannot read",
    );
  }
  return problems;
}

/**
 * What every job that can see a secret runs against the rule, in a repository's workflows, and what could not be read.
 * One sentence each.
 *
 * @param {Workflow[]} workflows
 * @returns {string[]}
 */
export function workflowProblems(workflows) {
  const problems = workflows.flatMap((workflow) => workflow.problems);
  for (const { workflow, job, why } of tokenJobs(workflows)) {
    const where = `${workflow.name} ${job.name}`;
    const shell = job.shell || workflow.shell;
    if (shell !== "" && shell.trim() !== "bash") {
      problems.push(`${where} can see a secret (${why}) and its scripts run in ${shell}: in such a job they run in the runner's bash`);
    }
    const folder = job.workingDirectory || workflow.workingDirectory;
    if (/(?<![\w-])\.bin(?![\w-])/.test(folder)) {
      problems.push(`${where} can see a secret (${why}) and works in ${folder}: a .bin folder's programs are any package's`);
    }
    if (job.uses !== "" && !/^\.\/\.github\/workflows\/[^/@\s]+$/.test(job.uses.trim())) {
      problems.push(
        `${where} can see a secret (${why}) and calls ${job.uses}, another repository's workflow, whose steps cannot be ` +
          "read here: give it no secret, or bring its steps into this repository",
      );
    }
    problems.push(...job.steps.flatMap((step) => tokenStepProblems(step).map((problem) => `${problem} [it can see a secret: ${why}]`)));
  }
  return problems;
}

/** What a release command or Wrangler is named as after a launcher. */
const TARGET = String.raw`(?:(?:@[\w.-]+\/)?wrangler|promote|rollback|prepare-release|health)(?![\w-])|scripts\/release\/`;

/** A launcher's flags before what it runs: `-y`, `--yes`, `-s`, `--package=wrangler`, `-p wrangler` (its value is read as the target), `--`. */
const FLAGS = String.raw`(?:\s+(?:--?[\w-]+(?:=\S*)?|--))*`;

/** Every way to run Wrangler or a release command through a package manager's launcher. */
const LAUNCHED = new RegExp(
  String.raw`(?<![\w./@$-])(?:npx|pnpx|bunx|npm${FLAGS}\s+(?:exec|x|run|run-script|rum|urn)|node${FLAGS}\s+--run(?=[\s=])|` +
    String.raw`pnpm${FLAGS}(?:\s+(?:dlx|exec|run))?|yarn${FLAGS}(?:\s+(?:dlx|exec|run))?|bun${FLAGS}(?:\s+(?:x|run))?)` +
    String.raw`(?:=|${FLAGS}\s+)(?:${TARGET})`,
  "g",
);

/** Any path through node_modules/.bin. */
const BIN_PATH = /node_modules\/+\.bin\//g;

/**
 * What a text people read tells them to run against the rule: Wrangler or a release command through npx, npm exec,
 * npm run (with any flags before its subcommand), node --run, pnpm, yarn or bun, and any path through
 * node_modules/.bin. Wrangler is `node node_modules/wrangler/bin/wrangler.js`, and a release command
 * `node scripts/release/<command>.mjs`. A line break inside a command reads as a space, and a comment's `*`, `//`,
 * `#` or `>` at the start of a line is left out. A launcher named alone (`npx`, `npm exec`) is not a command.
 *
 * @param {string} text
 * @param {string} where  The file, for messages.
 * @returns {string[]}
 */
export function hintProblems(text, where) {
  const flat = text.replace(/[ \t]*\r?\n[ \t]*(?:(?:\*|\/\/|#+|>)[ \t]+)?/g, " ");
  /** @type {string[]} */
  const problems = [];
  for (const match of flat.matchAll(LAUNCHED)) {
    problems.push(
      `${where} gives ${JSON.stringify(match[0])}: run Wrangler as node node_modules/wrangler/bin/wrangler.js and a ` +
        "release command as node scripts/release/<command>.mjs. A launcher reads npm's configuration and puts " +
        "node_modules/.bin first, where any package can take a program's name, with the credential in reach",
    );
  }
  for (const match of flat.matchAll(BIN_PATH)) {
    const shown = flat.slice(match.index, (match.index ?? 0) + 40).split(/[\s`'"]/)[0] ?? match[0];
    problems.push(
      `${where} gives ${JSON.stringify(shown)}: any package can take a name in node_modules/.bin (one whose folder ` +
        "sorts first takes the link). Name the package's own file: node node_modules/wrangler/bin/wrangler.js",
    );
  }
  return problems;
}
