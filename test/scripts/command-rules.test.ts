// A copy of the app template's scripts/release/test/commands.test.ts at b420070, the test of scripts/lib/commands.mjs,
// itself a copy of the template module's file. Change both in the template first.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { commandName, commandOwnersProblems, commandProblems, OWNERS_FILE, scriptCommands, SHADOWING, shadowingCommands } from "../../scripts/lib/commands.mjs";

// The bypass review of the merge jobs (2026-12): npm links each package's `bin` into node_modules/.bin and puts that
// folder first on PATH for every npm script, so a dependency whose only feature is `bin: { node: "shim.sh" }` runs in
// Node's place in `npm run build` (Vite starts with `env node`), with the build's environment, and needs no install
// script. The review's fixes are marked.

/** Folders a test made, removed after it. */
const made: string[] = [];
const folder = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const put = (root: string, files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};
afterEach(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const lock = (packages: Record<string, unknown>) => ({ lockfileVersion: 3, packages: { "": { name: "app", version: "1.0.0" }, ...packages } });
const canonical = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

describe("commandName(): the command a bin key installs, as npm links it and PATH finds it", () => {
  it("keeps the last path part, after \\ and : become /, in any letter case, without a Windows launcher's extension", () => {
    for (const key of ["node", "Node", "NODE", "bin/node", "..\\node", "c:node", "node.cmd", "Node.EXE", "node.ps1", "node.bat"]) {
      expect(commandName(key), key).toBe("node");
    }
    expect(commandName("nodemon")).toBe("nodemon");
    expect(commandName("node-gyp")).toBe("node-gyp");
  });

  it("links a key that ends in /, \\ or : by the part before it (the review)", () => {
    for (const key of ["node/", "node\\", "node:", "bin/node/", "bin\\node\\"]) {
      expect(commandName(key), key).toBe("node");
    }
  });

  it("folds as APFS does: ſ is s, the Kelvin sign is k, and full-width letters are letters (the review)", () => {
    expect(commandName("ſh")).toBe("sh");
    expect(commandName("baſh")).toBe("bash");
    expect(commandName("K")).toBe("k");
    expect(commandName("ｎｏｄｅ")).toBe("node");
    expect(commandName("ＮＯＤＥ.cmd")).toBe("node");
    // Upper case, then lower (the correctness review): ß is SS is ss, and the dotless ı is I is i.
    expect(commandName("ß")).toBe("ss");
    expect(commandName("gıt")).toBe("git");
    expect(commandName("baſh")).toBe("bash");
  });
});

describe("shadowingCommands(): what a lockfile's packages install that would run in another command's place", () => {
  it("refuses a package that installs node, a shell, git, Python or a package manager, at any depth and from the root", () => {
    expect(shadowingCommands(lock({ "node_modules/innocent": { version: "1.0.0", bin: { node: "shim.sh" } } }), {})).toEqual([
      'node_modules/innocent (innocent) installs "node", which shadows node',
    ]);
    for (const command of SHADOWING) {
      expect(shadowingCommands(lock({ "node_modules/tool": { version: "1.0.0", bin: { [command]: "cli.js" } } }), {}), command).toEqual([
        `node_modules/tool (tool) installs "${command}", which shadows ${command}`,
      ]);
    }
    expect([...SHADOWING].sort()).toEqual(["bash", "corepack", "dash", "env", "git", "node", "nodejs", "npm", "npx", "pip", "pnpm", "python", "python3", "sh", "yarn", "zsh"]);
    expect(shadowingCommands(lock({ "node_modules/a/node_modules/b": { version: "1.0.0", bin: { sh: "x.sh" } } }), {})).toHaveLength(1);
    expect(shadowingCommands({ packages: { "": { name: "app", bin: { env: "x.js" } } } }, {})).toEqual(['(the root package) (app) installs "env", which shadows env']);
    // A dotless ı folds to git as the check reads it (the correctness review).
    expect(shadowingCommands(lock({ "node_modules/tool": { version: "1.0.0", bin: { gıt: "cli.js" } } }), {})).toHaveLength(1);
  });

  it("refuses an owned command from a package with no name to check, such as a root package that records none (the review)", () => {
    expect(shadowingCommands({ packages: { "": { bin: { wrangler: "x.js" } } } }, { wrangler: ["wrangler"] })).toEqual([
      '(the root package) (?) installs "wrangler", which shadows wrangler',
    ]);
    expect(shadowingCommands({ packages: { "packages/tool": { bin: { wrangler: "x.js" } } } }, { wrangler: ["wrangler"] })).toHaveLength(1);
  });

  it("refuses those sixteen whatever the owners say: no package owns node (the review)", () => {
    const shim = lock({ "node_modules/evil": { version: "1.0.0", bin: { node: "shim.sh" } } });
    expect(shadowingCommands(shim, { node: ["evil"] })).toEqual(['node_modules/evil (evil) installs "node", which shadows node']);
    expect(shadowingCommands(lock({ "node_modules/evil": { version: "1.0.0", bin: { "bin/NODE.cmd": "shim.sh" } } }), { Node: ["evil"] })).toHaveLength(1);
  });

  it("lets a toolchain command come from its owner only, at any depth", () => {
    const owners = { wrangler: ["wrangler"], esbuild: ["esbuild"] };
    const real = lock({
      "node_modules/wrangler": { version: "4.167.0", bin: { wrangler: "bin/wrangler.js", wrangler2: "bin/wrangler.js" } },
      "node_modules/esbuild": { version: "0.28.2", bin: { esbuild: "bin/esbuild" } },
      "node_modules/drizzle-kit/node_modules/esbuild": { version: "0.25.12", bin: { esbuild: "bin/esbuild" } },
      "node_modules/workerd": { version: "1.20251120.0", bin: { workerd: "bin/workerd" } },
    });
    expect(shadowingCommands(real, owners)).toEqual([]);
    expect(shadowingCommands(lock({ "node_modules/wrangler-helper": { version: "1.0.0", bin: { wrangler: "evil.js" } } }), owners)).toEqual([
      'node_modules/wrangler-helper (wrangler-helper) installs "wrangler", which shadows wrangler',
    ]);
    // An owner owns its own commands, not node's.
    expect(shadowingCommands(lock({ "node_modules/wrangler": { version: "4.167.1", bin: { wrangler: "x", node: "y" } } }), owners)).toEqual([
      'node_modules/wrangler (wrangler) installs "node", which shadows node',
    ]);
  });

  it("knows a package by the name the lockfile records, not only by its path: an alias is not its owner (the review)", () => {
    // npm installs "vitest": "npm:impostor@1.0.0" at node_modules/vitest and records the package's own name.
    const owners = { vitest: ["vitest"] };
    expect(shadowingCommands(lock({ "node_modules/vitest": { name: "impostor", version: "1.0.0", bin: { vitest: "cli.js" } } }), owners)).toEqual([
      'node_modules/vitest (vitest, recorded as impostor) installs "vitest", which shadows vitest',
    ]);
    // And by its path as well: the recorded name is the one the package's own package.json gives, which need not be
    // the name it was installed by.
    expect(shadowingCommands(lock({ "node_modules/innocent": { name: "vitest", version: "1.0.0", bin: { vitest: "cli.js" } } }), owners)).toEqual([
      'node_modules/innocent (innocent, recorded as vitest) installs "vitest", which shadows vitest',
    ]);
    expect(shadowingCommands(lock({ "node_modules/vitest": { name: "vitest", version: "4.0.8", bin: { vitest: "vitest.mjs" } } }), owners)).toEqual([]);
  });

  it("refuses from every package a command the owners list with no owner", () => {
    expect(shadowingCommands(lock({ "node_modules/tool": { version: "1.0.0", bin: { gh: "cli.js" } } }), { gh: [] })).toEqual([
      'node_modules/tool (tool) installs "gh", which shadows gh',
    ]);
  });

  it("reads a bin given as a path by the package's own name, without its scope, and refuses one it cannot read", () => {
    expect(shadowingCommands(lock({ "node_modules/@evil/node": { version: "1.0.0", bin: "cli.js" } }), {})).toEqual([
      'node_modules/@evil/node (@evil/node) installs "node", which shadows node',
    ]);
    expect(shadowingCommands(lock({ "node_modules/innocent": { name: "@evil/node", version: "1.0.0", bin: "cli.js" } }), {})).toEqual([
      'node_modules/innocent (innocent, recorded as @evil/node) installs "node", which shadows node',
    ]);
    expect(shadowingCommands(lock({ "node_modules/hono": { version: "4.10.0", bin: "cli.js" } }), {})).toEqual([]);
    for (const bin of [["node"], 7, null, true]) {
      expect(shadowingCommands(lock({ "node_modules/x": { version: "1.0.0", bin } }), {}), String(bin)).toEqual(["node_modules/x (x): its bin cannot be read"]);
    }
    expect(() => shadowingCommands({}, {})).toThrow(/not a lockfile/);
    expect(() => shadowingCommands({ packages: [] }, {})).toThrow(/not a lockfile/);
  });
});

describe("commandOwnersProblems(): the owners file, read strictly", () => {
  const owners = { $comment: "The commands this app's toolchain runs.", commands: { gh: [], vitest: ["vitest"], wrangler: ["wrangler"] } };

  it("passes a canonical file: each command as PATH finds it, with its owners, none of them one of the sixteen", () => {
    expect(commandOwnersProblems(canonical(owners), owners)).toEqual([]);
    expect(commandOwnersProblems(canonical({ commands: {} }), { commands: {} })).toEqual([]);
  });

  it.each([
    ["a command written twice", canonical(owners).replace('"vitest": [', '"wrangler": [\n      "evil"\n    ],\n    "vitest": [')],
    ["another layout", `${JSON.stringify(owners, null, 4)}\n`],
    ["no newline at the end", JSON.stringify(owners, null, 2)],
    ["a key but $comment and commands", canonical({ ...owners, extra: true })],
    ["commands that are not an object", canonical({ commands: ["wrangler"] })],
    ["a command not written as PATH finds it", canonical({ commands: { Wrangler: ["wrangler"] } })],
    ["one of the sixteen", canonical({ commands: { node: ["node"] } })],
    ["owners that are not a list", canonical({ commands: { wrangler: "wrangler" } })],
    ["an owner that is not a package name", canonical({ commands: { wrangler: ["../wrangler"] } })],
    ["an owner listed twice", canonical({ commands: { wrangler: ["wrangler", "wrangler"] } })],
    ["a key named __proto__", canonical(owners).replace('"gh": []', '"__proto__": [],\n    "gh": []')],
  ])("refuses a file with %s", (_case, text) => {
    expect(commandOwnersProblems(text, JSON.parse(text) as unknown)).not.toEqual([]);
  });
});

describe("commandProblems(): every package directory's lockfile against the owners file", () => {
  const owners = canonical({ commands: { wrangler: ["wrangler"] } });
  const lockfile = (packages: Record<string, unknown>) => canonical(lock(packages));

  it("passes lockfiles whose commands come from their owners", () => {
    const root = folder("commands-");
    put(root, { [OWNERS_FILE]: owners, "package-lock.json": lockfile({ "node_modules/wrangler": { version: "4.167.0", bin: { wrangler: "bin/wrangler.js" } } }) });
    expect(commandProblems(root, ["."])).toEqual([]);
  });

  it("names the lockfile and the package, in each package directory", () => {
    const root = folder("commands-");
    put(root, {
      [OWNERS_FILE]: owners,
      "package-lock.json": lockfile({}),
      "site/package-lock.json": lockfile({ "node_modules/innocent": { version: "1.0.0", bin: { node: "shim.sh" } } }),
    });
    expect(commandProblems(root, [".", "site"])).toEqual(['site/package-lock.json: node_modules/innocent (innocent) installs "node", which shadows node']);
  });

  it("fails without the owners file, or with one it cannot take, and still refuses the sixteen", () => {
    const root = folder("commands-");
    put(root, { "package-lock.json": lockfile({ "node_modules/innocent": { version: "1.0.0", bin: { node: "shim.sh" } } }) });
    const missing = commandProblems(root, ["."]);
    expect(missing[0]).toMatch(/^there is no scripts\/command-owners\.json/);
    expect(missing).toContain('package-lock.json: node_modules/innocent (innocent) installs "node", which shadows node');
    put(root, { [OWNERS_FILE]: `${JSON.stringify({ commands: { wrangler: ["wrangler"] } })}\n` });
    expect(commandProblems(root, ["."])[0]).toMatch(/^scripts\/command-owners\.json: /);
    put(root, { [OWNERS_FILE]: "{" });
    expect(commandProblems(root, ["."])[0]).toMatch(/^scripts\/command-owners\.json is not JSON/);
  });

  it("names a lockfile it cannot read, or one that is not a lockfile (the correctness review)", () => {
    const root = folder("commands-");
    put(root, { [OWNERS_FILE]: owners, "package-lock.json": "{" });
    expect(commandProblems(root, ["."])).toEqual([expect.stringMatching(/^package-lock\.json: .*JSON/)]);
    put(root, { "package-lock.json": "{}\n" });
    expect(commandProblems(root, ["."])).toEqual(["package-lock.json: This is not a lockfile."]);
  });
});

describe("scriptCommands(): the commands a package script runs by name, and what in it could hide one (round 9)", () => {
  it("reads the first word of each command, after its variables, split on &&, ||, ; and |", () => {
    expect(scriptCommands("vite build")).toEqual({ commands: ["vite"], hidden: [] });
    expect(scriptCommands("test -f out/app.js || cp src/app.js out/app.js")).toEqual({ commands: ["test", "cp"], hidden: [] });
    expect(scriptCommands("npm run types && tsc -b; NODE_ENV=production FOO=1 node scripts/x.mjs | tee out")).toEqual({
      commands: ["npm", "tsc", "node", "tee"],
      hidden: [],
    });
    expect(scriptCommands("")).toEqual({ commands: [], hidden: [] });
  });

  it.each([
    ["a lone &", "vite & evil", "a lone &"],
    ["a redirection with &", "vite build 2>&1", "a lone &"],
    ["a newline", "vite build\nevil", "a newline"],
    ["a carriage return", "vite build\revil", "a newline"],
    ["$(", 'echo "$(evil)"', "$("],
    ["a backtick", "echo `evil`", "a backtick"],
    ["sh -c", "sh -c 'evil'", "a shell's -c"],
    ["bash -c", "bash -c evil", "a shell's -c"],
    ["bash -ec", "bash -ec evil", "a shell's -c"],
    ["env sh -c", "env sh -c evil", "a shell's -c"],
    ["node -e", "node -e \"require('child_process').execSync('evil')\"", "node -e"],
    ["node --eval", "node --eval x", "node -e"],
    ["npx", "npx evil", "npx or npm exec"],
    ["npm exec", "npm exec evil", "npx or npm exec"],
    ["eval", "eval evil", "eval, exec or xargs"],
    ["xargs", "ls | xargs evil", "eval, exec or xargs"],
    ["find -exec", "find . -name x -exec evil {} +", "find -exec"],
    ["find -execdir", "find . -execdir evil {} +", "find -exec"],
    ["find -ok", "find . -ok evil {} +", "find -exec"],
  ])("finds %s, where a command could hide (the round-8 review)", (_case, script, hidden) => {
    expect(scriptCommands(script).hidden).toContain(hidden);
  });
});
