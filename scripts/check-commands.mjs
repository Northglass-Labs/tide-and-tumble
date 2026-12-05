#!/usr/bin/env node
/**
 * node scripts/check-commands.mjs
 *
 * The command check, run with node directly (the app template's ADR-012, rounds 8 and 9): CI runs it before
 * `npm run verify`, where npm puts node_modules/.bin first on PATH, so a `node` a package installed there could stand in
 * for the one that checks it. Every package-lock.json git tracks is read against scripts/command-owners.json with
 * scripts/lib/commands.mjs, a copy of the template's: `node`, its package managers, the shells, `env`, `git` and Python
 * from no package, and each command the owners file lists from its owners only; and (round 10) each of those package
 * directories' scripts against the template's allowlist, so CI refuses a script before npm runs it; and (round 12) any
 * npm-shrinkwrap.json git tracks, which npm ci would install from instead of package-lock.json; and (round 13) the shrinkwrap in
 * any letter case and under NFKC, and the checker the Vitest and Vite config files set (`configCheckerProblems`, read by
 * commandProblems from each package directory). Prints one JSON line;
 * exits 1 with every problem, one sentence each.
 */
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { commandProblems } from "./lib/commands.mjs";

/** The repository this script is in: one folder up. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

const listed = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" });
/** @type {string[]} */
let problems = [];
/** @type {string[]} */
let directories = [];
if (listed.status !== 0) {
  problems = [`git could not list the files it tracks here (${String(listed.stderr).trim() || `status ${listed.status}`}), so the lockfiles could not be found`];
} else {
  const tracked = listed.stdout.split("\0").filter(Boolean);
  directories = tracked
    .filter((path) => path === "package-lock.json" || path.endsWith("/package-lock.json"))
    .map((path) => (path === "package-lock.json" ? "." : dirname(path)));
  // Round 12: and any npm-shrinkwrap.json git tracks, which npm ci would install from instead.
  problems = directories.includes(".") ? commandProblems(ROOT, directories, tracked) : ["git tracks no package-lock.json at the repository's root"];
}
if (problems.length > 0) {
  console.log(JSON.stringify({ ok: false, problems }));
  for (const problem of problems) {
    process.stderr.write(`check-commands: ${problem}\n`);
  }
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({ ok: true, lockfiles: directories.map((dir) => (dir === "." ? "package-lock.json" : `${dir}/package-lock.json`)) }));
}
