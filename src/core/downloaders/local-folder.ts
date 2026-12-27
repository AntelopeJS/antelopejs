import type {
  ModuleSourceLocal,
  ModuleSourceLocalFolder,
} from "@antelopejs/interface-core/config";
import { Logging } from "@antelopejs/interface-core/logging";
import * as path from "node:path";

import type { IFileSystem } from "../../types";
import { NodeFileSystem } from "../filesystem";
import type { ModuleCache } from "../modules";
import { hasErrorCode, ModuleManifest } from "../modules";
import { ExecuteCMD } from "../output";
import type { DownloaderRegistry, LoadOptions } from "./registry";
import type { CommandRunner } from "./types";
import { expandHome, runInstallCommands } from "./utils";

const Logger = new Logging.Channel("loader.local-folder");

export interface LocalFolderDownloaderDeps {
  fs?: IFileSystem;
  exec?: CommandRunner;
  /** Whether loading a module runs its install commands; `true` by default. */
  installCommands?: boolean;
}

/** Whether `target` is a folder; a symbolic link to nothing is not one. */
async function isFolder(target: string, fs: IFileSystem): Promise<boolean> {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch (error) {
    if (error instanceof Error && hasErrorCode(error, "ENOENT")) {
      return false;
    }
    throw error;
  }
}

export function registerLocalFolderDownloader(
  registry: DownloaderRegistry,
  deps: LocalFolderDownloaderDeps = {},
): void {
  const fs = deps.fs ?? new NodeFileSystem();
  const exec = deps.exec ?? ExecuteCMD;
  const runsInstallCommands = deps.installCommands ?? true;

  registry.register(
    "local-folder",
    "path",
    async (
      _cache: ModuleCache,
      source: ModuleSourceLocalFolder,
      options?: LoadOptions,
    ) => {
      const searchPath = expandHome(source.path);
      const entries = await fs.readdir(searchPath);
      const manifests: ModuleManifest[] = [];

      const installCommand = options?.reload
        ? (source.reloadCommand ?? source.installCommand)
        : source.installCommand;

      for (const name of entries) {
        const folder = path.join(searchPath, name);
        if (!(await isFolder(folder, fs))) continue;

        const moduleName = source.id ? `${source.id}-${name}` : name;
        if (runsInstallCommands) {
          await runInstallCommands(
            exec,
            Logger,
            moduleName,
            folder,
            installCommand,
          );
        }
        const moduleSource: ModuleSourceLocal = {
          type: "local",
          id: source.id,
          path: folder,
          watchDir: source.watchDir,
          installCommand: source.installCommand,
          reloadCommand: source.reloadCommand,
        };
        const manifest = await ModuleManifest.create(
          folder,
          moduleSource,
          moduleName,
          fs,
        );
        manifests.push(manifest);
      }

      return manifests;
    },
  );
}
