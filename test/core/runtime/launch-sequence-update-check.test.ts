import type { ModuleSourceLocal } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { NodeFileSystem } from "../../../src/core/filesystem";
import { ModuleManifest } from "../../../src/core/modules";
import {
  EMBEDDED_RUNTIME_POLICY,
  runLaunchSequence,
} from "../../../src/core/runtime";
import { loaderFixture } from "../../helpers/module-fixtures";

const STARTED_FLAG = "__ajsUpdateCheckModuleStarted";

async function createStartingModule(folder: string): Promise<ModuleManifest> {
  await fs.writeFile(
    path.join(folder, "package.json"),
    JSON.stringify({ name: "starting", version: "1.0.0", main: "index.js" }),
  );
  await fs.writeFile(
    path.join(folder, "index.js"),
    `exports.start = () => new Promise((resolve) => setImmediate(() => {
  globalThis.${STARTED_FLAG} = true;
  resolve();
}));
`,
  );
  const source: ModuleSourceLocal = {
    type: "local",
    path: folder,
    main: "index.js",
  };
  return ModuleManifest.create(folder, source, "starting");
}

describe("runtime launch-sequence update check", () => {
  it("starts once every start hook settled, so it takes no processor time from them", async () => {
    const folder = await fs.mkdtemp(
      path.join(os.tmpdir(), "ajs-launch-update-check-"),
    );
    const globals: typeof globalThis & { [STARTED_FLAG]?: boolean } =
      globalThis;
    let startedWhenChecked: boolean | undefined;

    try {
      const manifest = await createStartingModule(folder);
      const { shutdownManager } = await runLaunchSequence(
        async () => ({
          fs: new NodeFileSystem(),
          dev: true,
          readHashes: new Map(),
          moduleSignatures: new Map(),
          loadContext: async () => loaderFixture({}),
          verify: async () => undefined,
          startUpdateCheck: async () => {
            startedWhenChecked = globals[STARTED_FLAG];
          },
          createEntries: async () => [{ manifest, config: {} }],
        }),
        folder,
        "test",
        {},
        EMBEDDED_RUNTIME_POLICY,
      );
      await shutdownManager.shutdown();

      expect(startedWhenChecked).to.equal(true);
    } finally {
      delete globals[STARTED_FLAG];
      await fs.rm(folder, { recursive: true, force: true });
    }
  });
});
