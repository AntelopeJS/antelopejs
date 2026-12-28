import { mkdtemp, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import type { IFileSystem } from "../../types";
import { findPnpmWorkspaceRoot } from "../output";
import type { CommandRunner } from "./types";

const NPMRC = ".npmrc";
/** Names the user's `.npmrc` to npm, yarn 1 and pnpm up to 10. */
const USER_CONFIG_VARIABLE = "npm_config_userconfig";
/** Names it to pnpm from 11, which ignores {@link USER_CONFIG_VARIABLE}. */
const PNPM_USER_CONFIG_VARIABLE = "pnpm_config_npmrc_auth_file";

/**
 * An `.npmrc` line that names the registry of every package or of a scope,
 * signs in to a registry, or sets how to reach it. Any other setting, such as
 * `package-lock`, is about the project's own install.
 */
const REGISTRY_SETTING =
  /^\s*["']?(?:(?:@[^\s=]+:)?registry|\/\/[^=]+|ca|cafile|cert|key|strict-ssl|(?:https?-)?proxy|no-?proxy)["']?(?:\[\])?\s*=/i;

async function readNpmrc(file: string, fs: IFileSystem): Promise<string> {
  return (await fs.exists(file)) ? fs.readFileString(file) : "";
}

/**
 * The registry settings of the project's `.npmrc`, after those of the pnpm
 * workspace that installs it, so that the project's win.
 */
async function projectRegistrySettings(
  projectFolder: string,
  fs: IFileSystem,
): Promise<string[]> {
  const project = path.resolve(projectFolder);
  const root = await findPnpmWorkspaceRoot(project, fs);
  const folders = new Set([root ?? project, project]);
  const files = await Promise.all(
    [...folders].map((folder) => readNpmrc(path.join(folder, NPMRC), fs)),
  );
  return files
    .flatMap((text) => text.split(/\r?\n/))
    .filter((line) => REGISTRY_SETTING.test(line));
}

/** The value of the environment variable `name`, which package managers read in any case. */
function readVariable(name: string): string | undefined {
  return Object.entries(process.env).find(
    ([variable]) => variable.toLowerCase() === name,
  )?.[1];
}

/** The settings of every file the environment names as the user's `.npmrc`. */
async function userSettings(fs: IFileSystem): Promise<string[]> {
  const files = new Set([
    readVariable(USER_CONFIG_VARIABLE) || path.join(os.homedir(), NPMRC),
    readVariable(PNPM_USER_CONFIG_VARIABLE) || path.join(os.homedir(), NPMRC),
  ]);
  return Promise.all([...files].map((file) => readNpmrc(file, fs)));
}

/** The process environment with `file` as the user's `.npmrc`. */
function environmentWith(file: string): NodeJS.ProcessEnv {
  const replaced = [USER_CONFIG_VARIABLE, PNPM_USER_CONFIG_VARIABLE];
  const kept = Object.entries(process.env).filter(
    ([name]) => !replaced.includes(name.toLowerCase()),
  );
  return {
    ...Object.fromEntries(kept),
    ...Object.fromEntries(replaced.map((name) => [name, file])),
  };
}

/**
 * `exec`, except that each command also reads the registry settings of the
 * project's `.npmrc`. A download runs in folders outside the project, where
 * npm, pnpm and yarn 1 read the user's configuration and not the project's, so
 * the command gets a user configuration that holds both. That file can hold
 * tokens: it lives in a folder only this user can read, for as long as the
 * command runs. A command given no folder runs in the project. Without a
 * project, it is `exec`.
 */
export function withProjectRegistries(
  exec: CommandRunner,
  projectFolder: string | undefined,
  fs: IFileSystem,
): CommandRunner {
  if (projectFolder === undefined) {
    return exec;
  }
  return async (command, options) => {
    const settings = await projectRegistrySettings(projectFolder, fs);
    if (settings.length === 0) {
      return exec(command, options);
    }
    const user = await userSettings(fs);
    const folder = await mkdtemp(path.join(os.tmpdir(), "ajs-npmrc-"));
    try {
      const merged = path.join(folder, NPMRC);
      await writeFile(merged, [...user, ...settings, ""].join("\n"), {
        mode: 0o600,
      });
      return await exec(command, {
        cwd: projectFolder,
        ...options,
        env: environmentWith(merged),
      });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  };
}
