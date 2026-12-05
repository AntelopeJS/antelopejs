import { expect } from "chai";

import { getUpdatePackagesPlan } from "../../../src/core/output";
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

describe("getUpdatePackagesPlan", () => {
  const cases: Array<
    [
      string,
      Record<string, string>,
      Awaited<ReturnType<typeof getUpdatePackagesPlan>>,
    ]
  > = [
    [
      "npm exact, without writing a lockfile it does not have",
      { "package.json": JSON.stringify({ packageManager: "npm" }) },
      { update: "npm install @scope/a@1.2.3 b@0.4.5 --no-save" },
    ],
    [
      "npm exact, then the lockfile read again against the restored range",
      {
        "package.json": JSON.stringify({ packageManager: "npm" }),
        "package-lock.json": "",
      },
      {
        update: "npm install @scope/a@1.2.3 b@0.4.5",
        relock: "npm install --package-lock-only",
      },
    ],
    [
      "pnpm pinned to the exact versions, alone",
      { "package.json": JSON.stringify({ packageManager: "pnpm" }) },
      {
        update:
          "pnpm update @scope/a@1.2.3 b@0.4.5 --no-save --ignore-workspace",
      },
    ],
    [
      "yarn pinned to the exact versions",
      { "package.json": JSON.stringify({ packageManager: "yarn" }) },
      { update: "yarn upgrade @scope/a@1.2.3 b@0.4.5" },
    ],
    [
      "the manager of the lockfile when package.json names none (pnpm)",
      { "package.json": "{}", "pnpm-lock.yaml": "" },
      {
        update:
          "pnpm update @scope/a@1.2.3 b@0.4.5 --no-save --ignore-workspace",
      },
    ],
    [
      "the manager of the lockfile when package.json names none (yarn)",
      { "package.json": "{}", "yarn.lock": "" },
      { update: "yarn upgrade @scope/a@1.2.3 b@0.4.5" },
    ],
    [
      "npm before yarn and pnpm when the folder holds several lockfiles",
      {
        "package.json": "{}",
        "pnpm-lock.yaml": "",
        "yarn.lock": "",
        "package-lock.json": "",
      },
      {
        update: "npm install @scope/a@1.2.3 b@0.4.5",
        relock: "npm install --package-lock-only",
      },
    ],
    [
      "yarn before pnpm when the folder holds both lockfiles",
      { "package.json": "{}", "pnpm-lock.yaml": "", "yarn.lock": "" },
      { update: "yarn upgrade @scope/a@1.2.3 b@0.4.5" },
    ],
    [
      "npm without a lockfile",
      { "package.json": "{}" },
      { update: "npm install @scope/a@1.2.3 b@0.4.5 --no-save" },
    ],
    [
      "pnpm through the workspace that lists the folder",
      {
        "package.json": "{}",
        "pnpm-workspace.yaml": "packages:\n  - .\n",
      },
      { update: "pnpm update @scope/a@1.2.3 b@0.4.5 --no-save" },
    ],
  ];

  for (const [name, files, expected] of cases) {
    it(`gives ${name}`, async () => {
      expect(
        await getUpdatePackagesPlan("/project", TARGETS, await folder(files)),
      ).to.deep.equal(expected);
    });
  }
});
