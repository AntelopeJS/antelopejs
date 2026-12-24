import {
  defineConfig,
  type ModuleSourceGit,
  type ModuleSourceLocal,
} from "@antelopejs/interface-core/config";

const BRANCH = "experiment/ant-4096-opentelemetry-traces";
const BUILD = [
  "pnpm install --frozen-lockfile --ignore-scripts",
  "pnpm run build",
];

/** The experiment branch of `repository`, or the checkout already built in `folder`. */
function moduleSource(
  repository: string,
  folder?: string,
): ModuleSourceGit | ModuleSourceLocal {
  return folder
    ? { type: "local", path: folder }
    : {
        type: "git",
        remote: `https://github.com/AntelopeJS/${repository}.git`,
        branch: BRANCH,
        installCommand: BUILD,
      };
}

const PORT = Number(process.env.DEMO_PORT ?? 5010);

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
      source: moduleSource("api", process.env.DEMO_API),
      config: {
        publicBaseUrl: `http://localhost:${PORT}`,
        servers: [
          {
            protocol: "http",
            host: "0.0.0.0",
            port: PORT,
          },
        ],
      },
    },
    sql: {
      source: moduleSource("mysql", process.env.DEMO_SQL),
      config: {
        url:
          process.env.DEMO_DATABASE_URL ??
          "postgres://postgres:postgres@127.0.0.1:5433/postgres",
      },
    },
  },
});
