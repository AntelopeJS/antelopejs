import { expect } from "chai";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { isObject, isString } from "../src/utils";

const RULE = "core-tar(no-sync-tar)";
const PLUGIN = path.resolve(__dirname, "../tools/lint/no-sync-tar.ts");
const OXLINT = path.join(
  path.dirname(require.resolve("oxlint/package.json")),
  "bin",
  "oxlint",
);

/** Each snippet, the name of its file, and how many reports the rule gives it. */
const SNIPPETS = [
  {
    file: "named-sync-option.ts",
    source: `import { extract } from "tar";\nextract({ file: "a.tgz", cwd: "b", sync: true });\n`,
    reports: 1,
  },
  {
    file: "renamed-sync-option.ts",
    source: `import { x as unpack } from "tar";\nunpack({ "sync": true, file: "a.tgz" });\n`,
    reports: 1,
  },
  {
    file: "namespace-sync-option.ts",
    source: `import * as tar from "tar";\ntar.x({ sync: true, file: "a.tgz" });\nnew tar.Unpack({ sync: true });\n`,
    reports: 2,
  },
  {
    file: "unpack-sync-import.ts",
    source: `import { UnpackSync } from "tar";\nnew UnpackSync({});\n`,
    reports: 1,
  },
  {
    file: "unpack-sync-member.ts",
    source: `import * as tar from "tar";\nnew tar.UnpackSync({});\n`,
    reports: 1,
  },
  {
    file: "async-extract.ts",
    source: `import { extract } from "tar";\nawait extract({ file: "a.tgz", cwd: "b", onwarn: () => undefined });\n`,
    reports: 0,
  },
  {
    file: "sync-option-elsewhere.ts",
    source: `import { extract } from "tar";\nimport { cpSync } from "node:fs";\nconst load = (options: object) => options;\nload({ sync: true });\nconst other = { UnpackSync: 1 };\nexport const used = [extract, cpSync, other.UnpackSync];\n`,
    reports: 0,
  },
];

function reportsByFile(output: string): Map<string, number> {
  const parsed: unknown = JSON.parse(output);
  const diagnostics: unknown[] =
    isObject(parsed) && Array.isArray(parsed.diagnostics)
      ? parsed.diagnostics
      : [];
  const counts = new Map<string, number>();
  for (const diagnostic of diagnostics) {
    if (
      isObject(diagnostic) &&
      diagnostic.code === RULE &&
      isString(diagnostic.filename)
    ) {
      const name = path.basename(diagnostic.filename);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return counts;
}

describe("core-tar/no-sync-tar", () => {
  let counts = new Map<string, number>();

  before(() => {
    const folder = mkdtempSync(path.join(tmpdir(), "no-sync-tar-"));
    try {
      const config = path.join(folder, "oxlintrc.json");
      writeFileSync(
        config,
        JSON.stringify({
          jsPlugins: [PLUGIN],
          rules: { "core-tar/no-sync-tar": "error" },
        }),
      );
      for (const { file, source } of SNIPPETS) {
        writeFileSync(path.join(folder, file), source);
      }
      const args = [OXLINT, "-c", config, "--format", "json", folder];
      let output: string;
      try {
        output = execFileSync(process.execPath, args, {
          encoding: "utf-8",
          stdio: ["ignore", "pipe", "ignore"],
        });
      } catch (error) {
        const stdout = isObject(error) ? error.stdout : undefined;
        output = isString(stdout) ? stdout : "";
      }
      counts = reportsByFile(output);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  for (const { file, reports } of SNIPPETS) {
    it(`reports ${reports} in ${file}`, () => {
      expect(counts.get(file) ?? 0).to.equal(reports);
    });
  }
});
