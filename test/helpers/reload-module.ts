import path from "node:path";

import type { ModuleManager } from "../../src";
import {
  createLoaderContext,
  reloadWatchedModule,
} from "../../src/core/runtime";

export async function reloadProjectModule(
  manager: ModuleManager,
  projectFolder: string,
  moduleId: string,
): Promise<void> {
  const loaderContext = await createLoaderContext({
    projectFolder,
    cacheFolder: path.join(projectFolder, ".cache"),
  });
  await reloadWatchedModule(manager, moduleId, loaderContext);
}
