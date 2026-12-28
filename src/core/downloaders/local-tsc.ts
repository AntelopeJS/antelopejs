import { existsSync, readFileSync, realpathSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const NPX_TSC = "npx tsc";
const LOCAL_TSC = path.join("node_modules", ".bin", "tsc");
const NPM_CONFIG = ".npmrc";
const NODE_OPTIONS_SETTING = /^\s*node-options\b/m;
const NODE_OPTIONS_VARIABLE = /^npm_config_node[_-]options$/i;

function withParents(folder: string): string[] {
  const parent = path.dirname(folder);
  return parent === folder ? [folder] : [folder, ...withParents(parent)];
}

function userNpmConfig(): string {
  return (
    process.env.npm_config_userconfig ??
    process.env.NPM_CONFIG_USERCONFIG ??
    path.join(os.homedir(), NPM_CONFIG)
  );
}

function hasNpmNodeOptions(folders: string[]): boolean {
  const files = folders.map((folder) => path.join(folder, NPM_CONFIG));
  return (
    Object.keys(process.env).some((name) => NODE_OPTIONS_VARIABLE.test(name)) ||
    [...files, userNpmConfig()].some(
      (file) =>
        existsSync(file) &&
        NODE_OPTIONS_SETTING.test(readFileSync(file, "utf8")),
    )
  );
}

/**
 * What `command` runs in `folder`, without starting npm to find it: for
 * exactly `npx tsc`, the path to the `tsc` installed in the folder or in its
 * nearest parent. Any other command is returned unchanged. So is `npx tsc`
 * when no `tsc` is installed, or when the npm configuration sets
 * `node-options`, which npm alone passes on to the compiler.
 */
export function resolveNpxTsc(command: string, folder: string): string {
  if (command !== NPX_TSC || !existsSync(folder)) {
    return command;
  }
  const folders = withParents(realpathSync(folder));
  const depth = folders.findIndex((parent) =>
    existsSync(path.join(parent, LOCAL_TSC)),
  );
  if (depth === -1 || hasNpmNodeOptions(folders)) {
    return command;
  }
  return path.join("../".repeat(depth), LOCAL_TSC);
}
