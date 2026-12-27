import {
  defineConfig,
  type ModuleSourceGit,
  type ModuleSourceLocal,
} from "@antelopejs/interface-core/config";

const PORT = Number(process.env.DEMO_PORT ?? 5020);
const DATABASE_URL =
  process.env.DEMO_DATABASE_URL ??
  "postgres://postgres@127.0.0.1:5435/postgres";

/** `branch` of `repository`, or the checkout already built in `folder`. */
function moduleSource(
  repository: string,
  branch: string,
  folder?: string,
): ModuleSourceGit | ModuleSourceLocal {
  return folder
    ? { type: "local", path: folder }
    : {
        type: "git",
        remote: `https://github.com/AntelopeJS/${repository}.git`,
        branch,
        installCommand: [
          "pnpm install --frozen-lockfile --ignore-scripts",
          "pnpm run build",
        ],
      };
}

export default defineConfig({
  name: "tracing-demo",
  modules: {
    demo: {
      source: {
        type: "local",
        path: ".",
        installCommand: ["pnpm exec tsc"],
      },
      config: { baseUrl: "${@api.API_LOCAL_BASE_URL}" },
    },
    api: {
      source: moduleSource(
        "api",
        "experiment/ant-4096-opentelemetry-sdk",
        process.env.DEMO_API,
      ),
      config: {
        publicBaseUrl: `http://localhost:${PORT}`,
        servers: [{ protocol: "http", host: "0.0.0.0", port: PORT }],
      },
    },
    database: DATABASE_URL.startsWith("mongodb")
      ? {
          source: {
            type: "package",
            package: "@antelopejs/mongodb",
            version: "1.10.0",
          },
          config: { url: DATABASE_URL, database: "tracing_demo" },
        }
      : {
          source: moduleSource("mysql", "main", process.env.DEMO_SQL),
          config: { url: DATABASE_URL },
        },
  },
});
