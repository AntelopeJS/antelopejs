import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { stringify } from "yaml";

import { buildProcessInvocation } from "../../src/core/output";
import { isObject } from "../../src/utils";
import {
  declaredInterfaceCoreRange,
  overriddenInterfaceCore,
  repositoryInterfaceCoreRange,
} from "../helpers/interface-core-override";
import { repositoryReleaseAgeExclusions } from "../helpers/release-age-exclusions";
import { listDirectory } from "../helpers/temp";

const root = path.resolve(__dirname, "../..");
const interfaceCoreRange = repositoryInterfaceCoreRange(root);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ajs-package-consumer-"));
const packFolder = path.join(temp, "pack");
const consumerFolder = path.join(temp, "consumer");
const pinnedInterfaceCores = ["0.0.4", "0.0.11"];
const typeScriptCompiler = path.join(
  root,
  "node_modules",
  "typescript",
  "bin",
  "tsc",
);
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const builtEntry = path.join(root, "dist", "index.js");
const skillsFolder = "skills";
const skillFile = "SKILL.md";
const interfaceCoreTarball =
  process.env.ANTELOPE_INTERFACE_CORE_TARBALL ?? overriddenInterfaceCore(root);
const interfaceCoreSpec = interfaceCoreTarball
  ? `file:${interfaceCoreTarball}`
  : "0.2.5";

function run(command: string, args: string[], cwd: string): string {
  const invocation = buildProcessInvocation(command, args);
  const result = spawnSync(invocation.executable, invocation.args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} exited with ${result.status ?? result.signal}\n${result.stdout}`,
    );
  }
  return result.stdout;
}

function assertBuilt(): void {
  if (!fs.existsSync(builtEntry)) {
    throw new Error(
      `Missing ${path.relative(root, builtEntry)}; run pnpm build before packing.`,
    );
  }
}

function packCore(): string {
  assertBuilt();
  fs.mkdirSync(packFolder, { recursive: true });
  run(
    pnpm,
    [
      "pack",
      "--config.ignore-scripts=true",
      "--pack-destination",
      packFolder,
      "--json",
    ],
    root,
  );
  const tarball = listDirectory(packFolder).find((file) =>
    file.endsWith(".tgz"),
  );
  if (!tarball) {
    throw new Error("pnpm pack did not produce a tarball.");
  }
  return path.join(packFolder, tarball);
}

function readFromTarball(tarball: string, args: string[]): string {
  const [flags, ...members] = args;
  return run(
    "tar",
    [flags, path.basename(tarball), ...members],
    path.dirname(tarball),
  );
}

function inspectManifest(tarball: string): void {
  const content = readFromTarball(tarball, ["-xOf", "package/package.json"]);
  if (declaredInterfaceCoreRange(content) !== interfaceCoreRange) {
    throw new Error(
      "Packed core does not pin interface-core to the minor it implements.",
    );
  }
  if (/github:AntelopeJS\/interface-core|patches\//.test(content)) {
    throw new Error(
      "Packed core contains a workspace-only dependency override.",
    );
  }
  const manifest: unknown = JSON.parse(content);
  const dependencies = isObject(manifest) ? manifest.dependencies : undefined;
  if (isObject(dependencies) && "mocha" in dependencies) {
    throw new Error(
      "Packed core installs mocha, whose minimatch ^10 carries GHSA-g3hv-75wg-m249; the module that runs ajs module test installs it.",
    );
  }
}

function runModuleTest(moduleFolder: string): SpawnSyncReturns<string> {
  const cli = path.join(
    consumerFolder,
    "node_modules",
    "@antelopejs",
    "core",
    "dist",
    "core",
    "cli",
    "index.js",
  );
  return spawnSync(process.execPath, [cli, "module", "test", moduleFolder], {
    cwd: consumerFolder,
    encoding: "utf8",
  });
}

function verifyModuleTestMocha(): void {
  const moduleFolder = path.join(temp, "mocha-module");
  fs.mkdirSync(path.join(moduleFolder, "test"), { recursive: true });
  fs.writeFileSync(
    path.join(moduleFolder, "package.json"),
    JSON.stringify({
      name: "mocha-module",
      version: "1.0.0",
      private: true,
      antelopeJs: { test: "antelope.test.js" },
      devDependencies: { mocha: "12.0.3" },
    }),
  );
  fs.writeFileSync(
    path.join(moduleFolder, "antelope.test.js"),
    'module.exports = { name: "mocha-module", modules: {}, test: { folder: "test" } };\n',
  );
  fs.writeFileSync(
    path.join(moduleFolder, "test", "pass.test.js"),
    'describe("mocha-module", () => { it("passes", () => {}); });\n',
  );

  const missing = runModuleTest(moduleFolder);
  if (
    missing.status === 0 ||
    !`${missing.stdout}${missing.stderr}`.includes(
      "npm install --save-dev mocha",
    )
  ) {
    throw new Error(
      `ajs module test without mocha exited with ${missing.status} and did not say to install it:\n${missing.stdout}${missing.stderr}`,
    );
  }

  run(pnpm, ["install", "--ignore-workspace"], moduleFolder);
  const installed = runModuleTest(moduleFolder);
  if (installed.status !== 0 || !installed.stdout.includes("1 passing")) {
    throw new Error(
      `ajs module test with the module's mocha exited with ${installed.status}:\n${installed.stdout}${installed.stderr}`,
    );
  }
}

function inspectSkills(tarball: string): void {
  const content = readFromTarball(tarball, ["-xOf", "package/package.json"]);
  const manifest: unknown = JSON.parse(content);
  const antelopeJs = isObject(manifest) ? manifest.antelopeJs : undefined;
  const skills = isObject(antelopeJs) ? antelopeJs.skills : undefined;
  if (!Array.isArray(skills) || !skills.includes(`./${skillsFolder}`)) {
    throw new Error("Packed core does not declare its agent skills.");
  }
  const packedFiles = readFromTarball(tarball, ["-tf"]).split(/\r?\n/);
  const missing = listDirectory(path.join(root, skillsFolder))
    .map((skill) => `package/${skillsFolder}/${skill}/${skillFile}`)
    .filter((file) => !packedFiles.includes(file));
  if (missing.length > 0) {
    const packedSkills = packedFiles.filter((file) =>
      file.includes(`/${skillsFolder}/`),
    );
    throw new Error(
      `Packed core misses agent skills: ${missing.join(", ")}; packed: ${JSON.stringify(packedSkills)}`,
    );
  }
}

function installConsumer(tarball: string): void {
  fs.mkdirSync(consumerFolder, { recursive: true });
  fs.writeFileSync(
    path.join(consumerFolder, "package.json"),
    JSON.stringify({
      private: true,
      dependencies: {
        "@antelopejs/core": `file:${tarball}`,
        "@antelopejs/interface-core": interfaceCoreSpec,
        "@types/node": "24.19.5",
        "reflect-metadata": "0.2.2",
      },
    }),
  );
  fs.writeFileSync(
    path.join(consumerFolder, "pnpm-workspace.yaml"),
    stringify({
      minimumReleaseAgeExclude: repositoryReleaseAgeExclusions(root),
      overrides: interfaceCoreTarball
        ? { "@antelopejs/interface-core": interfaceCoreSpec }
        : undefined,
    }),
  );
  run(pnpm, ["install"], consumerFolder);
}

function verifyConsumer(
  script: string,
  folder = consumerFolder,
  args: string[] = [],
): void {
  const source = path.join(__dirname, script);
  const target = path.join(folder, script);
  fs.copyFileSync(source, target);
  run(process.execPath, [target, ...args], folder);
}

function verifyTypes(
  name: string,
  source: string,
  module: "commonjs" | "node16",
): void {
  fs.writeFileSync(path.join(consumerFolder, `${name}.ts`), source);
  fs.writeFileSync(
    path.join(consumerFolder, `tsconfig.${name}.json`),
    JSON.stringify({
      compilerOptions: {
        target: "ES2020",
        lib: ["ES2020"],
        module,
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        esModuleInterop: true,
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
        types: ["node"],
      },
      files: [`${name}.ts`],
    }),
  );
  run(
    process.execPath,
    [typeScriptCompiler, "-p", `tsconfig.${name}.json`],
    consumerFolder,
  );
}

function verifyEs2020Types(): void {
  verifyTypes("types", 'export * from "@antelopejs/core";\n', "commonjs");
}

function verifyCliTypes(): void {
  verifyTypes("cli-types", 'export * from "@antelopejs/core/cli";\n', "node16");
}

function verifyPinnedConsumer(tarball: string, version: string): void {
  const pinnedFolder = path.join(temp, `pinned-${version}`);
  fs.mkdirSync(pinnedFolder, { recursive: true });
  fs.writeFileSync(
    path.join(pinnedFolder, "package.json"),
    JSON.stringify({
      private: true,
      dependencies: {
        "@antelopejs/core": `file:${tarball}`,
        "@antelopejs/interface-core": version,
        "reflect-metadata": "0.2.2",
      },
    }),
  );
  fs.writeFileSync(
    path.join(pinnedFolder, "pnpm-workspace.yaml"),
    `overrides:\n  "@antelopejs/interface-core": "${version}"\n`,
  );
  run(pnpm, ["install"], pinnedFolder);
  verifyConsumer("verify-pinned-interface-core.cjs", pinnedFolder, [
    version,
    interfaceCoreRange,
  ]);
}

try {
  const tarball = packCore();
  inspectManifest(tarball);
  inspectSkills(tarball);
  installConsumer(tarball);
  verifyConsumer("verify.cjs");
  verifyConsumer("verify-cli.cjs");
  verifyConsumer("verify-cli-api.cjs");
  verifyModuleTestMocha();
  verifyEs2020Types();
  verifyCliTypes();
  for (const version of pinnedInterfaceCores) {
    verifyPinnedConsumer(tarball, version);
  }
  process.stdout.write(
    "Package consumer routing, CLI startup, CLI API, module test mocha, ES2020 types, CLI types and pinned interface-core verified.\n",
  );
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
