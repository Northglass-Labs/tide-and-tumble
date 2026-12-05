// A copy of the app template's scripts/release/test/commands.test.ts at 71c05b2, the test of scripts/lib/commands.mjs,
// itself a copy of the template module's file. Change both in the template first.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BUILTINS, commandName, commandOwnersProblems, commandProblems, configCheckerProblems, OWNERS_FILE, scriptProblems, SHADOWING, SHELL_WORDS, shadowingCommands } from "../../scripts/lib/commands.mjs";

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
const put = (root: string, files: Record<string, string | null>) => {
  for (const [path, text] of Object.entries(files)) {
    if (text === null) {
      rmSync(join(root, path), { force: true });
    } else {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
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
    expect([...SHADOWING].sort()).toEqual(["bash", "corepack", "dash", "env", "git", "node", "nodejs", "npm", "npx", "open", "pip", "pnpm", "python", "python3", "sh", "xdg-open", "yarn", "zsh"]);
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

  it("refuses those eighteen whatever the owners say: no package owns node (the review)", () => {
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

  it("passes a canonical file: each command as PATH finds it, with its owners, none of them one of the eighteen", () => {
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
    ["one of the eighteen", canonical({ commands: { node: ["node"] } })],
    // Round 11: the shell runs its own words before PATH, and trap runs another command, so no owners file lists one.
    ["trap, the shell's own", canonical({ commands: { trap: [] } })],
    ["cd, the shell's own", canonical({ commands: { cd: [] } })],
    ["export, the shell's own", canonical({ commands: { export: [] } })],
    ["echo, the shell's own", canonical({ commands: { echo: [] } })],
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

  it("fails without the owners file, or with one it cannot take, and still refuses the eighteen", () => {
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

describe("scriptProblems(): what a package script may say, an allowlist (round 10, the round-9 bypass review)", () => {
  // The round-9 bypass review wrote each of round 9's refusals around, and found more forms that were never on its list,
  // proving each in a scratch app where npm run ran a dependency's unlisted foo. A package script now passes only when
  // every part of it is on this list.
  const owned = ["cp", "find", "rm", "tsc", "tsx", "vite", "vitest", "wrangler"];
  const files = ["scripts/build.mjs", "tests/smoke/end-to-end.mjs", "scripts/old.cjs", "scripts/plain.js", "tests/engine.test.ts"];
  const here = { owned, folder: (path: string) => path === "worker", file: (path: string) => files.includes(path) };
  const problems = (script: string) => scriptProblems(script, here);

  it("passes owned commands, shell builtins, a repository script under node, and npm's own few forms", () => {
    for (const script of [
      "",
      "vite build",
      "test -f out/app.js || cp src/app.js out/app.js",
      "npm run types && tsc -b; vite build | wrangler deploy --dry-run --var APP_ORIGIN:http://localhost:4183",
      "node scripts/build.mjs --check && node tests/smoke/end-to-end.mjs a=b:c/d@e+g,h && node scripts/old.cjs && node scripts/plain.js",
      "npm run test:engine && npm test && npm ci --ignore-scripts && npm --prefix worker run build",
      "find . -name x",
      // Round 11: tsx as node runs, a repository file straight after it; tsc's project by its long name; -rf is not -r.
      "tsx tests/engine.test.ts --verbose && tsc --project tsconfig.json && tsc -b && rm -rf dist && vitest run --root src",
    ]) {
      expect(problems(script), script).toEqual([]);
    }
  });

  it("lets these shell builtins run, and no other: none runs a command, and the shell finds each before PATH", () => {
    expect(BUILTINS).toEqual(["echo", "false", "test", "true"]);
    // Round 12: printf -v NAME sets a variable in bash, so printf is no longer among them.
    expect(problems("printf -v NODE_OPTIONS x")).toContainEqual(expect.stringContaining("runs printf, the shell's own"));
    for (const builtin of BUILTINS) {
      expect(problems(`${builtin} x`), builtin).toEqual([]);
    }
    // cd would let npm run and node run another package's scripts and files: cd node_modules/x && npm run y.
    expect(problems("cd node_modules/x && npm run y")).toContainEqual(expect.stringContaining("runs cd, the shell's own"));
    // rm, mkdir and cp are programs a package could install in their place: they run only as owned commands.
    expect(scriptProblems("rm -rf dist", { ...here, owned: ["cp"] })).toEqual([`runs rm, which is neither in ${OWNERS_FILE} nor a shell builtin (echo, false, test, true)`]);
    expect(problems("mkdir dist")).toContainEqual(expect.stringContaining("runs mkdir, which is neither"));
  });

  it.each([
    // Around round 9's refusals.
    ["node -pe", `node -pe "require('child_process').execSync('foo')"`, "node -pe x", "runs node with -pe first"],
    ["node --no-warnings -e", 'node --no-warnings -e "x"', "node --no-warnings -e x", "runs node with --no-warnings first"],
    ["node --input-type=commonjs --eval", 'node --input-type=commonjs --eval "x"', "node --input-type=commonjs --eval x", "runs node with --input-type=commonjs first"],
    ["bash -o pipefail -c", "bash -o pipefail -c foo", "bash -o pipefail -c foo", "runs bash, which"],
    ["bash --norc -c", "bash --norc -c foo", "bash --norc -c foo", "runs bash, which"],
    // Never on round 9's list.
    ["echo foo | sh", "echo foo | sh", "echo foo | sh", "runs sh, which"],
    ["env foo", "env foo", "env foo", "runs env, which"],
    ["npm init", "npm init foo", "npm init foo", "runs npm init foo:"],
    ["npm create", "npm create foo", "npm create foo", "runs npm create foo:"],
    ["npm explore", "npm explore some-package -- foo", "npm explore some-package -- foo", "runs npm explore some-package -- foo:"],
    ["npm run --script-shell", "npm run x --script-shell=foo", "npm run x --script-shell=foo", "runs npm run x --script-shell=foo:"],
    ["python3 -c", "python3 -c 'import os'", "python3 -c x", "runs python3, which"],
    ["git -c alias", "git -c alias.x=!foo x", "git -c alias.x=foo x", "runs git, which"],
    ["pnpm dlx", "pnpm dlx foo", "pnpm dlx foo", "runs pnpm, which"],
    ["yarn", "yarn foo", "yarn foo", "runs yarn, which"],
    ["NODE_OPTIONS", 'NODE_OPTIONS="--import=data:text/javascript,foo" vite build', "NODE_OPTIONS=--import=data:text/javascript,foo vite build", "sets NODE_OPTIONS"],
  ])("refuses %s, from the round-9 bypass review's table, as written and without its quotes", (_form, script, plain, why) => {
    expect(problems(script)).not.toEqual([]);
    expect(problems(plain)).toContainEqual(expect.stringContaining(why));
  });

  it.each([...SHADOWING.filter((command) => command !== "node" && command !== "npm"), ".", "builtin", "command", "doas", "eval", "exec", "gh", "nice", "nohup", "source", "sudo", "time", "timeout", "xargs"])(
    "refuses %s, which runs a command it is given, even when the owners file lists it",
    (command) => {
      expect(scriptProblems(`${command} x`, { ...here, owned: [...owned, command] })).toContainEqual(expect.stringContaining(`runs ${command}, which runs a command it is given`));
    },
  );

  it.each(["-exec", "-execdir", "-ok", "-okdir"])("refuses find %s, even when find is owned", (option) => {
    expect(problems(`find . -name x ${option} foo +`)).toContainEqual(expect.stringContaining(`runs find with ${option}`));
  });

  it.each([
    ["node alone", "node"],
    ["an option before the script", "node --test scripts/build.mjs"],
    ["a path from the current folder", "node ./scripts/build.mjs"],
    ["a path out of the repository", "node ../scripts/build.mjs"],
    ["an absolute path", "node /tmp/build.mjs"],
    ["a script that is not a repository file", "node scripts/missing.mjs"],
    ["a file Node does not run as a script", "node scripts/build.ts"],
    ["a package's file", "node node_modules/foo/index.js"],
  ])("runs node only with a repository script named straight after it: refuses %s", (_case, script) => {
    expect(problems(script)).not.toEqual([]);
  });

  it.each([
    ["npm alone", "npm"],
    ["npm run with no script", "npm run"],
    ["an option before the script", "npm run -s build"],
    ["arguments after the script", "npm run build -- --watch"],
    ["arguments after npm test", "npm test -- --watch"],
    ["npm ci without --ignore-scripts", "npm ci"],
    ["npm install", "npm install"],
    ["npm exec", "npm exec foo"],
    ["npm x", "npm x foo"],
    ["--prefix to a folder that is not another package's the check reads", "npm --prefix elsewhere run build"],
    ["--prefix into node_modules", "npm --prefix node_modules/foo run build"],
    ["--prefix out of the repository", "npm --prefix ../worker run build"],
    ["--prefix after the script", "npm run build --prefix worker"],
  ])("runs npm only as npm run <script>, npm test, npm ci --ignore-scripts or npm --prefix <package> run <script>: refuses %s", (_case, script) => {
    expect(problems(script)).not.toEqual([]);
  });

  it.each([
    ["a variable for the next command", "FOO=1 vite build", "sets FOO"],
    ["NODE_ENV", "NODE_ENV=production vite build", "sets NODE_ENV"],
    ["an npm setting", "npm_config_script_shell=foo npm run x", "sets npm_config_script_shell"],
    ["a variable alone", "PATH=foo", "sets PATH"],
  ])("sets no variable: refuses %s", (_case, script, why) => {
    expect(problems(script)).toContainEqual(expect.stringContaining(why));
  });

  it.each([`"`, "'", "$", "`", "\\", "<", ">", "(", ")", "{", "}", "[", "]", "*", "?", "~", "!", "#", "^", "%", "\n", "\r", "é", "ｖ"])(
    "refuses %j, a character a package script may not use",
    (character) => {
      expect(problems(`vite build${character}x`)).toEqual([`uses ${JSON.stringify(character)}, which a package script may not`]);
    },
  );

  it("refuses a lone &, an empty command, and any word that names a path in node_modules", () => {
    expect(problems("vite build & foo")).toContainEqual(expect.stringContaining("a lone &"));
    expect(problems("vite build 2>&1")).not.toEqual([]);
    for (const script of ["&& vite build", "vite build &&", "vite build;", "vite build || | tsc"]) {
      expect(problems(script), script).toContainEqual(expect.stringContaining("an empty command"));
    }
    expect(problems("vite build --config node_modules/foo/vite.config.js")).toContainEqual(expect.stringContaining("node_modules"));
    expect(problems("vite build --config=../node_modules/foo/x.js")).toContainEqual(expect.stringContaining("node_modules"));
    expect(problems("vite build --outDir my_node_modules")).toEqual([]);
  });
});

describe("scriptProblems(), round 11: what reaches Node, inline code, tsx, and the shell's own words (the round-10 bypass review)", () => {
  // The round-10 bypass review: % let a data: URL carry percent-encoded code through vitest's --execArgv
  // (vitest run --execArgv=--import=data:text/javascript,...), and tsx took --import=data:... the same way; vitest and
  // tsx are owned, so the allowlist passed both, and each ran anything. Proved end to end.
  const owned = ["tsc", "tsx", "vite", "vitest", "wrangler"];
  const here = { owned, folder: () => false, file: (path: string) => ["tests/engine.test.ts", "scripts/build.mjs"].includes(path) };
  const problems = (script: string) => scriptProblems(script, here);

  it.each([
    ["vitest's --execArgv, percent-encoded", "vitest run --execArgv=--import=data:text/javascript,process.exit%281%29"],
    ["vitest's --execArgv, plain", "vitest run --execArgv=--import=data:text/javascript,foo"],
    ["vitest's --execArgv, as two words", "vitest run --execArgv --import=foo"],
    ["vitest's --exec-argv", "vitest run --exec-argv=--require=foo"],
    ["vitest's pool's execArgv", "vitest run --poolOptions.forks.execArgv=--require=foo"],
    ["tsx --import=data:", "tsx --import=data:text/javascript,foo tests/engine.test.ts"],
  ])("refuses %s, from the round-10 bypass review", (_form, script) => {
    expect(problems(script)).not.toEqual([]);
  });

  it.each(["--import", "--require", "-r", "--loader", "--experimental-loader", "--inspect", "--inspect-brk", "--inspect-port", "--inspect-wait", "--eval", "-e", "-p", "--print", "--env-file", "--IMPORT"])(
    "refuses %s, an option Node takes, on any command, as name=value and as two words",
    (option) => {
      expect(problems(`vite build ${option}=foo`)).toContainEqual(expect.stringContaining(`passes ${option}`));
      expect(problems(`wrangler deploy ${option} foo`)).toContainEqual(expect.stringContaining(`passes ${option}`));
      expect(problems(`node scripts/build.mjs ${option} foo`)).toContainEqual(expect.stringContaining(`passes ${option}`));
    },
  );

  it("refuses execArgv in any spelling or place, and data: anywhere, in any case", () => {
    for (const script of ["vitest run --execArgv=x", "vitest run --EXECARGV=x", "vitest run --pool-options.threads.exec-argv=x"]) {
      expect(problems(script), script).toContainEqual(expect.stringContaining("hands options to Node"));
    }
    for (const script of ["vite build --config=data:x", "vite build --config=DATA:x", "wrangler deploy data:text/javascript,x"]) {
      expect(problems(script), script).toContainEqual(expect.stringContaining("names a data: URL"));
    }
  });

  it("runs tsx as node runs: owned, with a repository file straight after it", () => {
    expect(problems("tsx tests/engine.test.ts")).toEqual([]);
    expect(problems("tsx tests/engine.test.ts --reporter dot")).toEqual([]);
    for (const [script, why] of [
      ["tsx", "runs tsx with nothing first"],
      ["tsx -e foo", "runs tsx with -e first"],
      ["tsx --tsconfig tsconfig.json tests/engine.test.ts", "runs tsx with --tsconfig first"],
      ["tsx watch tests/engine.test.ts", "runs tsx with watch first"],
      ["tsx tests/missing.test.ts", "runs tsx tests/missing.test.ts, which is not a file in the repository"],
      ["tsx ./tests/engine.test.ts", "runs tsx with ./tests/engine.test.ts first"],
      ["tsx tests/engine.test.ts.map", "runs tsx with tests/engine.test.ts.map first"],
    ]) {
      expect(problems(script ?? ""), script).toContainEqual(expect.stringContaining(why ?? ""));
    }
    // tsx is a program a package installs: a script runs it only when the owners file lists it.
    expect(scriptProblems("tsx tests/engine.test.ts", { ...here, owned: ["vite"] })).toEqual([
      `runs tsx, which is neither in ${OWNERS_FILE} nor a shell builtin (echo, false, test, true)`,
    ]);
  });

  it("refuses the shell's own words but the five builtins, and trap with the others that run a command, even when listed", () => {
    for (const word of SHELL_WORDS.filter((each) => !BUILTINS.includes(each) && /^[\w.:-]+$/.test(each))) {
      expect(scriptProblems(`${word} foo EXIT`, { ...here, owned: [...owned, word] }), word).not.toEqual([]);
    }
    expect(scriptProblems("trap foo EXIT", { ...here, owned: [...owned, "trap"] })).toContainEqual(expect.stringContaining("runs trap, which runs a command it is given"));
    expect(scriptProblems("export NODE_OPTIONS=--require=foo && vite build", { ...here, owned: [...owned, "export"] })).toContainEqual(
      expect.stringContaining("runs export, the shell's own"),
    );
    for (const word of ["alias", "coproc", "enable", "fc", "hash", "trap"]) {
      expect(scriptProblems(`${word} foo`, { ...here, owned: [...owned, word] }), word).toContainEqual(expect.stringContaining(`runs ${word}, which runs a command it is given`));
    }
  });
});

describe("round 12: Vitest's checker, and npm-shrinkwrap.json (the round-11 bypass review)", () => {
  // The round-11 bypass review: vitest --typecheck.checker=foo starts foo by name, with tsc's arguments; and npm ci
  // installs from an npm-shrinkwrap.json beside package-lock.json, which the check did not read (a .bin/sh, proved).
  const here = { owned: ["tsc", "vite", "vitest", "vue-tsc"], folder: () => false, file: () => false };

  it("lets Vitest's typecheck start only an owned tsc or vue-tsc, the checker named in any spelling", () => {
    for (const script of ["vitest run --typecheck.checker=tsc", "vitest run --typecheck.checker vue-tsc", "vitest run --typecheck"]) {
      expect(scriptProblems(script, here), script).toEqual([]);
    }
    for (const script of [
      "vitest run --typecheck.checker=foo",
      "vitest run --typecheck.checker foo",
      "vitest run --TYPECHECK.CHECKER=foo",
      "vitest run --typecheck-checker=foo",
      "vitest run --type-check.checker=foo",
      "vitest run --typecheck.checker",
    ]) {
      expect(scriptProblems(script, here), script).toContainEqual(expect.stringContaining("Vitest starts its checker by name"));
    }
    // A checker the owners file does not list could be any package's.
    expect(scriptProblems("vitest run --typecheck.checker=vue-tsc", { ...here, owned: ["vitest"] })).toContainEqual(
      expect.stringContaining("Vitest starts its checker by name"),
    );
  });

  it("refuses an npm-shrinkwrap.json in a package directory, or anywhere git tracks one", () => {
    const root = folder("commands-");
    const owners = canonical({ commands: { vite: ["vite"] } });
    put(root, {
      [OWNERS_FILE]: owners,
      "package-lock.json": canonical(lock({})),
      "npm-shrinkwrap.json": canonical(lock({ "node_modules/innocent": { version: "1.0.0", bin: { sh: "shim.sh" } } })),
    });
    expect(commandProblems(root, ["."])).toEqual([
      "npm-shrinkwrap.json: npm ci installs from it before package-lock.json, the lockfile this check reads: remove it",
    ]);
    put(root, { "npm-shrinkwrap.json": null });
    expect(commandProblems(root, ["."], ["package-lock.json", "tools/npm-shrinkwrap.json"])).toEqual([
      "tools/npm-shrinkwrap.json: npm ci installs from it before package-lock.json, the lockfile this check reads: remove it",
    ]);
    expect(commandProblems(root, ["."], ["package-lock.json"])).toEqual([]);
  });
});

describe("commandProblems(): each package directory's scripts, against the allowlist (round 10)", () => {
  const owners = canonical({ commands: { vite: ["vite"], wrangler: ["wrangler"] } });
  const manifest = (scripts: Record<string, unknown>) => canonical({ name: "app", private: true, scripts });

  it("checks every package directory's package.json, with --prefix only to another of them, and node only to a file there", () => {
    const root = folder("commands-");
    put(root, {
      [OWNERS_FILE]: owners,
      "package-lock.json": canonical(lock({})),
      "package.json": manifest({ build: "vite build", "build:worker": "npm --prefix worker run build", smoke: "node scripts/smoke.mjs" }),
      "scripts/smoke.mjs": "",
      "worker/package-lock.json": canonical(lock({})),
      "worker/package.json": manifest({ build: "wrangler deploy --dry-run", evil: "echo foo | sh" }),
    });
    expect(commandProblems(root, [".", "worker"])).toEqual([
      'worker/package.json "evil": runs sh, which runs a command it is given, so a package script may not',
    ]);
    // worker is a package directory only when the check reads it: --prefix to one it does not is refused.
    expect(commandProblems(root, ["."])).toEqual([expect.stringMatching(/^package\.json "build:worker": runs npm --prefix worker run build: /)]);
    put(root, { "scripts/smoke.mjs": null });
    expect(commandProblems(root, [".", "worker"])).toContainEqual(expect.stringMatching(/^package\.json "smoke": runs node scripts\/smoke\.mjs, which is not a file/));
  });

  it("names a package.json it cannot read, scripts that are not an object, and a script that is not a string", () => {
    const root = folder("commands-");
    put(root, { [OWNERS_FILE]: owners, "package-lock.json": canonical(lock({})), "package.json": "{" });
    expect(commandProblems(root, ["."])).toEqual([expect.stringMatching(/^package\.json: .*JSON/)]);
    put(root, { "package.json": canonical({ scripts: ["vite build"] }) });
    expect(commandProblems(root, ["."])).toEqual(["package.json: its scripts are not an object"]);
    put(root, { "package.json": manifest({ build: ["vite", "build"] }) });
    expect(commandProblems(root, ["."])).toEqual(['package.json "build": is not a string']);
  });
});

describe("round 13: Vitest's checker set in a config file, read as the --typecheck.checker option is", () => {
  const owned = ["tsc", "vite", "vitest", "vue-tsc"];

  it("passes a config that names no checker, or an owned tsc or vue-tsc written out", () => {
    for (const text of [
      'export default defineConfig({ test: { name: "scripts" } });',
      'export default defineConfig({ test: { typecheck: { enabled: true } } });',
      'export default defineConfig({ test: { typecheck: { checker: "tsc" } } });',
      "export default { test: { typecheck: { checker: 'vue-tsc', enabled: true } } };",
      "export default { test: { typecheck: {\n  checker: `tsc`\n} } };",
      'export default { test: { typecheck: { "checker": "tsc" } } };',
    ]) {
      expect(configCheckerProblems(text, owned), text).toEqual([]);
    }
  });

  it("refuses a checker that is not an owned tsc or vue-tsc, in any spelling of the key", () => {
    for (const text of [
      'export default { test: { typecheck: { checker: "foo" } } };',
      "export default { test: { typecheck: { 'checker': './x.sh' } } };",
      'export default { test: { typecheck: { Checker: "foo" } } };',
      'export default { test: { typecheck: { checker: "TSC" } } };',
      'export default { test: { typecheck: { checker: "tsc ", } } };',
    ]) {
      expect(configCheckerProblems(text, owned), text).toContainEqual(expect.stringContaining("Vitest starts its checker by name"));
    }
    // One the owners file does not list could be any package's.
    expect(configCheckerProblems('export default { test: { typecheck: { checker: "vue-tsc" } } };', ["vitest"])).toHaveLength(1);
  });

  it("fails closed on a value it cannot read: computed, a variable, a condition, a template with a hole", () => {
    for (const text of [
      "export default { test: { typecheck: { checker: process.env.CHECKER } } };",
      "export default { test: { typecheck: { checker } } };",
      'export default { test: { typecheck: { checker: ci ? "tsc" : "foo" } } };',
      'export default { test: { typecheck: { checker: "t" + "sc" } } };',
      "export default { test: { typecheck: { checker: `ts${x}` } } };",
      'export default { test: { typecheck: { ["check" + "er"]: "foo" } } };',
    ]) {
      expect(configCheckerProblems(text, owned), text).not.toEqual([]);
    }
  });

  it("fails closed on a typecheck it cannot see into: a spread, a variable, an import of another file", () => {
    for (const text of [
      "export default { test: { typecheck: { ...shared } } };",
      "export default { test: { typecheck: shared } };",
      'import shared from "./shared.mjs";\nexport default { test: { ...shared } };',
      "import base from '../vitest.base';\nexport default base;",
      'const shared = require("./shared.cjs");\nmodule.exports = shared;',
      'export default (await import("./shared.mjs")).default;',
    ]) {
      expect(configCheckerProblems(text, owned), text).not.toEqual([]);
    }
    // A package's import is the package's own: what the config reads from node_modules is no file of this check's.
    expect(configCheckerProblems('import react from "@vitejs/plugin-react";\nexport default { plugins: [react()] };', owned)).toEqual([]);
  });

  it("reads vitest.config.*, vite.config.* and vitest.workspace.* of each package directory, whatever the extension", () => {
    const root = folder("commands-");
    put(root, {
      [OWNERS_FILE]: canonical({ commands: { tsc: ["typescript"], vitest: ["vitest"] } }),
      "package-lock.json": canonical(lock({})),
      "vitest.config.ts": 'export default { test: { typecheck: { checker: "tsc" } } };',
      "vite.config.mjs": "export default {};",
      "app/vitest.workspace.mts": 'export default [{ test: { typecheck: { checker: "foo" } } }];',
      "app/vite.config.cts": "export default { test: { typecheck: { checker: bar } } };",
      "app/package-lock.json": canonical(lock({})),
    });
    expect(commandProblems(root, [".", "app"])).toEqual([
      expect.stringMatching(/^app\/vite\.config\.cts: .*Vitest starts its checker by name/),
      expect.stringMatching(/^app\/vitest\.workspace\.mts: .*Vitest starts its checker by name/),
    ]);
    expect(commandProblems(root, ["."])).toEqual([]);
  });
});

describe("round 13: npm-shrinkwrap.json in any letter case and under NFKC", () => {
  const message = (path: string) => `${path}: npm ci installs from it before package-lock.json, the lockfile this check reads: remove it`;
  const setup = () => {
    const root = folder("commands-");
    put(root, { [OWNERS_FILE]: canonical({ commands: { vite: ["vite"] } }), "package-lock.json": canonical(lock({})) });
    return root;
  };

  it("refuses a tracked file spelled in another letter case, or with a long s, anywhere in the tree", () => {
    const root = setup();
    const tracked = ["package-lock.json", "NPM-Shrinkwrap.json", "tools/npm-ſhrinkwrap.json", "a/b/Npm-ShrinkWrap.JSON", "x/npm-shrinkwrap.json", "ＮＰＭ-shrinkwrap.json"];
    expect(commandProblems(root, ["."], tracked)).toEqual(tracked.slice(1).sort().map(message));
  });

  it("does not take another file for it: a folder of that name, a longer name, another extension", () => {
    const root = setup();
    expect(commandProblems(root, ["."], ["npm-shrinkwrap.json/readme.md", "npm-shrinkwrap.json.bak", "my-npm-shrinkwrap.json", "npm-shrinkwrap.jsonc", "package-lock.json"])).toEqual([]);
  });

  it("refuses one on disk in a package directory, in any such spelling", () => {
    const root = setup();
    put(root, { "NPM-SHRINKWRAP.JSON": canonical(lock({})) });
    expect(commandProblems(root, ["."])).toEqual([message("NPM-SHRINKWRAP.JSON")]);
  });
});

describe("round 13: the protected names", () => {
  const bin = (key: string) => lock({ "node_modules/impostor": { version: "1.0.0", bin: { [key]: "shim.sh" } } });

  it("includes open and xdg-open, which a script's `vite --open` and a tool's browser launch find on PATH", () => {
    expect(SHADOWING).toEqual(expect.arrayContaining(["open", "xdg-open"]));
    for (const key of ["open", "xdg-open", "OPEN", "bin/xdg-open", "xdg-open.cmd", "xdg-ope\u006e"]) {
      expect(shadowingCommands(bin(key), {}), key).toHaveLength(1);
    }
    // No owner can be listed for one, as for the rest of the protected names.
    expect(shadowingCommands(bin("open"), { open: ["impostor"] })).toHaveLength(1);
    expect(commandOwnersProblems(canonical({ commands: { "xdg-open": ["impostor"] } }), { commands: { "xdg-open": ["impostor"] } })).toContainEqual(
      expect.stringContaining("is never a package's to install"),
    );
    expect(scriptProblems("open http://x", { owned: ["vite"] })).toEqual(["runs open, which runs a command it is given, so a package script may not"]);
  });

  it("is not fooled by a name split across words or hidden characters: neither is a protected name, as PATH finds none", () => {
    // A bin named "no de" links a file of that name: no shell word runs it as node, and it shadows nothing.
    for (const key of ["no de", "n ode", "no\u200bde", "no\u00adde", "nod\u0435", "no\u2060de", "\u200bnode", "node\u200b"]) {
      expect(commandName(key), key).toBe(key.normalize("NFKC").toUpperCase().toLowerCase());
      expect(SHADOWING.includes(commandName(key)), key).toBe(false);
      expect(shadowingCommands(bin(key), {}), key).toEqual([]);
      // It cannot pass as one in a script either: the script's words are split on spaces, and a hidden character is no word's.
      expect(scriptProblems(key, { owned: [commandName(key)] }), key).not.toEqual([]);
    }
    expect(scriptProblems("no de x", { owned: ["vite"] })).toEqual([`runs no, which is neither in ${OWNERS_FILE} nor a shell builtin (echo, false, test, true)`]);
    // Nor as an owned command, which the owners file writes as PATH finds it.
    for (const key of ["no de", "no\u200bde"]) {
      expect(commandOwnersProblems(canonical({ commands: { [key]: [] } }), { commands: { [key]: [] } }), key).not.toEqual([]);
    }
  });

  it("matches a name whole: the longest protected names are corepack and xdg-open, and a longer or shorter name is another", () => {
    const longest = Math.max(...SHADOWING.map((name) => name.length));
    expect(longest).toBe(8);
    expect(SHADOWING.filter((name) => name.length === longest).sort()).toEqual(["corepack", "xdg-open"]);
    for (const name of SHADOWING) {
      expect(shadowingCommands(bin(name), {}), name).toHaveLength(1);
      for (const other of [`${name}x`, `x${name}`, `${name}-`, name.slice(0, -1), name.slice(1)]) {
        expect(shadowingCommands(bin(other), {}).length, other).toBe(SHADOWING.includes(other) ? 1 : 0);
      }
    }
  });
});
