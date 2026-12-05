// A copy of the app template's test/scripts/scratch.ts at 71c05b2, with this header: temporary folders for this repository's own script tests,
// removed after each test (the run fails a test file that leaves any, temp-folders.ts). Change it in the template first.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Temporary folders for the template's own script tests (the module's use `folder()`, scripts/release/test/repos.ts):
 * `scratch()` makes one, `removeScratch()` (an afterEach in each file that uses it) removes every one made since, passed
 * or failed. Without it a run leaves them, and the run fails (scripts/release/test/temp-folders.ts): this repository's
 * workflow tests once left 156,000 workflow-step-* and 99,000 fake-gh-* folders in the Mac mini's temporary folder.
 */
const made = new Set<string>();

/** A new folder in the system's temporary folder, whose name begins with `prefix`. */
export function scratch(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.add(dir);
  return dir;
}

/**
 * Removes every folder `scratch` made, and each entry in the temporary folder whose name begins with one of
 * `alsoPrefixes` (what a program a test starts makes there: Wrangler's miniflare-*). That folder is this test file's own.
 */
export function removeScratch(...alsoPrefixes: string[]) {
  for (const dir of made) {
    rmSync(dir, { recursive: true, force: true });
  }
  made.clear();
  for (const name of readdirSync(tmpdir()).filter((each) => alsoPrefixes.some((prefix) => each.startsWith(prefix)))) {
    rmSync(join(tmpdir(), name), { recursive: true, force: true });
  }
}
