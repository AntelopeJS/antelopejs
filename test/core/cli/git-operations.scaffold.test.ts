import { expect } from "chai";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { gitOperationsModule } from "../../../src/cli";
import { serveFiles } from "../../helpers/file-server";
import { cleanupTempDir, makeTempDir, readText } from "../../helpers/temp";

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  ).trim();
}

function buildTemplateRepository(root: string): string {
  const repo = path.join(root, "template.git-source");
  mkdirSync(path.join(repo, ".agents", "skills", "x"), { recursive: true });
  mkdirSync(path.join(repo, ".claude", "skills"), { recursive: true });
  writeFileSync(path.join(repo, ".agents", "skills", "x", "SKILL.md"), "# x\n");
  symlinkSync(
    path.join("..", "..", ".agents", "skills", "x"),
    path.join(repo, ".claude", "skills", "x"),
  );
  writeFileSync(path.join(repo, ".claude", "settings.json"), '{"a":1}\n');
  writeFileSync(path.join(repo, "package.json"), '{"name":"tpl"}\n');
  mkdirSync(path.join(repo, ".github", "workflows"), { recursive: true });
  mkdirSync(path.join(repo, ".github", "scripts"), { recursive: true });
  for (const workflow of ["ci.yml", "module-locks.yml", "next-canary.yml"]) {
    writeFileSync(
      path.join(repo, ".github", "workflows", workflow),
      "on: {}\n",
    );
  }
  for (const script of ["refresh-module-locks.sh", "use-next-previews.mts"]) {
    writeFileSync(path.join(repo, ".github", "scripts", script), "\n");
  }
  git(repo, "init", "--initial-branch=main");
  git(repo, "add", "--all");
  git(repo, "commit", "--message", "fixture");
  return repo;
}

function commitPackageName(repo: string, name: string): void {
  writeFileSync(path.join(repo, "package.json"), `{"name":"${name}"}\n`);
  git(repo, "commit", "--all", "--message", name);
}

/** Makes every fetch that asks for the content of `revision` fail. */
function removePackageJsonObject(repo: string, revision: string): void {
  const id = git(repo, "rev-parse", `${revision}:package.json`);
  rmSync(path.join(repo, ".git", "objects", id.slice(0, 2), id.slice(2)));
}

describe("copyTemplate scaffold", function () {
  let root: string;

  beforeEach(() => {
    root = makeTempDir("antelopejs-scaffold-");
  });

  afterEach(() => {
    cleanupTempDir(root);
  });

  it("leaves out the template agent layer and keeps the rest", async function () {
    this.timeout(30_000);
    const repo = buildTemplateRepository(root);
    expect(
      lstatSync(path.join(repo, ".claude", "skills", "x")).isSymbolicLink(),
    ).to.equal(true);
    const dist = path.join(root, "project");

    await gitOperationsModule.copyTemplate(
      {
        name: "fixture",
        repository: pathToFileURL(repo).href,
        branch: "main",
      },
      dist,
    );

    expect(existsSync(path.join(dist, ".agents"))).to.equal(false);
    expect(existsSync(path.join(dist, ".claude", "skills"))).to.equal(false);
    expect(existsSync(path.join(dist, ".git"))).to.equal(false);
    expect(readText(path.join(dist, ".claude", "settings.json"))).to.equal(
      '{"a":1}\n',
    );
    expect(readText(path.join(dist, "package.json"))).to.equal(
      '{"name":"tpl"}\n',
    );
  });

  it("leaves out the template repository's own workflows and keeps the project's", async function () {
    this.timeout(30_000);
    const repo = buildTemplateRepository(root);
    const dist = path.join(root, "project");

    await gitOperationsModule.copyTemplate(
      {
        name: "fixture",
        repository: pathToFileURL(repo).href,
        branch: "main",
      },
      dist,
    );

    const github = path.join(dist, ".github");
    expect(
      existsSync(path.join(github, "workflows", "module-locks.yml")),
    ).to.equal(false);
    expect(
      existsSync(path.join(github, "workflows", "next-canary.yml")),
    ).to.equal(false);
    expect(existsSync(path.join(github, "scripts"))).to.equal(false);
    expect(readText(path.join(github, "workflows", "ci.yml"))).to.equal(
      "on: {}\n",
    );
  });

  it("keeps the agent layer a target directory already holds", async function () {
    this.timeout(30_000);
    const repo = buildTemplateRepository(root);
    const dist = path.join(root, "existing");
    mkdirSync(path.join(dist, ".agents", "skills", "mine"), {
      recursive: true,
    });
    mkdirSync(path.join(dist, ".claude", "skills", "mine"), {
      recursive: true,
    });
    writeFileSync(
      path.join(dist, ".agents", "skills", "mine", "SKILL.md"),
      "# mine\n",
    );
    writeFileSync(
      path.join(dist, ".claude", "skills", "mine", "SKILL.md"),
      "# mine too\n",
    );

    await gitOperationsModule.copyTemplate(
      {
        name: "fixture",
        repository: pathToFileURL(repo).href,
        branch: "main",
      },
      dist,
    );

    expect(
      readText(path.join(dist, ".agents", "skills", "mine", "SKILL.md")),
    ).to.equal("# mine\n");
    expect(
      readText(path.join(dist, ".claude", "skills", "mine", "SKILL.md")),
    ).to.equal("# mine too\n");
    expect(existsSync(path.join(dist, ".agents", "skills", "x"))).to.equal(
      false,
    );
    expect(existsSync(path.join(dist, ".claude", "skills", "x"))).to.equal(
      false,
    );
    expect(readText(path.join(dist, ".claude", "settings.json"))).to.equal(
      '{"a":1}\n',
    );
  });
});

describe("copyTemplate fetch", function () {
  let root: string;

  beforeEach(() => {
    root = makeTempDir("antelopejs-template-fetch-");
  });

  afterEach(() => {
    cleanupTempDir(root);
  });

  it("fetches neither a tag that shares the branch's name nor the branch's history", async function () {
    this.timeout(30_000);
    const repo = buildTemplateRepository(root);
    const branch = "feature/template";
    git(repo, "switch", "--create", branch);
    commitPackageName(repo, "tagged");
    git(repo, "tag", branch);
    commitPackageName(repo, "branch");
    removePackageJsonObject(repo, "main");
    const dist = path.join(root, "project");

    await gitOperationsModule.copyTemplate(
      { name: "fixture", repository: pathToFileURL(repo).href, branch },
      dist,
    );

    expect(readText(path.join(dist, "package.json"))).to.equal(
      '{"name":"branch"}\n',
    );
  });

  it("does not give up on a server that refuses a shallow fetch", async function () {
    this.timeout(30_000);
    const repo = buildTemplateRepository(root);
    git(repo, "update-server-info");
    const server = await serveFiles(path.join(repo, ".git"));
    const dist = path.join(root, "project");

    try {
      await gitOperationsModule.copyTemplate(
        { name: "fixture", repository: server.url, branch: "main" },
        dist,
      );
    } finally {
      await server.close();
    }

    expect(readText(path.join(dist, "package.json"))).to.equal(
      '{"name":"tpl"}\n',
    );
  });
});
