import type { ModuleSourcePackage } from "@antelopejs/interface-core/config";

import {
  DownloaderRegistry,
  type PackageDownloaderDeps,
  registerPackageDownloader,
} from "../../src/core/downloaders";
import type { IFileSystem } from "../../src/types";

export function createPackageRegistry(
  fs: IFileSystem,
  exec: NonNullable<PackageDownloaderDeps["exec"]>,
  extract: NonNullable<PackageDownloaderDeps["extract"]> = async () => {},
): DownloaderRegistry {
  const registry = new DownloaderRegistry();
  registerPackageDownloader(registry, {
    fs,
    exec,
    getTemp: async () => "/tmp/pkg",
    extract,
    getInstallCommand: async () => "npm install",
  });
  return registry;
}

export function pkgSource(version: string): ModuleSourcePackage {
  return {
    type: "package",
    package: "pkg",
    version,
    id: "pkg",
  };
}
