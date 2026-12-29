import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { readConfig } from "../../src/cli";
import { cleanupTempDir, makeTempDir } from "./temp";

export function useConfigProject() {
  const project = { folder: "", configPath: "" };

  beforeEach(() => {
    project.folder = makeTempDir("antelopejs-config-write-");
    project.configPath = path.join(project.folder, "antelope.config.ts");
  });

  afterEach(() => {
    cleanupTempDir(project.folder);
  });

  return project;
}

export async function writeSourceAndRead(
  project: ReturnType<typeof useConfigProject>,
  source: string,
): Promise<AntelopeConfig> {
  writeFileSync(project.configPath, source);
  const config = await readConfig(project.folder);
  if (!config) {
    throw new Error("config not found");
  }
  return config;
}
