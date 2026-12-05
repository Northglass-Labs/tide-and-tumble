// A copy of the app template's scripts/release/test/temp-folders.ts at 71c05b2, with this header. This repository does not carry the module yet;
// when it adopts it, the module's copy replaces this one. Change it in the template first. Wired in vitest.config (globalSetup, setupFiles).
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

/**
 * The temporary folders of a test run. The module's tests make git repositories, copies of the module and stand-in
 * projects in the system's temporary folder, and once left them there: about 1.8 GB a day on the Mac mini, as
 * app-*, template-* and sync-app-*, and (round 13) the template's own workflow tests left 156,000 workflow-step-* and
 * 99,000 fake-gh-* folders there. Now every folder a test makes comes from `folder()` (repos.ts) or is the test's own,
 * and each test file gets a temporary folder of its own, inside one folder for the run: this file makes the run's
 * before the run (vitest's globalSetup, vitest.config.ts) and removes it after, and the setup file (temp-folders-
 * setup.ts) makes each file's, points TMPDIR there, and after the file fails it, naming the file and what it left, if
 * anything is in it. So what a test makes anywhere in os.tmpdir() is checked, whatever its name, and only this file's
 * own: no other process's temporary files are looked at. A helper that stopped cleaning up is found at once, not by a
 * full disk. The check cannot see a folder a test makes elsewhere than in os.tmpdir() (it names a path of its own).
 */

/** The prefixes of the folders the module's tests make, each through `folder()` (repos.ts). */
export const TEST_PREFIXES = [
  "adoption-",
  "app-",
  "audit-dirs-",
  "audit-proxy-",
  "audit-registry-",
  "build-output-",
  "check-migrations-",
  "commands-",
  "committed-",
  "dated-",
  "digest-",
  "fake-build-",
  "install-scripts-",
  "kept-",
  "login-home-",
  "migrations-",
  "module-",
  "new-app-",
  "not-git-",
  "npm-guard-",
  "outside-",
  "pins-",
  "prepared-",
  "project-",
  "release-config-",
  "release-git-",
  "release-history-",
  "stray-",
  "strict-scripts-",
  "sync-app-",
  "temp-folders-",
  "template-",
  "worker-bundle-",
  "wrangler-home-",
];

/** The prefixes of the folders the module itself makes while its tests run, each removed by the code that made it. */
export const MODULE_PREFIXES = ["app-release-", "audit-bundle-", "npm-audit-cache-"];

/** The name vitest provides the run's folder under, for the scripts project's setup file (temp-folders-setup.ts). */
export const RUN_FOLDER = "releaseTestsTemp";

declare module "vitest" {
  export interface ProvidedContext {
    releaseTestsTemp: string;
  }
}

/** What node and its tools put in the temporary folder themselves, which no test made. */
const NOISE = ["node-compile-cache"];

/**
 * What a run, or one test file, left in `dir`: every entry there but node's own (a compile cache), sorted.
 *
 * @param dir The run's folder, or a test file's.
 */
export function leftovers(dir: string) {
  return readdirSync(dir)
    .filter((name) => !NOISE.includes(name))
    .sort();
}

/**
 * The folder one test file's temporary files go in: new, inside the run's, named after the file.
 *
 * @param run The run's folder.
 * @param testPath The test file's path.
 */
export function fileFolder(run: string, testPath: string) {
  return realpathSync(mkdtempSync(join(run, `${basename(testPath)}-`)));
}

/**
 * After a test file: removes its folder, whatever is in it, and fails, naming the file and what was left, if a test of
 * it left anything.
 *
 * @param dir The file's folder (`fileFolder`).
 * @param file The test file's name, for the message.
 */
export function finishFile(dir: string, file: string) {
  const left = leftovers(dir);
  rmSync(dir, { recursive: true, force: true });
  if (left.length > 0) {
    throw new Error(
      `${file} left ${left.length} temporary ${left.length === 1 ? "entry" : "entries"} behind in its temporary folder: ${left.join(", ")}. ` +
        "Remove what a test makes in an afterEach or afterAll, whether it passed or failed (folder() in scripts/release/test/repos.ts does it for the module's)",
    );
  }
}

/**
 * Makes the run's folder and gives it to the tests' setup file, which points TMPDIR there; afterwards removes it,
 * whatever is in it, and fails the run if a test file's folder is still there: a test file's worker was killed before its check ran.
 *
 * @param context vitest's globalSetup context: `provide` hands a value to every test file of the project.
 * @param parent Where the run's folder is made; the system's temporary folder unless a test names another.
 */
export default function setup({ provide }: { provide: (key: typeof RUN_FOLDER, value: string) => void }, parent = tmpdir()) {
  const run = realpathSync(mkdtempSync(join(parent, "release-tests-")));
  provide(RUN_FOLDER, run);
  return () => {
    const left = leftovers(run);
    rmSync(run, { recursive: true, force: true });
    if (left.length > 0) {
      throw new Error(
        `The tests left ${left.length} temporary folder${left.length === 1 ? "" : "s"} behind: ${left.join(", ")}. ` +
          "Each test file removes its own after it (scripts/release/test/temp-folders-setup.ts); find the one that did not",
      );
    }
  };
}
