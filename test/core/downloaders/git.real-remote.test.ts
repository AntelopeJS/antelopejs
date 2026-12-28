import type { ModuleSourceGit } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  DownloaderRegistry,
  registerGitDownloader,
} from "../../../src/core/downloaders";
import { ModuleCache } from "../../../src/core/modules";
import { remoteFolderName } from "../../../src/core/output";
import {
  cleanupTempDir,
  makeTempDir,
  readText,
  writeJson,
} from "../../helpers/temp";

const LABEL_FILE = "label.txt";
const FAILING_INSTALL = 'node -e "process.exit(3)"';
const COPY_LABEL =
  "node -e \"fs.appendFileSync('installs.txt', fs.readFileSync('label.txt'))\"";
const REWRITE_TRACKED =
  "node -e \"fs.writeFileSync('tracked.txt', String(process.pid))\"";

function git(repo: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args],
    { cwd: repo, encoding: "utf8", stdio: "pipe" },
  ).trim();
}

/** Commits a version of the module in `repo` whose label file says `label`. */
function commit(repo: string, label: string): string {
  writeJson(path.join(repo, "package.json"), {
    name: "repo",
    version: "1.0.0",
  });
  writeFileSync(path.join(repo, LABEL_FILE), label);
  writeFileSync(path.join(repo, "tracked.txt"), label);
  git(repo, "add", "--all");
  git(repo, "commit", "--quiet", "--message", label);
  return git(repo, "rev-parse", "HEAD");
}

function createRemote(repo: string): string {
  mkdirSync(repo);
  git(repo, "init", "--quiet", "--initial-branch=main");
  commit(repo, "A");
  return repo;
}

function remoteUrl(remote: string): string {
  return decodeURI(pathToFileURL(remote).href);
}

/** Loads the module at `remote` into the cache of `project` as a new run does, and returns its folder. */
async function loadModule(
  project: string,
  remote: string,
  options: Partial<ModuleSourceGit>,
): Promise<string> {
  const registry = new DownloaderRegistry();
  registerGitDownloader(registry);
  const cache = new ModuleCache(path.join(project, "cache"));
  await cache.load();
  const [loaded] = await registry.load(project, cache, {
    type: "git",
    remote: remoteUrl(remote),
    id: "mod",
    ...options,
  });
  return loaded.folder;
}

describe("GitDownloader on a real remote", function () {
  this.timeout(60_000);

  let root: string;
  let remote: string;
  let project: string;

  beforeEach(() => {
    root = makeTempDir("ajs-git-remote-");
    project = path.join(root, "project");
    remote = createRemote(path.join(root, "remote"));
  });

  afterEach(() => {
    cleanupTempDir(root);
  });

  const load = (options: Partial<ModuleSourceGit>) =>
    loadModule(project, remote, options);

  const loadLabel = async (options: Partial<ModuleSourceGit>) =>
    readText(path.join(await load(options), LABEL_FILE));

  it("loads the previous commit again after the install of a newer one failed", async () => {
    const first = git(remote, "rev-parse", "HEAD");
    const second = commit(remote, "B");
    await load({ commit: first, installCommand: COPY_LABEL });
    await assert.rejects(
      load({ commit: second, installCommand: FAILING_INSTALL }),
    );

    expect(
      await loadLabel({ commit: first, installCommand: COPY_LABEL }),
    ).to.equal("A");
  });

  it("does not serve a commit whose install failed once the remote is unreachable", async () => {
    await load({ branch: "main", installCommand: COPY_LABEL });
    commit(remote, "B");
    await assert.rejects(
      load({ branch: "main", installCommand: FAILING_INSTALL }),
    );
    renameSync(remote, `${remote}-gone`);

    await assert.rejects(load({ branch: "main", installCommand: COPY_LABEL }));
  });

  it("moves to another commit after an install changed a tracked file", async () => {
    const first = git(remote, "rev-parse", "HEAD");
    const second = commit(remote, "B");
    await load({ commit: first, installCommand: REWRITE_TRACKED });

    expect(
      await loadLabel({ commit: second, installCommand: REWRITE_TRACKED }),
    ).to.equal("B");
  });

  it("loads the tip of a branch after a pin to that same tip", async () => {
    await load({ branch: "main" });
    const second = commit(remote, "B");
    await load({ commit: second });

    expect(await loadLabel({ branch: "main" })).to.equal("B");
  });

  it("switches to a commit it already fetched when the remote is unreachable", async () => {
    const first = git(remote, "rev-parse", "HEAD");
    const second = commit(remote, "B");
    await load({ commit: first });
    renameSync(remote, `${remote}-gone`);

    expect(await loadLabel({ commit: second })).to.equal("B");
  });

  it("fails when the remote is unreachable and the clone does not know the ref", async () => {
    await load({ branch: "main" });
    renameSync(remote, `${remote}-gone`);

    await assert.rejects(load({ branch: "later" }), /git fetch/);
  });

  it("follows a tag that the remote moved", async () => {
    git(remote, "tag", "stable");
    await load({ commit: "stable" });
    commit(remote, "B");
    git(remote, "tag", "--force", "stable");

    expect(await loadLabel({ commit: "stable" })).to.equal("B");
  });

  it("follows the default branch when the remote renames it", async () => {
    await load({});
    git(remote, "branch", "--move", "main", "trunk");
    commit(remote, "B");

    expect(await loadLabel({})).to.equal("B");
  });

  it("checks out a branch named like a folder of the repository", async () => {
    mkdirSync(path.join(remote, "docs"));
    writeFileSync(path.join(remote, "docs", "page.md"), "page");
    commit(remote, "B");
    git(remote, "checkout", "--quiet", "-b", "docs");
    commit(remote, "DOCS");
    git(remote, "checkout", "--quiet", "main");

    expect(await loadLabel({ branch: "docs" })).to.equal("DOCS");
  });

  it("checks out a branch and a tag whose names hold a plus sign", async () => {
    git(remote, "tag", "v1.0.0+build.5");
    git(remote, "checkout", "--quiet", "-b", "release+1");
    commit(remote, "RELEASE");
    git(remote, "checkout", "--quiet", "main");

    expect(await loadLabel({ branch: "release+1" })).to.equal("RELEASE");
    expect(await loadLabel({ commit: "v1.0.0+build.5" })).to.equal("A");
  });

  it("runs an install command added to a module whose commit did not change, once", async () => {
    await load({ branch: "main" });

    await load({ branch: "main", installCommand: COPY_LABEL });
    const folder = await load({ branch: "main", installCommand: COPY_LABEL });

    expect(readText(path.join(folder, "installs.txt"))).to.equal("A");
  });

  it("gives two modules on two branches of one remote the code of their own branch", async () => {
    git(remote, "checkout", "--quiet", "-b", "next");
    commit(remote, "NEXT");
    const main = await load({ id: "a", branch: "main" });
    const next = await load({ id: "b", branch: "next" });

    expect(readText(path.join(main, LABEL_FILE))).to.equal("A");
    expect(readText(path.join(next, LABEL_FILE))).to.equal("NEXT");
  });

  it("gives the clone of a configured module a name no longer than that of its remote, for the path limit of Windows", async () => {
    const folder = await load({ id: "a-module-with-a-long-id" });

    expect(path.basename(folder)).to.have.lengthOf(
      remoteFolderName(remoteUrl(remote)).length,
    );
  });
});
