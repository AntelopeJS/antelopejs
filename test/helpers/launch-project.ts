import fs from "node:fs/promises";
import path from "node:path";

import type { JsonValue } from "./json";

export async function createModule(
  folder: string,
  name: string,
): Promise<void> {
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(
    path.join(folder, "package.json"),
    JSON.stringify({ name, version: "1.0.0", main: "index.js" }, null, 2),
  );
  await fs.writeFile(path.join(folder, "index.js"), "module.exports = {};");
}

export async function writeProjectConfig(
  projectFolder: string,
  config: JsonValue,
): Promise<void> {
  await fs.writeFile(
    path.join(projectFolder, "antelope.config.ts"),
    `export default ${JSON.stringify(config, null, 2)};\n`,
  );
}
