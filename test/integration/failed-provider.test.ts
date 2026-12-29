import { expect } from "chai";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import launch from "../../src";
import { createConfigVariableGraphProject } from "../helpers/config-variable-project";
import { flattenErrors } from "../helpers/flatten-errors";
import { COMPILE_ONCE } from "../helpers/typescript-child";

const CLI_ENTRY = path.resolve(__dirname, "../../src/core/cli/index.ts");
const SPAWN_TIMEOUT_MS = 90000;

interface ProcessResult {
  code: number | null;
  output: string;
}

const KEEPALIVE_PACKAGE = {
  name: "keepalive",
  files: {
    "index.js": `const net = require("node:net");
exports.construct = () =>
  new Promise((resolve) => {
    net.createServer().listen(0, "127.0.0.1", resolve);
  });
`,
  },
};

/**
 * The shape that used to hang: `api` publishes a config variable `dms` reads,
 * and `dms` serves an interface `dms-api` awaits from its own construct.
 * `dms-api` reads no config variable, so nothing in the variable graph knows
 * it depends on `dms`. When `api` fails, `dms` is skipped and `dms-api` waits
 * on a proxy nobody will ever implement.
 */
function createFailedProviderProject(leaksHandle: boolean): Promise<string> {
  return createConfigVariableGraphProject({
    provideBody: '  throw new Error("publicBaseUrl is required outside dev");',
    extraPackages: leaksHandle ? [KEEPALIVE_PACKAGE] : undefined,
  });
}

function runCli(projectFolder: string): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["-r", COMPILE_ONCE, CLI_ENTRY, "project", "dev", "-p", projectFolder],
      {
        cwd: path.resolve(__dirname, "../.."),
        env: { ...process.env, TS_NODE_TRANSPILE_ONLY: "true" },
      },
    );
    let output = "";
    child.stdout.on("data", (chunk) => (output += String(chunk)));
    child.stderr.on("data", (chunk) => (output += String(chunk)));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`The CLI did not exit:\n${output}`));
    }, SPAWN_TIMEOUT_MS - 5000);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

describe("a provider that fails to publish its config variables", () => {
  it("fails the interface consumers of the modules it skipped", async () => {
    const projectFolder = await createFailedProviderProject(false);
    try {
      let thrown: unknown;
      try {
        await launch(projectFolder);
      } catch (error) {
        thrown = error;
      }

      assert.ok(thrown instanceof Error);
      const messages = flattenErrors(thrown).map(String);
      expect(messages.join("\n")).to.include(
        "publicBaseUrl is required outside dev",
      );
      expect(messages.join("\n")).to.include(
        "Module 'dms' did not construct: provider 'api' failed.",
      );
      expect(messages.join("\n")).to.include(
        "Interface 'iface-frontend' has no provider: module 'dms' did not construct",
      );
    } finally {
      await fs.rm(projectFolder, { recursive: true, force: true });
    }
  });

  it("terminates the process with a failing exit code", async function () {
    this.timeout(SPAWN_TIMEOUT_MS);
    const projectFolder = await createFailedProviderProject(true);
    try {
      const result = await runCli(projectFolder);

      expect(result.code).to.not.equal(0);
      expect(result.output).to.include(
        "Module 'dms' did not construct: provider 'api' failed.",
      );
      expect(result.output).to.include(
        "Interface 'iface-frontend' has no provider: module 'dms' did not construct",
      );
    } finally {
      await fs.rm(projectFolder, { recursive: true, force: true });
    }
  });
});
