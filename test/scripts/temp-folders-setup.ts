// A copy of the app template's scripts/release/test/temp-folders-setup.ts at 71c05b2, with this header. This repository does not carry the module yet;
// when it adopts it, the module's copy replaces this one. Change it in the template first. Wired in vitest.config (globalSetup, setupFiles).
import { relative } from "node:path";
import { afterAll, expect, inject } from "vitest";
import { fileFolder, finishFile, RUN_FOLDER } from "./temp-folders";

// Before each test file of the scripts project: every temporary folder it makes, and every one the commands it runs
// make (they are given this environment), goes into a folder of this file's own, inside the run's folder
// (temp-folders.ts), and the file fails if anything is in it when it is done. The run's folder is removed after the
// run. os.tmpdir() reads TMPDIR each time it is called.
const testPath = expect.getState().testPath ?? "unknown.test.ts";
const dir = fileFolder(inject(RUN_FOLDER), testPath);
process.env.TMPDIR = dir;

// Registered first, so it runs last (vitest runs after-hooks in reverse order): after the file's own afterAll hooks.
afterAll(() => {
  finishFile(dir, relative(process.cwd(), testPath));
});
