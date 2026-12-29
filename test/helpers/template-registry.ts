import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import sinon from "sinon";

import type { gitOperationsModule } from "../../src/cli";
import { cliUiModule as cliUi } from "../../src/core/output";
import { saveEnvironment } from "./environment";
import { UNSET_EXIT_CODE } from "./exit-code";
import { cleanupTempDir, makeTempDir } from "./temp";

export const TEMPLATE_NAME = "Only In Custom Registry";
export const UNREACHABLE_REGISTRY = "file:///nonexistent/registry.git";

/** Where corepack keeps what it downloads during the tests, whatever home folder a test has. */
const COREPACK_FOLDER = path.resolve(
  __dirname,
  "../../node_modules/.cache/corepack",
);

const ENVIRONMENT_KEYS = [
  "HOME",
  "USERPROFILE",
  "COREPACK_HOME",
  "ANTELOPEJS_GIT",
  "npm_config_offline",
  "GIT_CONFIG_NOSYSTEM",
];
const GIT_IDENTITY = [
  "-c",
  "user.name=fixture",
  "-c",
  "user.email=fixture@example.invalid",
  "-c",
  "commit.gpgsign=false",
];

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", [...GIT_IDENTITY, ...args], { cwd, stdio: "ignore" });
}

function commitRepository(repo: string): void {
  git(repo, "init", "--initial-branch=main");
  git(repo, "add", "--all");
  git(repo, "commit", "--message", "fixture");
}

function buildTemplate(root: string, files: Record<string, string>): string {
  const repo = path.join(root, "template");
  mkdirSync(repo);
  writeFileSync(path.join(repo, "package.json"), '{"name":"custom-tpl"}\n');
  writeFileSync(
    path.join(repo, "antelope.config.ts"),
    "export default { name: 'custom', modules: {} };\n",
  );
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), content);
  }
  commitRepository(repo);
  return repo;
}

/**
 * A template registry on disk: a git repository whose manifest lists one
 * project template, backed by a template repository, both real. `fields`
 * adds manifest fields to the template, and `files` adds files to its
 * repository, by path relative to it.
 */
export function buildRegistry(
  root: string,
  fields: Partial<gitOperationsModule.Template> = {},
  files: Record<string, string> = {},
): string {
  const template = buildTemplate(root, files);
  const repo = path.join(root, "registry");
  mkdirSync(repo);
  writeFileSync(
    path.join(repo, "manifest.json"),
    JSON.stringify({
      interfaces: {},
      starredInterfaces: [],
      templates: [],
      projectTemplates: [
        {
          name: TEMPLATE_NAME,
          repository: pathToFileURL(template).href,
          branch: "main",
          packageManager: "npm",
          ...fields,
        },
      ],
    }),
  );
  commitRepository(repo);
  return repo;
}

/** Replaces the only commit of a registry by one whose manifest lists no template. */
export function rewriteRegistryHistory(repo: string): void {
  writeFileSync(
    path.join(repo, "manifest.json"),
    JSON.stringify({
      interfaces: {},
      starredInterfaces: [],
      templates: [],
      projectTemplates: [],
    }),
  );
  git(repo, "commit", "--all", "--amend", "--message", "rewritten");
}

/**
 * Gives the test its own home folder whose CLI setting points at a missing
 * registry, and returns the function that puts the environment back. Git
 * reads no system configuration either, so a host setting such as Git for
 * Windows' `core.autocrlf=true` does not rewrite the files a test checks out.
 */
export function isolateHome(root: string): () => void {
  const restore = saveEnvironment(ENVIRONMENT_KEYS);
  const home = path.join(root, "home");
  mkdirSync(path.join(home, ".antelopejs"), { recursive: true });
  writeFileSync(
    path.join(home, ".antelopejs", "config.json"),
    JSON.stringify({ git: UNREACHABLE_REGISTRY }),
  );
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.COREPACK_HOME = COREPACK_FOLDER;
  delete process.env.ANTELOPEJS_GIT;
  process.env.npm_config_offline = "true";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  return restore;
}

export interface InitSandbox {
  root: string;
  projectDir: string;
}

/**
 * Registers hooks that give each test its own isolated home, temp folder,
 * project path, and stubbed spinners and console output.
 */
export function useInitSandbox(prefix: string): InitSandbox {
  const sandbox: InitSandbox = { root: "", projectDir: "" };
  let restoreEnvironment: (() => void) | undefined;

  beforeEach(() => {
    sandbox.root = makeTempDir(prefix);
    sandbox.projectDir = path.join(sandbox.root, "project");
    restoreEnvironment = isolateHome(sandbox.root);
    sinon.stub(cliUi.Spinner.prototype, "start").resolves();
    sinon.stub(cliUi.Spinner.prototype, "succeed").resolves();
    sinon.stub(cliUi.Spinner.prototype, "fail").resolves();
    sinon.stub(cliUi.Spinner.prototype, "update").resolves();
    sinon.stub(console, "log");
  });

  afterEach(() => {
    sinon.restore();
    restoreEnvironment?.();
    process.exitCode = UNSET_EXIT_CODE;
    cleanupTempDir(sandbox.root);
  });

  return sandbox;
}
