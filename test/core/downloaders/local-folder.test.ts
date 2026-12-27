import type {
  ModuleSource,
  ModuleSourceLocal,
  ModuleSourceLocalFolder,
} from "@antelopejs/interface-core/config";
import { expect } from "chai";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ExecError } from "../../../src/core/output";

import {
  DownloaderRegistry,
  registerLocalFolderDownloader,
} from "../../../src/core/downloaders";
import { ModuleCache } from "../../../src/core/modules";
import { InMemoryFileSystem } from "../../helpers/in-memory-filesystem";
import { cleanupTempDir, makeTempDir } from "../../helpers/temp";

function isLocalSource(source: ModuleSource): source is ModuleSourceLocal {
  return source.type === "local";
}

function createExecSpy() {
  const calls: Array<{ command: string; cwd?: string }> = [];
  const exec = async (command: string, options: { cwd?: string }) => {
    calls.push({ command, cwd: options?.cwd });
    return { stdout: "", stderr: "", code: 0 };
  };
  return { exec, calls };
}

{
  let registerLocalFolderDownloader1: (this: Mocha.Suite) => void;

  const checkShouldLoadManifestsFromSubfolders: (this: Mocha.Suite) => void =
    function () {
      it("should load manifests from subfolders", async () => {
        const fs = new InMemoryFileSystem();

        await fs.writeFile(
          "/mods/a/package.json",
          JSON.stringify({ name: "a", version: "1.0.0" }),
        );
        await fs.writeFile(
          "/mods/b/package.json",
          JSON.stringify({ name: "b", version: "1.0.0" }),
        );

        const registry = new DownloaderRegistry();
        registerLocalFolderDownloader(registry, { fs });

        const cache = new ModuleCache("/cache", fs);
        await cache.load();

        const source: ModuleSourceLocalFolder = {
          type: "local-folder",
          path: "/mods",
          id: "group",
        };
        const result = await registry.load("/project", cache, source);

        expect(result).to.have.length(2);
        const names = result.map((manifest) => manifest.name).sort();
        expect(names).to.deep.equal(["group-a", "group-b"]);
        expect(result.map((manifest) => manifest.source.id)).to.deep.equal([
          "group",
          "group",
        ]);
      });

      it("should skip non-directory entries and use folder name when id is missing", async () => {
        const fs = new InMemoryFileSystem();

        await fs.writeFile("/mods/readme.txt", "readme");
        await fs.writeFile(
          "/mods/modA/package.json",
          JSON.stringify({ name: "modA", version: "1.0.0" }),
        );

        const registry = new DownloaderRegistry();
        registerLocalFolderDownloader(registry, { fs });

        const cache = new ModuleCache("/cache", fs);
        await cache.load();

        const source: ModuleSourceLocalFolder = {
          type: "local-folder",
          path: "/mods",
        };
        const result = await registry.load("/project", cache, source);

        expect(result).to.have.length(1);
        expect(result[0].manifest.name).to.equal("modA");
      });

      it("skips a symbolic link whose target is gone", async () => {
        const tempDir = makeTempDir("local-folder-");
        try {
          const mods = path.join(tempDir, "mods");
          mkdirSync(path.join(mods, "modA"), { recursive: true });
          writeFileSync(
            path.join(mods, "modA", "package.json"),
            JSON.stringify({ name: "modA", version: "1.0.0" }),
          );
          symlinkSync(
            path.join(tempDir, "gone"),
            path.join(mods, "dangling"),
            "junction",
          );
          const registry = new DownloaderRegistry();
          registerLocalFolderDownloader(registry);
          const cache = new ModuleCache(path.join(tempDir, "cache"));
          await cache.load();

          const result = await registry.load("/project", cache, {
            type: "local-folder",
            path: mods,
          });

          expect(result.map(({ name }) => name)).to.deep.equal(["modA"]);
        } finally {
          cleanupTempDir(tempDir);
        }
      });

      it("uses default filesystem when deps are omitted", async () => {
        const tempDir = makeTempDir("local-folder-");
        try {
          const modDir = `${tempDir}/mods/modA`;
          mkdirSync(modDir, { recursive: true });
          writeFileSync(
            `${modDir}/package.json`,
            JSON.stringify({ name: "modA", version: "1.0.0" }),
          );

          const registry = new DownloaderRegistry();
          registerLocalFolderDownloader(registry);

          const cache = new ModuleCache(`${tempDir}/cache`);
          await cache.load();

          const source: ModuleSourceLocalFolder = {
            type: "local-folder",
            path: `${tempDir}/mods`,
          };
          const result = await registry.load("/project", cache, source);

          expect(result).to.have.length(1);
          expect(result[0].manifest.name).to.equal("modA");
        } finally {
          cleanupTempDir(tempDir);
        }
      });
    };

  const checkShouldRunInstallCommandsFor: (this: Mocha.Suite) => void =
    function () {
      it("should run install commands for each subfolder and keep source reload metadata", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile(
          "/mods/a/package.json",
          JSON.stringify({ name: "a", version: "1.0.0" }),
        );
        await fs.writeFile(
          "/mods/b/package.json",
          JSON.stringify({ name: "b", version: "1.0.0" }),
        );

        const registry = new DownloaderRegistry();
        const { exec, calls } = createExecSpy();
        registerLocalFolderDownloader(registry, { fs, exec });

        const cache = new ModuleCache("/cache", fs);
        await cache.load();

        const source: ModuleSourceLocalFolder = {
          type: "local-folder",
          path: "/mods",
          id: "group",
          installCommand: ["pnpm install", "pnpm build"],
          watchDir: ["src"],
        };
        const result = await registry.load("/project", cache, source);

        expect(result).to.have.length(2);
        const sortedCalls = [...calls].sort((a, b) =>
          `${a.cwd}:${a.command}`.localeCompare(`${b.cwd}:${b.command}`),
        );
        const expectedCalls = [
          { command: "pnpm install", cwd: path.join("/mods", "a") },
          { command: "pnpm build", cwd: path.join("/mods", "a") },
          { command: "pnpm install", cwd: path.join("/mods", "b") },
          { command: "pnpm build", cwd: path.join("/mods", "b") },
        ].sort((a, b) =>
          `${a.cwd}:${a.command}`.localeCompare(`${b.cwd}:${b.command}`),
        );
        expect(sortedCalls).to.deep.equal(expectedCalls);
        const localSource = result[0].source;
        assert.ok(isLocalSource(localSource));
        expect(localSource.installCommand).to.deep.equal([
          "pnpm install",
          "pnpm build",
        ]);
        expect(localSource.watchDir).to.deep.equal(["src"]);
      });

      it("should throw when an install command fails for a subfolder", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile(
          "/mods/a/package.json",
          JSON.stringify({ name: "a", version: "1.0.0" }),
        );

        const registry = new DownloaderRegistry();
        const exec = async (_command: string, _options: { cwd?: string }) => ({
          stdout: "",
          stderr: "failed install",
          code: 1,
        });
        registerLocalFolderDownloader(registry, { fs, exec });

        const cache = new ModuleCache("/cache", fs);
        await cache.load();

        const source: ModuleSourceLocalFolder = {
          type: "local-folder",
          path: "/mods",
          installCommand: ["pnpm install"],
        };

        try {
          await registry.load("/project", cache, source);
          expect.fail("Expected failure");
        } catch (error) {
          assert.ok(error instanceof Error);
          assert.ok(error.cause instanceof ExecError);
          const failure = error.cause;
          expect(failure.stderr).to.equal("failed install");
        }
      });
    };

  registerLocalFolderDownloader1 = () => {
    describe("should load manifests from subfolders", function () {
      checkShouldLoadManifestsFromSubfolders.call(this);
    });

    describe("should run install commands for each subfolder and keep source reload metadata", function () {
      checkShouldRunInstallCommandsFor.call(this);
    });
  };

  describe("LocalFolderDownloader", function () {
    registerLocalFolderDownloader1.call(this);
  });
}
