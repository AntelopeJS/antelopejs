import type { ModuleSourceGit } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import {
  DownloaderRegistry,
  registerGitDownloader,
} from "../../../src/core/downloaders";
import { ModuleCache } from "../../../src/core/modules";
import { remoteFolderName } from "../../../src/core/output";
import { InMemoryFileSystem } from "../../helpers/in-memory-filesystem";

function sanitize(remote: string): string {
  return remoteFolderName(remote);
}
describe("GitDownloader", () => {
  it("uses default dependencies when none are provided", () => {
    const registry = new DownloaderRegistry();
    registerGitDownloader(registry);

    const source: ModuleSourceGit = {
      type: "git",
      remote: "https://github.com/org/repo.git",
    };

    expect(registry.getLoaderIdentifier(source)).to.equal(source.remote);
  });

  it("should clone repository and set cache version", async () => {
    const fs = new InMemoryFileSystem();
    const cache = new ModuleCache("/cache", fs);
    await cache.load();

    const execCalls: Array<{ command: string; cwd?: string }> = [];
    const exec = async (command: string, options: { cwd?: string }) => {
      execCalls.push({ command, cwd: options?.cwd });

      if (command.startsWith("git clone")) {
        const parts = command.split(" ");
        const folderName = parts[parts.length - 1];
        const repoPath = `/cache/${folderName}`;
        await fs.writeFile(
          `${repoPath}/package.json`,
          JSON.stringify({ name: "repo", version: "1.0.0" }),
        );
        return { stdout: "", stderr: "", code: 0 };
      }

      if (command.startsWith("git rev-parse")) {
        return { stdout: "abcdef", stderr: "", code: 0 };
      }

      if (command.startsWith("git symbolic-ref")) {
        return { stdout: "refs/remotes/origin/main", stderr: "", code: 0 };
      }

      return { stdout: "", stderr: "", code: 0 };
    };

    const registry = new DownloaderRegistry();
    registerGitDownloader(registry, { fs, exec });

    const source: ModuleSourceGit = {
      type: "git",
      remote: "https://github.com/org/repo.git",
      id: "repo",
    };

    const result = await registry.load("/project", cache, source);

    expect(result).to.have.length(1);
    expect(result[0].manifest.name).to.equal("repo");

    expect(cache.entries().map(([, version]) => version)).to.deep.equal([
      "git:main:abcdef",
    ]);
    expect(
      execCalls.some((call) => call.command.startsWith("git clone")),
    ).to.equal(true);
  });

  it("checks out a branch when cloning", async () => {
    const fs = new InMemoryFileSystem();
    const cache = new ModuleCache("/cache", fs);
    await cache.load();

    const execCalls: string[] = [];
    const exec = async (command: string, _options: { cwd?: string }) => {
      execCalls.push(command);
      if (command.startsWith("git clone")) {
        const parts = command.split(" ");
        const folderName = parts[parts.length - 1];
        const repoPath = `/cache/${folderName}`;
        await fs.writeFile(
          `${repoPath}/package.json`,
          JSON.stringify({ name: "repo", version: "1.0.0" }),
        );
      }
      if (command.startsWith("git rev-parse")) {
        return { stdout: "abcdef", stderr: "", code: 0 };
      }
      if (command.startsWith("git symbolic-ref")) {
        return { stdout: "refs/remotes/origin/main", stderr: "", code: 0 };
      }
      return { stdout: "", stderr: "", code: 0 };
    };

    const registry = new DownloaderRegistry();
    registerGitDownloader(registry, { fs, exec });

    const source: ModuleSourceGit = {
      type: "git",
      remote: "https://github.com/org/repo.git",
      branch: "dev",
      ignoreCache: true,
    };

    await registry.load("/project", cache, source);

    expect(execCalls).to.include("git checkout dev --");
  });
});

describe("GitDownloader", () => {
  it("should update cached repository and run install commands", async () => {
    const fs = new InMemoryFileSystem();
    const cache = new ModuleCache("/cache", fs);
    await cache.load();

    const remote = "https://github.com/org/repo.git";
    const cacheKey = sanitize(remote);
    await cache.getFolder(cacheKey, true, false);
    await fs.writeFile(
      `/cache/${cacheKey}/package.json`,
      JSON.stringify({ name: "repo", version: "1.0.0" }),
    );
    await fs.writeFile(`/cache/${cacheKey}/.git/HEAD`, "ref: refs/heads/main");
    cache.setVersion(cacheKey, "git:main:oldcommit");

    const execCalls: string[] = [];
    const exec = async (command: string, _options: { cwd?: string }) => {
      execCalls.push(command);

      if (command === "git fetch") {
        return { stdout: "", stderr: "", code: 0 };
      }
      if (command === "git checkout --force develop --") {
        return { stdout: "", stderr: "", code: 0 };
      }
      if (command.startsWith("git rev-parse origin/develop")) {
        return { stdout: "newcommit", stderr: "", code: 0 };
      }
      if (command.startsWith("git rev-parse HEAD")) {
        return { stdout: "newcommit", stderr: "", code: 0 };
      }
      if (command === "npm install") {
        return { stdout: "", stderr: "", code: 0 };
      }

      return { stdout: "", stderr: "", code: 0 };
    };

    const registry = new DownloaderRegistry();
    registerGitDownloader(registry, { fs, exec });

    const source: ModuleSourceGit = {
      type: "git",
      remote,
      branch: "develop",
      installCommand: ["npm install"],
    };

    const result = await registry.load("/project", cache, source);

    expect(result).to.have.length(1);
    expect(cache.getVersion(cacheKey)).to.match(/^git:develop:newcommit:/);
    expect(execCalls).to.include("git fetch");
    expect(execCalls).to.include("git checkout --force develop --");
    expect(execCalls).to.include("git reset --hard origin/develop");
    expect(execCalls).to.include("npm install");
  });

  it("uses the cached copy when git fetch fails", async () => {
    const fs = new InMemoryFileSystem();
    const cache = new ModuleCache("/cache", fs);
    await cache.load();

    const remote = "https://github.com/org/repo.git";
    const cacheKey = sanitize(remote);
    await cache.getFolder(cacheKey, true, false);
    await fs.writeFile(
      `/cache/${cacheKey}/package.json`,
      JSON.stringify({ name: "repo", version: "1.0.0" }),
    );
    await fs.writeFile(`/cache/${cacheKey}/.git/HEAD`, "ref: refs/heads/main");
    cache.setVersion(cacheKey, "git:main:oldcommit");

    const execCalls: string[] = [];
    const exec = async (command: string, _options: { cwd?: string }) => {
      execCalls.push(command);
      if (command === "git fetch") {
        throw new Error("network error");
      }
      const stdout = command.startsWith("git rev-parse") ? "oldcommit" : "";
      return { stdout, stderr: "", code: 0 };
    };

    const registry = new DownloaderRegistry();
    registerGitDownloader(registry, { fs, exec });

    const source: ModuleSourceGit = {
      type: "git",
      remote,
      branch: "main",
    };

    const result = await registry.load("/project", cache, source);

    expect(result).to.have.length(1);
    expect(cache.getVersion(cacheKey)).to.equal("git:main:oldcommit");
    expect(execCalls.some((call) => call.startsWith("git reset"))).to.equal(
      false,
    );
  });
});

describe("GitDownloader", () => {
  it("resets to the origin branch after a force-push", async () => {
    const fs = new InMemoryFileSystem();
    const cache = new ModuleCache("/cache", fs);
    await cache.load();

    const remote = "https://github.com/org/repo.git";
    const cacheKey = sanitize(remote);
    await cache.getFolder(cacheKey, true, false);
    await fs.writeFile(
      `/cache/${cacheKey}/package.json`,
      JSON.stringify({ name: "repo", version: "1.0.0" }),
    );
    await fs.writeFile(`/cache/${cacheKey}/.git/HEAD`, "ref: refs/heads/main");
    cache.setVersion(cacheKey, "git:main:oldcommit");

    const execCalls: string[] = [];
    let headCommit = "oldcommit";
    const exec = async (command: string, _options: { cwd?: string }) => {
      execCalls.push(command);
      if (command === "git reset --hard origin/main") {
        headCommit = "forcedcommit";
        return { stdout: "", stderr: "", code: 0 };
      }
      if (command.startsWith("git rev-parse origin/main")) {
        return { stdout: "forcedcommit", stderr: "", code: 0 };
      }
      if (command.startsWith("git rev-parse HEAD")) {
        return { stdout: headCommit, stderr: "", code: 0 };
      }
      return { stdout: "", stderr: "", code: 0 };
    };

    const registry = new DownloaderRegistry();
    registerGitDownloader(registry, { fs, exec });

    const source: ModuleSourceGit = {
      type: "git",
      remote,
      branch: "main",
    };

    await registry.load("/project", cache, source);

    expect(execCalls).to.include("git reset --hard origin/main");
    expect(cache.getVersion(cacheKey)).to.equal("git:main:forcedcommit");
  });

  it("re-clones when the manifest has an entry but the repo folder is missing", async () => {
    const fs = new InMemoryFileSystem();
    const cache = new ModuleCache("/cache", fs);
    await cache.load();

    const remote = "https://github.com/org/repo.git";
    const cacheKey = sanitize(remote);
    cache.setVersion(cacheKey, "git:main:oldcommit");

    const execCalls: string[] = [];
    const exec = async (command: string, _options: { cwd?: string }) => {
      execCalls.push(command);
      if (command.startsWith("git clone")) {
        await fs.writeFile(
          `/cache/${cacheKey}/package.json`,
          JSON.stringify({ name: "repo", version: "1.0.0" }),
        );
        return { stdout: "", stderr: "", code: 0 };
      }
      if (command.startsWith("git rev-parse")) {
        return { stdout: "abcdef", stderr: "", code: 0 };
      }
      if (command.startsWith("git symbolic-ref")) {
        return { stdout: "refs/remotes/origin/main", stderr: "", code: 0 };
      }
      return { stdout: "", stderr: "", code: 0 };
    };

    const registry = new DownloaderRegistry();
    registerGitDownloader(registry, { fs, exec });

    const source: ModuleSourceGit = {
      type: "git",
      remote,
    };

    const result = await registry.load("/project", cache, source);

    expect(result).to.have.length(1);
    expect(execCalls.some((call) => call.startsWith("git clone"))).to.equal(
      true,
    );
    expect(cache.getVersion(cacheKey)).to.equal("git:main:abcdef");
  });
});
