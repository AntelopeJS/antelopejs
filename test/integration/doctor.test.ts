import { expect } from "chai";
import { spawnSync } from "node:child_process";
import path from "node:path";

import launch from "../../src";
import { stripAnsi } from "../../src/core/output";
import { captureOutputAsync } from "../helpers/capture-output";
import { createRouteProject, type RouteModule } from "../helpers/route-project";
import { cleanupTempDir, readText } from "../helpers/temp";

const REPOSITORY = path.resolve(__dirname, "../..");
const CLI_ENTRY = path.join(REPOSITORY, "src/core/cli/index.ts");
const CLI_TIMEOUT_MS = 60_000;
const UNGUARDED = "unguarded-route";
const EMPTY_REASON = "empty-public-reason";

const PARAMETER_PROVIDERS = `
const provide = (provider: (context: any) => unknown) => () => (target: any, key: any, index: any) =>
  SetParameterProvider(target, key, index, provider);
const SignedIn = provide((context) => {
  if (!context.rawRequest.headers.authorization) throw new HTTPResult(401);
  return "user";
});
const Allowed = provide(() => Promise.reject(new HTTPResult(403)));
const MaybeSignedIn = provide((context) => context.rawRequest.headers.authorization);
const Model = provide((context) => ({ tenant: context.rawRequest.headers.authorization }));
const Unbound = provide(() => { throw new Error("not bound to a schema"); });
const Invalid = provide(() => { throw new HTTPResult(400); });
const Pending = provide(() => new Promise(() => undefined));
`;

const GUARDED: RouteModule = {
  folderInProject: "guarded",
  controllers: `${PARAMETER_PROVIDERS}
class Orders extends Controller("/orders") {
  @Get("list") list(@SignedIn() _user: unknown) {}
  @Get("audit") audit(@Allowed() _user: unknown) {}
  @Get("token") token(@TokenAuth(() => { throw new Error("jwt must be provided"); }) _user: unknown) {}
  @Get("silent") silent(@TokenAuth(() => new Promise(() => undefined)) _user: unknown) {}
}
class Reports extends Controller("/reports") {
  @Get("yearly") yearly() {}
}
SetParameterProvider(Reports.prototype, Symbol("class guard"), undefined, () => { throw new HTTPResult(401); });
class Account extends Controller("/account") {
  @SignedIn() declare user: unknown;
  @Get("profile") profile() {}
}
`,
};

const PUBLIC: RouteModule = {
  folderInProject: "public",
  controllers: `
class Webhooks extends Controller("/webhooks") {
  @Post("payment") @PublicRoute("signed by the payment provider") payment() {}
}
@PublicRoute("load balancer checks")
class Health extends Controller("/health") {
  @Get("live") live() {}
}
`,
};

const UNGUARDED_METHODS = [
  "catalog",
  "tenant",
  "unbound",
  "invalid",
  "pending",
];

const OPEN: RouteModule = {
  folderInProject: "packages/open",
  controllers: `${PARAMETER_PROVIDERS}
class Shop extends Controller("/shop") {
  @Get("catalog") catalog(@Parameter("page") _page: string) {}
  @Get("tenant") tenant(@Model() _model: unknown) {}
  @Get("unbound") unbound(@Unbound() _model: unknown) {}
  @Get("invalid") invalid(@Invalid() _body: unknown) {}
  @Get("pending") pending(@Pending() _value: unknown) {}
  @Get("cart") cart(@MaybeSignedIn() _user: unknown) {}
  @Get("wishlist") wishlist(@TokenAuth(() => null) _user: unknown) {}
  @Get("blank") @PublicRoute("  ") blank() {}
}
`,
};

const INSTALLED: RouteModule = {
  folderInProject: "node_modules/installed",
  controllers: `
class Vendor extends Controller("/vendor") {
  @Get("open") open() {}
}
`,
};

describe("route guards", () => {
  let project = "";

  afterEach(() => {
    cleanupTempDir(project);
  });

  async function runDoctorProcess(modules: Record<string, RouteModule>) {
    project = await createRouteProject(modules);
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["-r", "ts-node/register", CLI_ENTRY, "doctor", "-p", project],
      {
        cwd: REPOSITORY,
        encoding: "utf8",
        env: { ...process.env, TS_NODE_TRANSPILE_ONLY: "true" },
        timeout: CLI_TIMEOUT_MS,
      },
    );
    return { status, stdout: stripAnsi(stdout), stderr };
  }

  describe("ajs doctor", function () {
    this.timeout(CLI_TIMEOUT_MS);

    it("fails with one line per finding: its check, its route and its source location", async () => {
      const { status, stdout, stderr } = await runDoctorProcess({
        open: OPEN,
        installed: INSTALLED,
      });

      const source = path.join(project, "packages", "open", "src", "routes.ts");
      const lines = readText(source).split("\n");
      const declarationOf = (method: string) =>
        `${source}:${lines.findIndex((line) => line.includes(`@Get("${method}")`)) + 1}`;
      const [findings, apart] = stdout.split("\n\n");
      const rows = findings.split("\n").map((line) => line.split(/ {2,}/));
      expect(rows).to.have.deep.members([
        ...UNGUARDED_METHODS.map((method) => [
          UNGUARDED,
          `GET /shop/${method}`,
          declarationOf(method),
        ]),
        [EMPTY_REASON, "GET /shop/blank", declarationOf("blank")],
      ]);
      expect(apart).to.contain("GET /shop/cart");
      expect(apart).to.contain("GET /shop/wishlist");
      expect(status, stderr).to.equal(1);
    });

    it("lists the marked routes with their reason and succeeds when nothing is unguarded", async () => {
      const { status, stdout, stderr } = await runDoctorProcess({
        guarded: GUARDED,
        public: PUBLIC,
      });

      expect(stdout).to.contain("POST /webhooks/payment");
      expect(stdout).to.contain("signed by the payment provider");
      expect(stdout).to.contain("GET /health/live");
      expect(stdout).to.contain("load balancer checks");
      expect(stdout).to.not.contain(UNGUARDED);
      expect(stdout).to.not.contain("/orders");
      expect(stdout).to.not.contain("/account");
      expect(stdout).to.not.contain("/reports");
      expect(status, stderr).to.equal(0);
    });
  });

  describe("project start", () => {
    async function startupOutput(
      modules: Record<string, RouteModule>,
    ): Promise<string> {
      project = await createRouteProject(modules);
      const { stdout, stderr } = await captureOutputAsync(async () => {
        const manager = await launch(project);
        await manager.destroyAll();
      });
      return stripAnsi(stdout + stderr);
    }

    it("warns about each route no guard protects", async () => {
      const output = await startupOutput({ open: OPEN, installed: INSTALLED });

      expect(output).to.contain("GET /shop/catalog");
      expect(output).to.contain("ajs doctor");
      expect(output).to.not.contain("/shop/cart");
      expect(output).to.not.contain("/vendor/open");
    });

    it("stays silent for guarded routes and routes marked public", async () => {
      const output = await startupOutput({ guarded: GUARDED, public: PUBLIC });

      expect(output).to.not.contain("ajs doctor");
    });
  });
});
