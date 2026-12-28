import { expect } from "chai";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  DownloaderRegistry,
  registerPackageDownloader,
} from "../../../src/core/downloaders";
import { ModuleCache } from "../../../src/core/modules";
import { defined } from "../../helpers/defined";
import { redirectHome } from "../../helpers/home";
import {
  type PackageRegistry,
  redirectPackageManagers,
  startPackageRegistry,
} from "../../helpers/package-registry";
import {
  cleanupTempDir,
  makeTempDir,
  readText,
  writeJson,
} from "../../helpers/temp";

const MODULE = "@acme/module";
const DEPENDENCY = "@acme/dependency";
const TIMEOUT_MS = 120_000;

/** A registry publishing `@acme` packages that name `origin` as what they implement. */
function startAcmeRegistry(
  root: string,
  origin: string,
): Promise<PackageRegistry> {
  const antelopeJs = { implements: [origin] };
  return startPackageRegistry(path.join(root, origin), [
    {
      name: MODULE,
      versions: ["1.2.0"],
      manifests: {
        "1.2.0": { antelopeJs, dependencies: { [DEPENDENCY]: "1.0.0" } },
      },
    },
    {
      name: DEPENDENCY,
      versions: ["1.0.0"],
      manifests: { "1.0.0": { antelopeJs } },
    },
  ]);
}

let root: string;
let project: string;
let cache: ModuleCache;
let restoreHome: () => void;

function useProject(): void {
  beforeEach(async () => {
    root = makeTempDir("ajs-project-registries-");
    project = path.join(root, "workspace", "project");
    mkdirSync(project, { recursive: true });
    restoreHome = redirectHome(path.join(root, "home"));
    mkdirSync(path.join(root, "home"));
    cache = new ModuleCache(path.join(project, ".antelope", "cache"));
    await cache.load();
  });

  afterEach(() => {
    restoreHome();
    cleanupTempDir(root);
  });
}

describe("PackageDownloader in a project whose .npmrc names the registry of a scope another registry also publishes", function () {
  this.timeout(TIMEOUT_MS);
  useProject();
  let registries: PackageRegistry[];
  let restoreManagers: () => void;

  beforeEach(async () => {
    const published = await startAcmeRegistry(root, "public");
    const internal = await startAcmeRegistry(root, "private");
    registries = [published, internal];
    restoreManagers = redirectPackageManagers(published, root);
    writeFileSync(
      path.join(project, ".npmrc"),
      `@acme:registry=${internal.url}\n`,
    );
  });

  afterEach(async () => {
    restoreManagers();
    await Promise.all(registries.map((registry) => registry.close()));
  });

  for (const version of ["1.2.0", "^1.0.0"]) {
    it(`installs ${version} and its dependency from the project's registry`, async () => {
      const registry = new DownloaderRegistry();
      registerPackageDownloader(registry, { project });

      const [{ folder }] = await registry.load(project, cache, {
        type: "package",
        package: MODULE,
        version,
      });

      for (const installed of [
        folder,
        path.join(folder, "node_modules", DEPENDENCY),
      ]) {
        expect(
          JSON.parse(readText(path.join(installed, "package.json"))),
        ).to.deep.include({ antelopeJs: { implements: ["private"] } });
      }
      expect(existsSync(path.join(folder, ".npmrc"))).to.equal(false);
    });
  }
});

describe("PackageDownloader in a project whose .npmrc names a registry", () => {
  useProject();

  it("gives each command the user's settings, then the registry settings of the workspace and of the project, in a private file it deletes", async () => {
    writeFileSync(
      path.join(root, "home", ".npmrc"),
      "@acme:registry=http://user.example/\nfund=false",
    );
    writeFileSync(
      path.join(root, "workspace", "pnpm-workspace.yaml"),
      "packages: [project]\n",
    );
    writeFileSync(
      path.join(root, "workspace", ".npmrc"),
      "@acme:registry=http://workspace.example/\nregistry = http://all.example/\n",
    );
    writeFileSync(
      path.join(project, ".npmrc"),
      "package-lock=false\r\n@acme:registry=http://project.example/\r\n//project.example/:_authToken=${ACME_TOKEN}\r\n",
    );
    const seen: { command: string; settings: string[]; mode: number }[] = [];
    const files: string[] = [];
    const registry = new DownloaderRegistry();
    registerPackageDownloader(registry, {
      project,
      exec: async (command, options) => {
        const file = defined(options.env?.npm_config_userconfig);
        files.push(file, defined(options.env?.pnpm_config_npmrc_auth_file));
        seen.push({
          command,
          settings: readText(file).split("\n").filter(Boolean),
          mode: statSync(file).mode & 0o077,
        });
        return command.startsWith("npm view")
          ? { stdout: '"1.2.0"', stderr: "", code: 0 }
          : { stdout: "module.tgz", stderr: "", code: 0 };
      },
      extract: async (_from, to) =>
        writeJson(path.join(to, "package", "package.json"), {
          name: MODULE,
          version: "1.2.0",
        }),
      getInstallCommand: async () => "npm install",
    });

    await registry.load(project, cache, {
      type: "package",
      package: MODULE,
      version: "^1.0.0",
    });

    expect(seen.map(({ command }) => command)).to.deep.equal([
      `npm view "${MODULE}@^1.0.0" version --json`,
      `npm pack "${MODULE}@1.2.0"`,
      "npm install",
    ]);
    for (const { settings, mode } of seen) {
      expect(settings).to.deep.equal([
        "@acme:registry=http://user.example/",
        "fund=false",
        "@acme:registry=http://workspace.example/",
        "registry = http://all.example/",
        "@acme:registry=http://project.example/",
        "//project.example/:_authToken=${ACME_TOKEN}",
      ]);
      expect(process.platform === "win32" ? 0 : mode).to.equal(0);
    }
    expect(new Set(files).size).to.equal(seen.length);
    expect(files.filter((file) => existsSync(file))).to.deep.equal([]);
  });
});
