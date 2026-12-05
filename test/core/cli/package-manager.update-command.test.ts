import { expect } from "chai";

import { getUpdatePackagesCommand } from "../../../src/core/output";
import { InMemoryFileSystem } from "../../helpers/in-memory-filesystem";

const TARGETS = [
  { name: "@scope/a", version: "1.2.3" },
  { name: "b", version: "0.4.5" },
];

async function folder(files: Record<string, string>) {
  const fs = new InMemoryFileSystem();
  for (const [file, content] of Object.entries(files)) {
    await fs.writeFile(`/project/${file}`, content);
  }
  return fs;
}

describe("getUpdatePackagesCommand", () => {
  const cases: Array<[string, Record<string, string>, string]> = [
    [
      "npm without saving a range",
      { "package.json": JSON.stringify({ packageManager: "npm" }) },
      "npm update @scope/a b --no-save",
    ],
    [
      "pnpm pinned to the exact versions, alone",
      { "package.json": JSON.stringify({ packageManager: "pnpm" }) },
      "pnpm update @scope/a@1.2.3 b@0.4.5 --no-save --ignore-workspace",
    ],
    [
      "yarn without --latest",
      { "package.json": JSON.stringify({ packageManager: "yarn" }) },
      "yarn upgrade @scope/a b",
    ],
    [
      "the manager of the lockfile when package.json names none (pnpm)",
      { "package.json": "{}", "pnpm-lock.yaml": "" },
      "pnpm update @scope/a@1.2.3 b@0.4.5 --no-save --ignore-workspace",
    ],
    [
      "the manager of the lockfile when package.json names none (yarn)",
      { "package.json": "{}", "yarn.lock": "" },
      "yarn upgrade @scope/a b",
    ],
    [
      "npm for an npm lockfile",
      { "package.json": "{}", "package-lock.json": "" },
      "npm update @scope/a b --no-save",
    ],
    [
      "npm without a lockfile",
      { "package.json": "{}" },
      "npm update @scope/a b --no-save",
    ],
    [
      "pnpm through the workspace that lists the folder",
      {
        "package.json": "{}",
        "pnpm-workspace.yaml": "packages:\n  - .\n",
      },
      "pnpm update @scope/a@1.2.3 b@0.4.5 --no-save",
    ],
  ];

  for (const [name, files, expected] of cases) {
    it(`gives ${name}`, async () => {
      expect(
        await getUpdatePackagesCommand(
          "/project",
          TARGETS,
          await folder(files),
        ),
      ).to.equal(expected);
    });
  }
});
