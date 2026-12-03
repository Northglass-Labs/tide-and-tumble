import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { commandProblems, OWNERS_FILE, SHADOWING } from "../../scripts/lib/commands.mjs";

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

  it("lists every command a package script runs by name, but Node's, its package managers', the shells' and their builtins", () => {
    const BUILTINS = ["test", "[", "true", "false", "echo", "cd", "exit", "export", "set", "printf", ":"];
    const named = new Set<string>();
    for (const file of tracked().filter((path) => (path === "package.json" || path.endsWith("/package.json")) && !path.includes("fixtures/"))) {
      const scripts = (JSON.parse(read(file)) as { scripts?: Record<string, string> }).scripts ?? {};
      for (const script of Object.values(scripts)) {
        for (const segment of script.split(/&&|\|\||[;|]/)) {
          const words = segment.trim().split(/\s+/).filter(Boolean);
          while (words.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!)) {
            words.shift();
          }
          const [first, second] = words;
          if (first !== undefined) {
            named.add(first);
            if (first === "npx" && second !== undefined) {
              named.add(second);
            }
          }
        }
      }
    }
    expect([...named].filter((command) => !SHADOWING.includes(command) && !BUILTINS.includes(command) && !(command in owners())).sort()).toEqual([]);
  });

  it("finds no tracked lockfile whose package installs a command another runs, but from its owner", () => {
    const directories = tracked()
      .filter((path) => path === "package-lock.json" || path.endsWith("/package-lock.json"))
      .map((path) => (path === "package-lock.json" ? "." : dirname(path)));
    expect(directories).toContain(".");
    expect(commandProblems(ROOT, directories)).toEqual([]);
  });
});
