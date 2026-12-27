import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { flaggedDoors, patchFiles } from "./doors.mts";

const PATCH = `diff --git a/src/core/modules/module-locks.ts b/src/core/modules/module-locks.ts
deleted file mode 100644
index 1111111..0000000
--- a/src/core/modules/module-locks.ts
+++ /dev/null
@@ -1 +0,0 @@
-export const locks = 1;
diff --git a/src/types/index.ts b/src/shared/index.ts
similarity index 100%
rename from src/types/index.ts
rename to src/shared/index.ts
diff --git a/README.md b/README.md
index 1111111..2222222 100644
--- a/README.md
+++ b/README.md
@@ -1 +1 @@
-old
+new
`;

await test("a patch lists the files it deletes and both names of the files it renames", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "verify-ajs-doors-"));
  try {
    const patch = path.join(dir, "change.patch");
    writeFileSync(patch, PATCH);
    assert.deepEqual(patchFiles(patch), ["src/core/modules/module-locks.ts", "src/types/index.ts", "src/shared/index.ts", "README.md"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("a change to the embedded runtime, which the package exports, is a contract door", () => {
  assert.deepEqual(flaggedDoors(["src/core/embedded/types.ts"]), [{ kind: "contract", files: ["src/core/embedded/types.ts"] }]);
});
