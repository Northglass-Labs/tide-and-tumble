// A copy of the app template's release module file scripts/release/lib/commands.mjs at b420070 (its ADR-012, round 8),
// with its test as test/scripts/command-rules.test.ts. This repository does not carry the module yet; when it adopts
// it, the module's copy replaces this one. Change it in the template first. Its owners are in scripts/command-owners.json.
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

/**
 * Commands a package must not install unless it is the command's owner (the bypass review of the merge jobs, 2026-12).
 * npm links each package's `bin` into node_modules/.bin and puts that folder first on PATH for every npm script, so a
 * dependency whose only feature is `bin: { node: "shim.sh" }` runs in Node's place in `npm run build` (Vite starts
 * with `env node`), with the build's environment, and needs no install script.
 *
 * These sixteen are never a package's to install, whatever the owners file says: Node and its package managers, the
 * shells, `env`, Git and Python.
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
    // The owners never let a package install one of the sixteen.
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

/** Words that run another command the first word of a script's command does not name. */
const RUNS_ANOTHER = ["eval", "exec", "xargs"];

/**
 * The commands a package script runs by name, as the owners file's test reads them: the first word of each command,
 * after its variables (`NAME=value`), split on `&&`, `||`, `;` and `|`; and what in the script could hide a command
 * from that reading (round 9, the round-8 review), one phrase each: a lone `&` (a command sent to the background, or a
 * redirection such as `2>&1`), a newline, `$(`, a backtick, a shell's `-c`, `node -e` (`--eval`, `-p`, `--print`),
 * `npx` or `npm exec`, `eval`, `exec` or `xargs` as a command, and `find` with `-exec`, `-execdir`, `-ok` or `-okdir`.
 * A script with any of these is refused, rather than read in part.
 *
 * @param {string} script
 * @returns {{ commands: string[], hidden: string[] }}
 */
export function scriptCommands(script) {
  const text = String(script);
  /** @type {string[]} */
  const hidden = [];
  if (/[\r\n]/.test(text)) {
    hidden.push("a newline");
  }
  if (/(?<!&)&(?!&)/.test(text)) {
    hidden.push("a lone &");
  }
  if (text.includes("$(")) {
    hidden.push("$(");
  }
  if (text.includes("`")) {
    hidden.push("a backtick");
  }
  if (/(?:^|[\s;&|(])(?:sh|bash|zsh|dash)\s+(?:-[A-Za-z]+\s+)*-[A-Za-z]*c[A-Za-z]*(?:\s|$)/.test(text)) {
    hidden.push("a shell's -c");
  }
  if (/(?:^|[\s;&|(])(?:node|nodejs)\s+(?:-e|--eval|-p|--print)(?:[\s=]|$)/.test(text)) {
    hidden.push("node -e");
  }
  if (/(?:^|[\s;&|(])(?:npx|npm\s+(?:exec|x))(?:\s|$)/.test(text)) {
    hidden.push("npx or npm exec");
  }
  if (/(?:^|[\s;&|(])find\s(?:[^;&|]*\s)?-(?:exec|execdir|ok|okdir)(?:\s|$)/.test(text)) {
    hidden.push("find -exec");
  }
  /** @type {string[]} */
  const commands = [];
  for (const segment of text.split(/&&|\|\||[;|]/)) {
    const words = segment.trim().split(/\s+/).filter(Boolean);
    while (words.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0] ?? "")) {
      words.shift();
    }
    const [first] = words;
    if (first !== undefined) {
      commands.push(first);
      if (RUNS_ANOTHER.includes(first) && !hidden.includes("eval, exec or xargs")) {
        hidden.push("eval, exec or xargs");
      }
    }
  }
  return { commands, hidden };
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
 * the sixteen, and its owners a list of package names, each once (an empty list: no package may install it).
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
    if (SHADOWING.includes(commandName(command))) {
      problems.push(`${JSON.stringify(command)} is never a package's to install, so no owner may be listed for it`);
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
 * owners file's commands from a package that is not among its owners (`shadowingCommands`); and the owners file
 * itself, missing or not as `commandOwnersProblems` wants it. With no owners file to read, the sixteen are still
 * refused. A lockfile that is missing is installScriptProblems' to name.
 *
 * @param {string} root The repository's root.
 * @param {string[]} directories The package directories, relative to it; "." is the root.
 * @returns {string[]}
 */
export function commandProblems(root, directories) {
  /** @type {string[]} */
  const problems = [];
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
  return problems;
}
