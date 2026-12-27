import { defineConfig } from "oxlint";
import { antelopePreset } from "@antelopejs/tooling-configs/oxc/lint";

export default defineConfig({
  extends: [antelopePreset()],
  options: { typeAware: true },
  jsPlugins: ["./tools/lint/no-direct-child-process.ts"],
  overrides: [
    {
      files: ["src/**"],
      rules: {
        "typescript/no-explicit-any": "error",
        "core-local/no-direct-child-process": "error",
        "eslint/no-restricted-imports": [
          "error",
          {
            paths: ["child_process", "node:child_process"].map((name) => ({
              name,
              allowTypeImports: true,
              message:
                "Start processes through loadChildProcess() from src/core/output, which hides their console window on Windows.",
            })),
          },
        ],
      },
    },
    {
      files: ["src/cli/commands/**"],
      rules: { "eslint/no-console": "error" },
    },
  ],
});
