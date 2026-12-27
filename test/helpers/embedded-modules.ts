import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { isString } from "../../src/utils";
import type { JsonValue } from "./json";

export const PING_INTERFACE = "@fixture/ping";

export const PING_INTERFACE_FILES = {
  "node_modules/@fixture/ping/package.json": {
    name: PING_INTERFACE,
    version: "1.0.0",
    main: "index.js",
    antelopeJs: {},
  },
  "node_modules/@fixture/ping/index.js":
    'exports.Ping = require("@antelopejs/interface-core").InterfaceFunction();',
};

/** Writes `files` under `root`: a string as it is, any other value as JSON. */
export function writeFiles(
  root: string,
  files: Record<string, JsonValue>,
): void {
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(
      target,
      isString(content) ? content : JSON.stringify(content),
    );
  }
}

/** The files of the module `name`, whose main file is `source`. */
export function moduleFiles(
  name: string,
  source: string,
  manifest: Record<string, JsonValue> = {},
) {
  return {
    [`${name}/package.json`]: {
      name,
      version: "1.0.0",
      main: "index.js",
      ...manifest,
    },
    [`${name}/index.js`]: source,
  };
}

/** The files of a module that answers `Ping` with `answer`, `source` added to its main file. */
export function pingProvider(name: string, answer: string, source = "") {
  return moduleFiles(
    name,
    `const { ImplementInterface } = require("@antelopejs/interface-core");
const ping = require("${PING_INTERFACE}");
exports.construct = (config) => {
  if (config && config.fails) throw new Error("bad provider config");
  ImplementInterface(ping, { Ping: async () => ${JSON.stringify(answer)} });
};
${source}`,
    {
      dependencies: { [PING_INTERFACE]: "^1.0.0" },
      antelopeJs: { implements: [PING_INTERFACE] },
    },
  );
}
