import "ts-node/register";
import { readFileSync } from "node:fs";
import os from "node:os";
import { REGISTER_INSTANCE, type Service } from "ts-node";

import { UNSET_EXIT_CODE } from "./exit-code";

const SOURCE_FILE = /^(?!.*[\\/]node_modules[\\/]).*\.ts$/;

const HOME_VARIABLE = process.platform === "win32" ? "USERPROFILE" : "HOME";

/**
 * Compiles TypeScript with ts-node on Bun, as on Node.
 *
 * Bun compiles `.ts` files itself, the entry file before any
 * `require.extensions` hook, and turns them into ES modules whose exports no
 * test can stub. The package ships CommonJS, which is what ts-node emits.
 */
function compileWithTsNode(compiler: Service): void {
  globalThis.Bun?.plugin({
    name: "ts-node",
    setup: (build) => {
      build.onLoad({ filter: SOURCE_FILE }, ({ path }) => ({
        contents: compiler.compile(readFileSync(path, "utf8"), path),
        loader: "js",
      }));
    },
  });
}

/**
 * Makes `os.homedir()` follow its variable, as on Node. Bun reads the home
 * folder once, at startup, so a test that moves it by setting the variable
 * would write to the real one.
 */
function followHomeVariable(): void {
  const startupHome = os.homedir();
  os.homedir = () => process.env[HOME_VARIABLE] ?? startupHome;
}

const service = process[REGISTER_INSTANCE];
if (!service) {
  throw new Error("ts-node/register registered no compiler");
}
compileWithTsNode(service);
followHomeVariable();
process.exitCode = UNSET_EXIT_CODE;
