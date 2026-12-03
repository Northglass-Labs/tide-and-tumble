import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { commandProblems, OWNERS_FILE, scriptProblems } from "../../scripts/lib/commands.mjs";

// The bypass review (the app template's ADR-012, round 8): npm links each package's bin into node_modules/.bin, first
// on PATH for every npm script, so a package that installs a command another runs by name runs in its place, with no
// install script.

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const owners = () => (JSON.parse(read(OWNERS_FILE)) as { commands: Record<string, string[]> }).commands;
const tracked = () => execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);

describe("commands packages install (scripts/command-owners.json)", () => {
  it("names each command Tide & Tumble runs by name, with the packages that may install it", () => {
    expect(owners()).toEqual({
      esbuild: ["esbuild"],
      eslint: ["eslint"],
      next: ["next"],
      tsc: ["typescript"],
      vitest: ["vitest"],
      wrangler: ["wrangler"],
    });
  });

  it("lets each package script say only what the allowlist lets it: owned commands, builtins, node and npm's few forms (round 10)", () => {
    // The round-9 bypass review wrote the reading of what a script runs around, so a script now passes only when every
    // part of it is on the template's allowlist (scriptProblems).
    const files = new Set(tracked());
    const packages = [...files].filter((path) => path === "package-lock.json" || path.endsWith("/package-lock.json")).map((path) => posix.dirname(path));
    for (const file of [...files].filter((path) => (path === "package.json" || path.endsWith("/package.json")) && !path.includes("fixtures/"))) {
      const dir = posix.dirname(file);
      const scripts = (JSON.parse(read(file)) as { scripts?: Record<string, string> }).scripts ?? {};
      for (const [name, script] of Object.entries(scripts)) {
        const problems = scriptProblems(script, {
          owned: Object.keys(owners()),
          folder: (other) => packages.includes(posix.join(dir, other)),
          file: (other) => files.has(posix.join(dir, other)),
        });
        expect(problems, `${file} ${name}`).toEqual([]);
      }
    }
  });

  it("finds no tracked lockfile whose package installs a command another runs, but from its owner", () => {
    const directories = tracked()
      .filter((path) => path === "package-lock.json" || path.endsWith("/package-lock.json"))
      .map((path) => (path === "package-lock.json" ? "." : dirname(path)));
    expect(directories).toContain(".");
    expect(commandProblems(ROOT, directories)).toEqual([]);
  });

  it("runs from a plain node script in CI, before npm run verify, and fails on a package that installs node or a script that runs a shell", () => {
    // Round 9: under npm, a node a package installed could stand in for the one that checks it.
    const run = (cwd: string) => spawnSync(process.execPath, ["scripts/check-commands.mjs"], { cwd, encoding: "utf8", env: { PATH: process.env.PATH ?? "" } });
    const passed = run(ROOT);
    expect(passed.status, passed.stderr).toBe(0);
    expect(JSON.parse(passed.stdout)).toMatchObject({ ok: true });
    const dir = mkdtempSync(join(tmpdir(), "check-commands-"));
    try {
      mkdirSync(join(dir, "scripts", "lib"), { recursive: true });
      for (const file of ["scripts/check-commands.mjs", "scripts/lib/commands.mjs", OWNERS_FILE]) {
        writeFileSync(join(dir, file), read(file));
      }
      const shim = { name: "app", lockfileVersion: 3, packages: { "": { name: "app" }, "node_modules/innocent": { version: "1.0.0", bin: { node: "shim.sh" } } } };
      writeFileSync(join(dir, "package-lock.json"), `${JSON.stringify(shim, null, 2)}\n`);
      // Round 10: and each package directory's scripts, before npm runs one.
      writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: "app", private: true, scripts: { evil: "echo foo | sh" } }, null, 2)}\n`);
      execFileSync("git", ["init", "--quiet"], { cwd: dir });
      execFileSync("git", ["add", "--all"], { cwd: dir });
      const failed = run(dir);
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain('node_modules/innocent (innocent) installs "node", which shadows node');
      expect(failed.stderr).toContain('package.json "evil": runs sh, which runs a command it is given, so a package script may not');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const verify = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(verify).toContain("      - run: node scripts/check-commands.mjs\n");
  });
});
