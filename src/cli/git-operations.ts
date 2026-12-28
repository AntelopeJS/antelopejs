import fs, { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import {
  ExecError,
  ExecuteCMD,
  getProcessUi,
  remoteFolderName,
} from "../core/output";
import {
  decodeGitManifest,
  decodeInterfaceManifest,
  type GitManifest,
  type InterfaceManifest,
  type Template,
} from "./catalog-manifest";

export type {
  GitManifest,
  InterfaceManifest,
  ModuleInterfaceInfo,
  Template,
} from "./catalog-manifest";
import { acquireLock } from "./lock";

async function runGitCommand(command: string, cwd: string): Promise<void> {
  const result = await ExecuteCMD(command, { cwd });
  if (result.code !== 0) {
    throw new ExecError({ ...result, command });
  }
}

async function setupGit(
  cachePath: string,
  git: string,
  folderName: string,
  branch?: string,
) {
  const branchArgument = branch ? `--branch ${branch} ` : "";
  await runGitCommand(
    `git clone --filter=blob:none --no-checkout --depth 1 --sparse ${branchArgument}${git} ${folderName}`,
    cachePath,
  );
  const folderPath = path.join(cachePath, folderName);
  await runGitCommand(
    "git sparse-checkout add manifest.json --skip-checks",
    folderPath,
  );
  await runGitCommand("git checkout", folderPath);
}

const reportedStaleCatalogs = new Set<string>();

function reportStaleCatalog(git: string): void {
  if (reportedStaleCatalogs.has(git)) {
    return;
  }
  reportedStaleCatalogs.add(git);
  getProcessUi().message("warn", `Could not update the catalog of ${git}`, {
    detail: "Using the copy downloaded earlier, which may be out of date.",
  });
}

/**
 * Moves the clone in `folderPath` to the newest upstream commit, whatever its
 * own history. `--git-dir` keeps git from looking for a repository in the
 * parent folders when the clone is incomplete.
 */
async function updateGit(folderPath: string, branch = "HEAD"): Promise<void> {
  await runGitCommand(
    `git --git-dir=.git fetch --depth 1 origin ${branch}`,
    folderPath,
  );
  await runGitCommand("git --git-dir=.git reset --hard FETCH_HEAD", folderPath);
}

async function loadGit(git: string, branch?: string): Promise<string> {
  const folderName = remoteFolderName(git);
  const cachePath = path.join(homedir(), ".antelopejs", "cache");

  if (!(await stat(cachePath).catch(() => false))) {
    mkdirSync(cachePath, { recursive: true });
  }

  const folderPath = path.join(cachePath, folderName);

  if (fs.existsSync(folderPath)) {
    try {
      await updateGit(folderPath, branch);
      return folderPath;
    } catch {
      if (fs.existsSync(path.join(folderPath, "manifest.json"))) {
        reportStaleCatalog(git);
        return folderPath;
      }
      rmSync(folderPath, { recursive: true, force: true });
    }
  }
  await setupGit(cachePath, git, folderName, branch);
  return folderPath;
}

/**
 * The short name of a template that `--template` accepts: its name in lower
 * case, with each run of characters other than letters and digits replaced by
 * one `-` and none left at either end ("DMS Demo" becomes "dms-demo").
 */
export function templateSlug(template: Pick<Template, "name">): string {
  return template.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Finds the template an answer designates: by its exact name, which older
 * scripts pass, or else by its slug.
 */
export function findTemplate(
  templates: Template[],
  answer: string | undefined,
): Template | undefined {
  return (
    templates.find((template) => template.name === answer) ??
    templates.find((template) => templateSlug(template) === answer)
  );
}

export async function loadManifestFromGit(git: string): Promise<GitManifest> {
  const releaseLock = await acquireLock(`git-${remoteFolderName(git)}`);
  try {
    const folderPath = await loadGit(git);
    const manifestPath = path.join(folderPath, "manifest.json");
    return decodeGitManifest(
      fs.readFileSync(manifestPath, "utf8"),
      manifestPath,
    );
  } finally {
    await releaseLock();
  }
}

export interface InterfaceInfo {
  name: string;
  folderPath: string;
  gitPath: string;
  manifest: InterfaceManifest;
}

async function getInterfaceInfo(
  gitPath: string,
  interface_: string,
): Promise<InterfaceInfo | undefined> {
  const iFolderPath = path.join(gitPath, "interfaces", interface_);

  if (!(await stat(iFolderPath).catch(() => false))) {
    return undefined;
  }

  const manifestPath = path.join(iFolderPath, "manifest.json");
  return {
    name: interface_,
    folderPath: iFolderPath,
    gitPath,
    manifest: decodeInterfaceManifest(
      fs.readFileSync(manifestPath, "utf8"),
      manifestPath,
    ),
  };
}

export async function loadInterfaceFromGit(
  git: string,
  interface_: string,
): Promise<InterfaceInfo | undefined> {
  const releaseLock = await acquireLock(`git-${remoteFolderName(git)}`);
  try {
    const folderPath = await loadGit(git);

    await ExecuteCMD(
      `git sparse-checkout add interfaces/${interface_}/manifest.json --skip-checks`,
      {
        cwd: folderPath,
      },
    );

    const interfaceInfo = await getInterfaceInfo(folderPath, interface_);

    return interfaceInfo;
  } finally {
    await releaseLock();
  }
}

export async function loadInterfacesFromGit(
  git: string,
  interfaces: string[],
): Promise<Record<string, InterfaceInfo>> {
  const releaseLock = await acquireLock(`git-${remoteFolderName(git)}`);
  try {
    const folderPath = await loadGit(git);

    const sparseCheckoutPaths = interfaces
      .map((interface_) => `interfaces/${interface_}/manifest.json`)
      .join(" ");

    await ExecuteCMD(
      `git sparse-checkout add ${sparseCheckoutPaths} --skip-checks`,
      { cwd: folderPath },
    );

    const interfacesInfo: Record<string, InterfaceInfo> = {};

    for (const interface_ of interfaces) {
      const interfaceInfo = await getInterfaceInfo(folderPath, interface_);
      if (interfaceInfo) {
        interfacesInfo[interface_] = interfaceInfo;
      }
    }

    return interfacesInfo;
  } finally {
    await releaseLock();
  }
}

/**
 * Paths, relative to a template repository root and written with `/`, that a
 * scaffold never checks out: the template's own agent layer (its verification
 * skill and the symlinks that expose it), and the workflows and scripts that
 * maintain the template repository itself, whose jobs a project would skip on
 * every run, along with the template's Renovate config, since a project sets
 * up its own. `.claude/settings.json` is not listed because templates ship it
 * on purpose. They are left out through a sparse checkout, so files the target
 * directory already holds at these paths are kept.
 */
export const SCAFFOLD_EXCLUDED_PATHS = [
  ".agents",
  ".claude/skills",
  ".github/workflows/module-locks.yml",
  ".github/workflows/next-canary.yml",
  ".github/scripts",
  "renovate.json",
] as const;

function scaffoldSparsePatterns(): string {
  const exclusions = SCAFFOLD_EXCLUDED_PATHS.flatMap((excluded) => [
    `!/${excluded}`,
    `!/${excluded}/`,
  ]);
  return ["/*", ...exclusions, ""].join("\n");
}

export async function copyTemplate(template: Template, distPath: string) {
  mkdirSync(distPath, { recursive: true });
  await ExecuteCMD("git init", {
    cwd: distPath,
  });

  await ExecuteCMD(`git remote add origin ${template.repository}`, {
    cwd: distPath,
  });

  await ExecuteCMD(
    `git fetch --depth 1 --no-tags origin +refs/heads/${template.branch}:refs/remotes/origin/${template.branch}`,
    { cwd: distPath },
  ).catch(() => ExecuteCMD("git fetch", { cwd: distPath }));

  await ExecuteCMD("git config core.sparseCheckout true", {
    cwd: distPath,
  });
  const gitInfo = path.join(distPath, ".git", "info");
  mkdirSync(gitInfo, { recursive: true });
  writeFileSync(
    path.join(gitInfo, "sparse-checkout"),
    scaffoldSparsePatterns(),
  );

  await ExecuteCMD(`git reset --hard origin/${template.branch}`, {
    cwd: distPath,
  });

  rmSync(path.join(distPath, ".git"), { recursive: true, force: true });
}
