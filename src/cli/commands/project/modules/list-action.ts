import type {
  ModuleSource,
  ModuleSourceGit,
  ModuleSourceLocal,
  ModuleSourceLocalFolder,
  ModuleSourcePackage,
} from "@antelopejs/interface-core/config";

import { ConfigLoader } from "../../../../core/config";
import { NodeFileSystem } from "../../../../core/filesystem";
import {
  getProcessUi,
  pluralize,
  redactSecrets,
  writeData,
  type TableColumn,
  type Ui,
} from "../../../../core/output";
import { scopedCommand } from "../../shared/next-steps";
import { resolveProjectContext } from "../../shared/project-command";

interface ListOptions {
  project: string;
  env?: string;
  json?: boolean;
}

interface ModuleListing {
  name: string;
  source: ModuleSource;
}

interface SourceSummary {
  kind: string;
  reference: string;
}

interface ModuleRow extends SourceSummary {
  name: string;
}

const SHORT_COMMIT_LENGTH = 8;
const ADD_MODULE_COMMAND = "ajs project modules add <name>";

function packageReference(
  source: ModuleSourcePackage,
  moduleName: string,
): string {
  return source.package === moduleName
    ? source.version
    : `${source.package}@${source.version}`;
}

function gitReference(source: ModuleSourceGit): string {
  const branch = source.branch ? `branch ${source.branch}` : "";
  const commit = source.commit
    ? `commit ${source.commit.substring(0, SHORT_COMMIT_LENGTH)}`
    : "";
  return [source.remote, branch, commit].filter(Boolean).join(" ");
}

function isPackageSource(source: ModuleSource): source is ModuleSourcePackage {
  return source.type === "package";
}

function isGitSource(source: ModuleSource): source is ModuleSourceGit {
  return source.type === "git";
}

function isLocalSource(source: ModuleSource): source is ModuleSourceLocal {
  return source.type === "local";
}

function isFolderSource(
  source: ModuleSource,
): source is ModuleSourceLocalFolder {
  return source.type === "local-folder";
}

function summarizeSource(listing: ModuleListing): SourceSummary {
  const { source, name } = listing;
  if (isPackageSource(source)) {
    return { kind: "npm", reference: packageReference(source, name) };
  }
  if (isGitSource(source)) {
    return { kind: "git", reference: gitReference(source) };
  }
  if (isLocalSource(source)) {
    return { kind: "local", reference: source.path };
  }
  if (isFolderSource(source)) {
    return { kind: "folder", reference: source.path };
  }
  throw new Error("Unknown module source");
}

const MODULE_COLUMNS: TableColumn<ModuleRow>[] = [
  { header: "Name", value: (row) => row.name },
  { header: "Source", value: (row) => row.kind },
  { header: "Reference", value: (row) => redactSecrets(row.reference) },
];

function renderModuleList(
  modules: ModuleListing[],
  location: string,
  ui: Ui,
  options: ListOptions,
): void {
  if (modules.length === 0) {
    ui.message("info", `No modules in ${location}`);
    ui.message(
      "hint",
      `Add one with ${scopedCommand(ADD_MODULE_COMMAND, options)}`,
    );
    return;
  }
  const rows = modules.map((listing) => ({
    name: listing.name,
    ...summarizeSource(listing),
  }));
  ui.message("info", `${pluralize(rows.length, "module")} in ${location}`);
  ui.table(rows, MODULE_COLUMNS);
}

async function listModules(options: ListOptions, ui: Ui): Promise<void> {
  const { config, environment } = await resolveProjectContext(
    options.project,
    options.env,
  );
  const loader = new ConfigLoader(new NodeFileSystem());
  const antelopeConfig = await loader.load(options.project, environment);
  const modules = Object.entries(antelopeConfig.modules).map(
    ([name, entry]) => ({
      name,
      source: entry.source,
    }),
  );
  writeData(ui, {
    data: modules,
    isJson: options.json,
    render: (target) =>
      renderModuleList(
        modules,
        `${config.name} (${environment})`,
        target,
        options,
      ),
  });
}

export function listModulesAction(ui: Ui = getProcessUi()) {
  return (options: ListOptions) => listModules(options, ui);
}
