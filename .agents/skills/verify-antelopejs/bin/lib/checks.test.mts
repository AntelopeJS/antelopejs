import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { refused, unchanged } from "./checks.mts";
import { freePort, httpGet, recordTree } from "./evidence.mts";

async function inFolder(run: (dir: string, root: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), "verify-ajs-checks-"));
  const root = path.join(dir, "root");
  mkdirSync(root);
  try {
    await run(dir, root);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

await test("a closed port is refused, and a listener that never answers is not", async () => {
  await inFolder(async (dir) => {
    const closed = await httpGet(dir, `http://127.0.0.1:${await freePort()}/`);
    assert.equal(refused(closed).pass, true);
    assert.equal(refused({ ...closed, error: "The operation was aborted due to timeout" }).pass, false);
  });
});

await test("a file rewritten with other text of the same length changes the tree", async () => {
  await inFolder((dir, root) => {
    writeFileSync(path.join(root, "keep.txt"), "user data");
    const before = recordTree(dir, root);
    assert.equal(unchanged(before, recordTree(dir, root)).pass, true);
    writeFileSync(path.join(root, "keep.txt"), "WIPED OUT");
    assert.equal(unchanged(before, recordTree(dir, root)).pass, false);
  });
});

await test("a folder missing before and after the step is not an unchanged tree", async () => {
  await inFolder((dir) => {
    const missing = recordTree(dir, path.join(dir, "missing"));
    assert.equal(unchanged(missing, missing).pass, false);
  });
});

await test("a symlink to a folder or to nothing leaves the rest of the tree readable", async () => {
  await inFolder((dir, root) => {
    writeFileSync(path.join(root, "keep.txt"), "user data");
    symlinkSync(dir, path.join(root, "folder"));
    symlinkSync(path.join(dir, "missing"), path.join(root, "broken"));
    assert.equal(recordTree(dir, root).length, 3);
  });
});
