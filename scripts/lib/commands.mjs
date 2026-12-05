// A copy of the app template's release module file scripts/release/lib/commands.mjs at 71c05b2 (its ADR-012, round 13),
// with its test as test/scripts/command-rules.test.ts. This repository does not carry the module yet; when it adopts
// it, the module's copy replaces this one. Change it in the template first. Its owners are in scripts/command-owners.json.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, posix, sep } from "node:path";

/**
 * Commands a package must not install unless it is the command's owner (the bypass review of the merge jobs, 2026-12).
 * npm links each package's `bin` into node_modules/.bin and puts that folder first on PATH for every npm script, so a
 * dependency whose only feature is `bin: { node: "shim.sh" }` runs in Node's place in `npm run build` (Vite starts
 * with `env node`), with the build's environment, and needs no install script.
 *
 * These eighteen are never a package's to install, whatever the owners file says: Node and its package managers, the
 * shells, `env`, Git and Python, and (round 13) `open` and `xdg-open`, which a tool starts to open a browser (`vite --open`).
 */
export const SHADOWING = Object.freeze([
  "node",
  "nodejs",
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "corepack",
  "sh",
  "bash",
  "zsh",
  "dash",
  "env",
  "git",
  "python",
  "python3",
  "pip",
  "open",
  "xdg-open",
]);

/**
 * The app's owners file, from its root: each command its toolchain runs by name, with the packages that may install
 * it (none: no package may). A change to it is a reviewed decision; the merge job never merges it, as it changes a
 * file but package.json and package-lock.json.
 */
export const OWNERS_FILE = "scripts/command-owners.json";

/**
 * The command a `bin` key installs, as PATH finds it: npm-normalize-package-bin links the key's last path part, after
 * `\` and `:` become `/` (so `node/`, `node\` and `node:` link `node`); APFS finds a name in any letter case and folds
 * as Unicode does (`ſ` is `s`, the Kelvin sign is `k`); and Windows runs a `.cmd`, `.exe`, `.ps1` or `.bat` launcher
 * by its bare name.
 *
 * @param {unknown} key
 * @returns {string}
 */
export function commandName(key) {
  return posix
    .basename(String(key).replace(/[\\:]/g, "/"))
    .normalize("NFKC")
    .toUpperCase()
    .toLowerCase()
    .replace(/\.(cmd|exe|ps1|bat)$/, "");
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Each command a lockfile entry's `bin` installs that is one of SHADOWING, or one of `owners`' commands from a package
 * that is not among its owners, at any depth and from the root package too; and each entry whose `bin` cannot be
 * read. A package is known by every name it goes by, and each must be an owner: the name its path gives, and the name
 * the lockfile records (`name`), which is the one the package's own package.json gives. An alias installs one package
 * under another's name ("vitest": "npm:impostor@1.0.0" puts impostor at node_modules/vitest), and the recorded name
 * need not be the one it was installed by, so either alone could name an owner.
 *
 * @param {unknown} lock A parsed package-lock.json.
 * @param {Record<string, unknown>} owners Each toolchain command, with the packages that may install it.
 * @returns {string[]}
 */
export function shadowingCommands(lock, owners) {
  const packages = isRecord(lock) ? lock.packages : undefined;
  if (!isRecord(packages)) {
    throw new Error("This is not a lockfile.");
  }
  /** @type {Map<string, string[]>} */
  const guarded = new Map(SHADOWING.map((command) => [command, []]));
  for (const [command, names] of Object.entries(owners)) {
    const name = commandName(command);
    // The owners never let a package install one of the eighteen.
    if (!SHADOWING.includes(name)) {
      guarded.set(name, Array.isArray(names) ? names.filter((owner) => typeof owner === "string") : []);
    }
  }
  /** @type {string[]} */
  const problems = [];
  for (const [path, entry] of Object.entries(packages)) {
    if (!isRecord(entry) || !Object.hasOwn(entry, "bin")) {
      continue;
    }
    const at = path.lastIndexOf("node_modules/");
    const byPath = at === -1 ? undefined : path.slice(at + "node_modules/".length);
    const recorded = typeof entry.name === "string" && entry.name !== "" ? entry.name : undefined;
    const names = [...new Set([byPath, recorded].filter((name) => name !== undefined))];
    const shown = byPath !== undefined && recorded !== undefined && recorded !== byPath ? `${byPath}, recorded as ${recorded}` : (names[0] ?? "?");
    const where = `${path === "" ? "(the root package)" : path} (${shown})`;
    const bin = entry.bin;
    // npm names a bin given as a path after the package's own name, without its scope.
    const keys = typeof bin === "string" ? [(recorded ?? byPath ?? "").split("/").pop() ?? ""] : isRecord(bin) ? Object.keys(bin) : null;
    if (keys === null) {
      problems.push(`${where}: its bin cannot be read`);
      continue;
    }
    for (const key of keys) {
      const command = commandName(key);
      const allowed = guarded.get(command);
      if (allowed !== undefined && !(names.length > 0 && names.every((name) => allowed.includes(name)))) {
        problems.push(`${where} installs "${key}", which shadows ${command}`);
      }
    }
  }
  return problems;
}

/**
 * The shell builtins a package script may run (round 10): none runs another command, and the shell finds a builtin
 * before it looks on PATH, so no package can stand in for one. cd is not among them: after it, npm run and node run
 * another package's scripts and files (`cd node_modules/x && npm run y`). cp, rm and mkdir are not builtins but
 * programs, which a package could install in their place: a script runs one only as an owned command, listed in the
 * owners file (with no owner, so that no package may install it). printf is not among them (round 12): bash's
 * `printf -v NAME` sets a variable.
 */
export const BUILTINS = Object.freeze(["echo", "false", "test", "true"]);

/**
 * The words sh, dash and bash take as their own, builtins and reserved words (round 11): the shell runs each itself,
 * before it looks on PATH, so no package installs one, and several run another command (`trap foo EXIT`, `eval`, `.`).
 * The owners file lists none of them, and a package script runs none but BUILTINS, whatever the owners file says.
 */
export const SHELL_WORDS = Object.freeze([
  "!", ".", ":", "[", "[[", "]]", "{", "}", "alias", "bg", "bind", "break", "builtin", "caller", "case", "cd", "chdir", "command",
  "compgen", "complete", "compopt", "continue", "coproc", "declare", "dirs", "disown", "do", "done", "echo", "elif", "else",
  "enable", "esac", "eval", "exec", "exit", "export", "false", "fc", "fg", "fi", "for", "function", "getopts", "hash", "help",
  "history", "if", "in", "jobs", "kill", "let", "local", "logout", "mapfile", "newgrp", "popd", "printf", "pushd", "pwd", "read",
  "readarray", "readonly", "return", "select", "set", "shift", "shopt", "source", "suspend", "test", "then", "time", "times",
  "trap", "true", "type", "typeset", "ulimit", "umask", "unalias", "unset", "until", "wait", "while",
]);

/**
 * Commands a package script never runs, even when the owners file lists one, as each runs a command it is given where
 * this reading cannot see it (the round-9 bypass review): `xargs`, `eval`, `exec`, `.` and `source`, the wrappers
 * (`builtin`, `command`, `nice`, `nohup`, `time`, `timeout`, `sudo`, `doas`), `gh`, whose aliases run a shell
 * (`gh alias set --shell`), and (round 11) the shell's `trap`, `alias`, `hash`, `enable`, `fc` and `coproc`. The
 * eighteen of SHADOWING are refused as well, but node and npm, which run only as below.
 */
const RUNS_ANOTHER = Object.freeze([
  ".", "alias", "builtin", "command", "coproc", "doas", "enable", "eval", "exec", "fc", "gh", "hash", "nice", "nohup", "source", "sudo",
  "time", "timeout", "trap", "xargs",
]);

/**
 * The characters a package script may use: letters, digits and `_./:=@+,-`, spaces and the operators. Not `%` (round
 * 11): percent-encoding carried code in a data: URL past every other rule.
 */
const SCRIPT_CHARACTERS = /^[\w./:=@+,\- \t;&|]*$/;

/** A path in the repository, relative to the package: no `.` or `..` part, and none that starts with `-` or `.`. */
const REPO_PATH = /^(?:[A-Za-z0-9_][\w.-]*\/)*[A-Za-z0-9_][\w.-]*$/;

/**
 * The commands that run a file as Node does, with the files each runs (round 11 holds tsx to node's rule): a
 * repository path to an ES module, a CommonJS module or a plain script, and for tsx its TypeScript too.
 */
const RUNS_FILE = Object.freeze({ node: /\.(?:mjs|cjs|js)$/, tsx: /\.(?:[cm]?[jt]s|[jt]sx)$/ });

/**
 * An argument that hands Node an option which loads or runs code, or opens it to a debugger (round 11): an owned
 * command can pass it on to the Node it starts, as tsx does its own and vitest does `--execArgv`'s. Refused on every
 * command, as `name=value` and as a word followed by its value; the long names in any letter case.
 */
const NODE_LONG_OPTION = /^--(?:import|require|loader|experimental-loader|eval|print|env-file|env-file-if-exists|node-options|inspect(?:-[a-z]+)*)(?:=|$)/i;
const NODE_SHORT_OPTION = /^-[epr](?:=|$)/;

/** An argument that hands another program's options to Node, in any spelling or place (vitest's poolOptions too). */
const EXEC_ARGV = /exec-?argv/i;

/**
 * Vitest's option naming the program its typecheck starts by name, with tsc's arguments (round 12), in any spelling;
 * and the checkers it may name, when the owners file lists them.
 */
const TYPECHECK_CHECKER = /^--type-?check[.-]checker(?:=|$)/i;
const CHECKERS = Object.freeze(["tsc", "vue-tsc"]);

/** A script's name, as npm run is given one: not an option. */
const SCRIPT_NAME = /^[A-Za-z0-9_][\w:.-]*$/;

/** A word that names a path in node_modules, as its own part. */
const IN_NODE_MODULES = /(?:^|[^A-Za-z0-9_-])node_modules(?:$|[^A-Za-z0-9_-])/;

/**
 * What a package script says that this allowlist does not let it say, one sentence each (round 10: the round-9
 * bypass review wrote each of round 9's refusals around, and found forms never on its list, each proved in a scratch
 * app where npm run ran a dependency's unlisted foo). A script passes only when it uses a word's characters (letters,
 * digits and `_./:=@+,-`), spaces and the operators `&&`, `||`, `;` and `|`, and each command between them:
 * - sets no variable (NODE_OPTIONS and the workflows module's other loading variables load code, and others start a
 *   program, as BROWSER does for `vite --open`);
 * - names no path in node_modules, in any word;
 * - runs an owned command (one the owners file lists), or one of BUILTINS; never one of RUNS_ANOTHER or SHADOWING,
 *   nor another of the shell's own words, whatever the owners file says, and find never with `-exec`, `-execdir`,
 *   `-ok` or `-okdir`;
 * - runs node only as `node <path>.mjs` (`.cjs`, `.js`) with arguments after it, the path a file in the repository
 *   named straight after node, so no option reaches Node; and tsx, when owned, the same way (round 11);
 * - passes no option Node takes that loads or runs code, nor `--execArgv`, to any command (round 11), and names no
 *   data: URL; and names Vitest's typecheck checker only as an owned tsc or vue-tsc (round 12);
 * - runs npm only as `npm run <script>`, `npm test`, `npm ci --ignore-scripts`, or `npm --prefix <folder> run <script>`
 *   to another package directory the same check reads (its scripts, and its lockfile's commands), with nothing more.
 * What it cannot see: what a repository script does once node runs it, what an owned command starts by name, and a
 * command a tool's configuration names (Playwright's webServer, Wrangler's custom build).
 *
 * @param {string} script
 * @param {{ owned: Iterable<string>, folder?: (path: string) => boolean, file?: (path: string) => boolean }} context
 *   The owned commands; whether a path, relative to the script's package, is another package directory the check
 *   reads; and whether one is a file in the repository. Both refuse when not given.
 * @returns {string[]}
 */
export function scriptProblems(script, { owned, folder = () => false, file = () => false }) {
  const text = String(script);
  const unlisted = [...new Set([...text].filter((character) => !SCRIPT_CHARACTERS.test(character)))];
  if (unlisted.length > 0) {
    return unlisted.map((character) => `uses ${JSON.stringify(character)}, which a package script may not`);
  }
  const owns = new Set(owned);
  /** @type {string[]} */
  const problems = [];
  if (/data:/i.test(text)) {
    problems.push("names a data: URL, which carries code inline, so a package script may not");
  }
  const parts = text.split(/(&&|\|\||;|\||&)/);
  if (parts.includes("&")) {
    problems.push("has a lone & (a command sent to the background, or a redirection such as 2>&1), which a package script may not");
  }
  if (parts.length === 1 && text.trim() === "") {
    return problems;
  }
  for (const [index, part] of parts.entries()) {
    if (index % 2 === 1) {
      continue;
    }
    const words = part.trim().split(/[ \t]+/).filter(Boolean);
    if (words.length === 0) {
      problems.push("has an empty command, before, between or after its operators");
      continue;
    }
    while (words.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0] ?? "")) {
      const name = (words.shift() ?? "").split("=")[0];
      problems.push(`sets ${name}, and a package script sets no variable: some load code (NODE_OPTIONS), some start a program (BROWSER)`);
    }
    for (const word of words.filter((each) => IN_NODE_MODULES.test(each))) {
      problems.push(`names ${word}, a path in node_modules: a package script runs no package's file by its path`);
    }
    const [command, ...rest] = words;
    if (command === undefined) {
      continue;
    }
    for (const [index, word] of rest.entries()) {
      if (NODE_LONG_OPTION.test(word) || NODE_SHORT_OPTION.test(word)) {
        problems.push(`passes ${word.split("=")[0]}, an option Node takes that loads or runs code: a package script passes it to no command`);
      } else if (EXEC_ARGV.test(word)) {
        problems.push(`passes ${word.split("=")[0]}, which hands options to Node: a package script passes it to no command`);
      } else if (TYPECHECK_CHECKER.test(word)) {
        const checker = word.includes("=") ? word.slice(word.indexOf("=") + 1) : rest[index + 1];
        if (checker === undefined || !CHECKERS.includes(checker) || !owns.has(checker)) {
          problems.push(
            `passes ${word.split("=")[0]} ${checker ?? "with nothing after it"}: Vitest starts its checker by name, so a package script names ` +
              "only an owned tsc or vue-tsc",
          );
        }
      }
    }
    const runsFile = command === "node" || (command === "tsx" && owns.has(command)) ? RUNS_FILE[command] : undefined;
    if (runsFile !== undefined) {
      const [path] = rest;
      if (path === undefined || !REPO_PATH.test(path) || !runsFile.test(path)) {
        problems.push(
          `runs ${command} with ${path ?? "nothing"} first: ${command} runs only a repository file, named straight after it (${command} <path>${command === "node" ? ".mjs" : ".ts"})`,
        );
      } else if (!file(path)) {
        problems.push(`runs ${command} ${path}, which is not a file in the repository`);
      }
    } else if (command === "npm") {
      const said = rest.join(" ");
      const [first, second, third, fourth, ...more] = rest;
      const run = first === "run" && second !== undefined && SCRIPT_NAME.test(second) && third === undefined;
      const prefixed =
        first === "--prefix" && second !== undefined && REPO_PATH.test(second) && folder(second) && third === "run" && fourth !== undefined && SCRIPT_NAME.test(fourth) && more.length === 0;
      if (!(run || said === "test" || said === "ci --ignore-scripts" || prefixed)) {
        problems.push(
          `runs npm ${said}: npm runs only as npm run <script>, npm test, npm ci --ignore-scripts, or npm --prefix <folder> run <script> to another package directory the check reads`,
        );
      }
    } else if (RUNS_ANOTHER.includes(command) || SHADOWING.includes(command)) {
      problems.push(`runs ${command}, which runs a command it is given, so a package script may not`);
    } else if (SHELL_WORDS.includes(command) && !BUILTINS.includes(command)) {
      problems.push(`runs ${command}, the shell's own, which a package script may not: of the shell's words it runs only ${BUILTINS.join(", ")}`);
    } else if (command === "find" && owns.has(command) && rest.some((word) => ["-exec", "-execdir", "-ok", "-okdir"].includes(word))) {
      const option = rest.find((word) => ["-exec", "-execdir", "-ok", "-okdir"].includes(word));
      problems.push(`runs find with ${option}, which runs a command it is given, so a package script may not`);
    } else if (!BUILTINS.includes(command) && !owns.has(command)) {
      problems.push(`runs ${command}, which is neither in ${OWNERS_FILE} nor a shell builtin (${BUILTINS.join(", ")})`);
    }
  }
  return problems;
}

/** The files that configure Vitest in a package directory (vite.config.* holds `test:` too), in any letter case. */
const VITEST_CONFIG_FILE = /^(?:vitest|vite)\.(?:config|workspace)\.[cm]?[jt]s$/i;

/**
 * A `checker` key written out with a string literal for its value, which ends there: `checker: "tsc"`, the key quoted
 * or not. The literal holds no `$` (a template's hole) and no escape.
 */
const CHECKER_PROPERTY = /(?<![\w$.])(["'`]?)checker\1\s*:\s*(["'`])([^"'`\\\n$]*)\2\s*(?=[,}\r\n]|$)/gi;

/** An import, a require or a dynamic import of a file next to or above the config: code this check does not read. */
const RELATIVE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(["'`])(\.{1,2})(?:\/|\1)/;

/**
 * What a Vitest or Vite config file says that lets its typecheck start a program by name (round 13: the same rule as
 * `--typecheck.checker` on a script, for `test.typecheck.checker` in vitest.config.*, vite.config.* and
 * vitest.workspace.*): a `checker` that is not an owned `tsc` or `vue-tsc` written out as a string. The file is read as
 * text, so what it cannot read it refuses: a `checker` in any other form (a variable, a condition, a computed value,
 * shorthand), a `typecheck` whose value is not an object written out, a spread or a computed key inside it, and an
 * import of another file of the repository, which could set it. A word in a comment counts. A package imported by name
 * is the package's own, as for a script.
 *
 * @param {string} text The config file as written.
 * @param {Iterable<string>} owned The owned commands.
 * @returns {string[]}
 */
export function configCheckerProblems(text, owned) {
  const owns = new Set(owned);
  /** @type {string[]} */
  const problems = [];
  const written = [...text.matchAll(CHECKER_PROPERTY)];
  for (const [, , , value] of written) {
    if (value === undefined || !CHECKERS.includes(value) || !owns.has(value)) {
      problems.push(
        `sets checker ${JSON.stringify(value ?? "")}: Vitest starts its checker by name, so a config names only an owned tsc or vue-tsc`,
      );
    }
  }
  if ([...text.matchAll(/checker/gi)].length > written.length) {
    problems.push(
      "names checker other than as checker: \"tsc\" or \"vue-tsc\" written out (a variable, a condition, a computed value): " +
        "Vitest starts its checker by name, and this check cannot say what it is",
    );
  }
  for (const found of text.matchAll(/typecheck/gi)) {
    const rest = text.slice((found.index ?? 0) + found[0].length);
    const open = /^["'`]?\s*:\s*\{/.exec(rest);
    if (open === null) {
      problems.push("names typecheck other than as an object written out (typecheck: { ... }), which this check cannot read into");
      continue;
    }
    let depth = 0;
    let end = -1;
    for (let at = open[0].length - 1; at < rest.length; at += 1) {
      depth += rest[at] === "{" ? 1 : rest[at] === "}" ? -1 : 0;
      if (depth === 0) {
        end = at;
        break;
      }
    }
    const body = end === -1 ? rest : rest.slice(open[0].length, end);
    if (end === -1) {
      problems.push("has a typecheck object it cannot read to its end");
    }
    if (body.includes("...")) {
      problems.push("spreads into typecheck (...), which may carry a checker this check cannot read");
    }
    if (/[{,]\s*\[/.test(`{${body}`)) {
      problems.push("gives typecheck a computed key ([...]), which may be checker");
    }
  }
  const imported = RELATIVE_IMPORT.exec(text);
  if (imported !== null) {
    problems.push(`imports a file of the repository (${imported[0].trim()}...), which could set test.typecheck.checker and which this check does not read: write it into the config`);
  }
  return [...new Set(problems)];
}

/**
 * Whether a file name is npm-shrinkwrap.json as a file system may find it (round 13): in any letter case and under NFKC
 * (`NPM-Shrinkwrap.json`, `npm-ſhrinkwrap.json`). Linux CI would not read those as one; APFS does.
 *
 * @param {string} name
 */
const isShrinkwrap = (name) => name.normalize("NFKC").toUpperCase().toLowerCase() === "npm-shrinkwrap.json";

/**
 * The names in a folder; none when it cannot be read (a missing package directory is the lockfile checks' to name).
 *
 * @param {string} path
 * @returns {string[]}
 */
function listing(path) {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

/** A package name as npm writes one: lower case, an optional scope, no path. */
const PACKAGE_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

/**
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
 * What is wrong with the owners file, one sentence each, read strictly as the pins are: written as
 * `JSON.stringify(owners, null, 2)` and a newline (a command written twice, only the last of which JSON keeps, always
 * breaks that), `{ "$comment", "commands" }` and nothing more, each command written as PATH finds it and never one of
 * the eighteen nor one of the shell's own words (round 11), and its owners a list of package names, each once (an
 * empty list: no package may install it).
 *
 * @param {string} text The file as written.
 * @param {unknown} read The file as JSON.parse reads it.
 * @returns {string[]}
 */
export function commandOwnersProblems(text, read) {
  /** @type {string[]} */
  const problems = [];
  if (text !== `${JSON.stringify(read, null, 2)}\n`) {
    problems.push(
      "it is not written as JSON.stringify(owners, null, 2) and a newline would write it: a command written twice (JSON " +
        "keeps only the last), or another layout; write it so",
    );
  }
  if (hasProtoKey(read)) {
    problems.push("it names __proto__, which sets an object's prototype rather than a value");
  }
  const record = isRecord(read) ? read : {};
  if (!isRecord(read) || Object.keys(read).some((key) => key !== "$comment" && key !== "commands") || !isRecord(read.commands) || (Object.hasOwn(read, "$comment") && typeof read.$comment !== "string")) {
    problems.push('it is not { "$comment": "<why>", "commands": { "<command>": ["<package>", ...] } }');
  }
  for (const [command, owners] of Object.entries(isRecord(record.commands) ? record.commands : {})) {
    if (commandName(command) !== command) {
      problems.push(`${JSON.stringify(command)} is not written as PATH finds it: write ${JSON.stringify(commandName(command))}`);
    }
    if (!/^[A-Za-z0-9_][\w.+-]*$/.test(command)) {
      problems.push(
        `${JSON.stringify(command)} is not a command a script can run: a name has word characters only (round 13), no space, ` +
          "no hidden or look-alike character, which a script would split or read as another",
      );
    }
    if (SHADOWING.includes(commandName(command))) {
      problems.push(`${JSON.stringify(command)} is never a package's to install, so no owner may be listed for it`);
    }
    if (SHELL_WORDS.includes(commandName(command))) {
      problems.push(
        `${JSON.stringify(command)} is the shell's own, which the shell runs before PATH: the owners file lists programs only, ` +
          "so that no script runs a shell word it lists (trap foo EXIT runs foo)",
      );
    }
    if (!Array.isArray(owners) || owners.some((owner) => typeof owner !== "string" || !PACKAGE_NAME.test(owner))) {
      problems.push(`${JSON.stringify(command)}'s owners are not a list of package names: ${JSON.stringify(owners)}`);
    } else if (new Set(owners).size !== owners.length) {
      problems.push(`${JSON.stringify(command)} lists an owner twice`);
    }
  }
  return problems;
}

/**
 * What is wrong with the commands the app's lockfiles install, one sentence each: in each package directory
 * (release.config.jsonc, packageDirectories), each command a package installs that is one of SHADOWING, or one of the
 * owners file's commands from a package that is not among its owners (`shadowingCommands`); the owners file itself,
 * missing or not as `commandOwnersProblems` wants it; (round 10) each package directory's scripts, against the
 * allowlist of `scriptProblems`, so that CI refuses a script before npm runs it; and (round 12) any npm-shrinkwrap.json
 * in a package directory, or anywhere in `tracked`: npm ci installs from it before package-lock.json, which is the
 * lockfile read here; and (round 13) the checker its Vitest and Vite config files set (`configCheckerProblems`). With no owners file to read, the eighteen are still refused, and every script that runs a
 * command is too. A lockfile or a package.json that is missing is installScriptProblems' to name.
 *
 * @param {string} root The repository's root.
 * @param {string[]} directories The package directories, relative to it; "." is the root.
 * @param {string[]} [tracked] Every file git tracks, relative to it, when the caller has the list.
 * @returns {string[]}
 */
export function commandProblems(root, directories, tracked = []) {
  /** @type {string[]} */
  const problems = [];
  const shrinkwraps = new Set(tracked.filter((path) => isShrinkwrap(path.split("/").pop() ?? "")));
  for (const dir of directories) {
    for (const name of listing(join(root, dir)).filter(isShrinkwrap)) {
      shrinkwraps.add(dir === "." ? name : posix.join(dir, name));
    }
  }
  for (const path of [...shrinkwraps].sort()) {
    problems.push(`${path}: npm ci installs from it before package-lock.json, the lockfile this check reads: remove it`);
  }
  /** @type {Record<string, unknown>} */
  let owners = {};
  const file = join(root, OWNERS_FILE);
  if (!existsSync(file)) {
    problems.push(
      `there is no ${OWNERS_FILE}, which names each command the app's toolchain runs with the packages that may install ` +
        'it: write one (docs/DELIVERY.md, "Commands packages install")',
    );
  } else {
    const text = readFileSync(file, "utf8");
    /** @type {unknown} */
    let read;
    try {
      read = JSON.parse(text);
    } catch (error) {
      problems.push(`${OWNERS_FILE} is not JSON (${error instanceof Error ? error.message : String(error)})`);
    }
    if (read !== undefined) {
      const found = commandOwnersProblems(text, read);
      problems.push(...found.map((problem) => `${OWNERS_FILE}: ${problem}`));
      if (found.length === 0 && isRecord(read) && isRecord(read.commands)) {
        owners = read.commands;
      }
    }
  }
  for (const dir of directories) {
    const at = dir === "." ? "package-lock.json" : `${dir}/package-lock.json`;
    const path = join(root, dir, "package-lock.json");
    if (!existsSync(path)) {
      continue;
    }
    try {
      problems.push(...shadowingCommands(JSON.parse(readFileSync(path, "utf8")), owners).map((problem) => `${at}: ${problem}`));
    } catch (error) {
      problems.push(`${at}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // Round 10: each package directory's scripts, against the allowlist, before npm runs any of them.
  const owned = Object.keys(owners);
  for (const dir of directories) {
    const at = dir === "." ? "package.json" : `${dir}/package.json`;
    const path = join(root, dir, "package.json");
    if (!existsSync(path)) {
      continue;
    }
    /** @type {unknown} */
    let read;
    try {
      read = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      problems.push(`${at}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const scripts = isRecord(read) ? read.scripts : undefined;
    if (scripts === undefined) {
      continue;
    }
    if (!isRecord(scripts)) {
      problems.push(`${at}: its scripts are not an object`);
      continue;
    }
    const folder = (/** @type {string} */ other) => directories.some((each) => posix.join(each) === posix.join(dir, other));
    // A file in the repository, as it is: not a link out of it or into node_modules.
    const file = (/** @type {string} */ other) => {
      const path = join(root, dir, other);
      if (!existsSync(path)) {
        return false;
      }
      const real = realpathSync(path);
      return real.startsWith(`${realpathSync(root)}${sep}`) && !real.split(sep).includes("node_modules") && statSync(real).isFile();
    };
    for (const [name, script] of Object.entries(scripts)) {
      if (typeof script !== "string") {
        problems.push(`${at} ${JSON.stringify(name)}: is not a string`);
        continue;
      }
      problems.push(...scriptProblems(script, { owned, folder, file }).map((problem) => `${at} ${JSON.stringify(name)}: ${problem}`));
    }
  }
  // Round 13: the checker Vitest's typecheck starts, as its config files set it.
  for (const dir of directories) {
    for (const name of listing(join(root, dir)).filter((each) => VITEST_CONFIG_FILE.test(each)).sort()) {
      const at = dir === "." ? name : `${dir}/${name}`;
      try {
        problems.push(...configCheckerProblems(readFileSync(join(root, dir, name), "utf8"), owned).map((problem) => `${at}: ${problem}`));
      } catch (error) {
        problems.push(`${at}: cannot be read (${error instanceof Error ? error.message : String(error)}), so its typecheck checker could not be judged`);
      }
    }
  }
  return problems;
}
