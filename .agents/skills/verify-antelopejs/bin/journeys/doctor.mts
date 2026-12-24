import { mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";

import { exitIs, has, lacks } from "../lib/checks.mts";
import type { Journey, JourneyContext } from "../lib/journey.mts";
import { REPO_DIR } from "../lib/run.mts";

const CORE_INTERFACE = "@antelopejs/interface-core";
const API_INTERFACE = "@antelopejs/interface-api";

function writeModule(context: JourneyContext, project: string, name: string, source: string, implemented: string[] = []): void {
  const folder = path.join(project, name);
  context.edit(`write ${name}/package.json`, path.join(folder, "package.json"), `${JSON.stringify({ name, version: "1.0.0", main: "index.js", dependencies: { [CORE_INTERFACE]: "*", [API_INTERFACE]: "*" }, antelopeJs: { implements: implemented } })}\n`);
  context.edit(`write ${name}/index.js`, path.join(folder, "index.js"), source);
  mkdirSync(path.join(folder, "node_modules", "@antelopejs"), { recursive: true });
  for (const dependency of [CORE_INTERFACE, API_INTERFACE]) {
    symlinkSync(path.join(REPO_DIR, "node_modules", dependency), path.join(folder, "node_modules", dependency));
  }
}

function shopSource(guard: string): string {
  return `const { Controller, Get, HTTPResult, SetParameterProvider } = require("${API_INTERFACE}");
class Shop extends Controller("/shop") {
  orders() {}
}
Get("orders")(Shop.prototype, "orders", Object.getOwnPropertyDescriptor(Shop.prototype, "orders"));
${guard}
`;
}

/** `ajs doctor`: the routes of a project that no guard protects. */
export const journeys: Journey[] = [
  {
    id: "doctor-find-fix",
    title: "doctor names an unguarded route and where it is, and passes once a guard refuses the signed-out caller",
    entryPoint: "ajs doctor [--json]",
    async run(context) {
      const project = path.join(context.work, "project");
      const modules = Object.fromEntries(["backend", "shop"].map((name) => [name, { source: { type: "local", path: `./${name}` } }]));
      context.edit("write antelope.config.ts", path.join(project, "antelope.config.ts"), `export default ${JSON.stringify({ name: "doctor", modules })};\n`);
      writeModule(context, project, "backend", "exports.construct = () => {};\n", [API_INTERFACE]);
      writeModule(context, project, "shop", shopSource(""));
      const found = await context.ajs("doctor on an unguarded route", ["doctor"], { cwd: project });
      context.expect(found.folder, [exitIs(found, 1), has("stdout", found.stdout, /unguarded-route {2}GET \/shop\/orders {2}.*shop\/index\.js:3/), has("stderr", found.stderr, /1 finding in 1 route/)]);
      const json = await context.ajs("doctor --json", ["doctor", "--json"], { cwd: project });
      context.expect(json.folder, [exitIs(json, 1), has("stdout", json.stdout, /"check": "unguarded-route"/)]);
      context.edit("guard the route", path.join(project, "shop", "index.js"), shopSource('SetParameterProvider(Shop.prototype, "user", undefined, () => { throw new HTTPResult(401); });'));
      const clean = await context.ajs("doctor once the route is guarded", ["doctor"], { cwd: project });
      context.expect(clean.folder, [exitIs(clean, 0), lacks("stdout", clean.stdout, /unguarded-route/), has("stderr", clean.stderr, /No finding in 1 route/)]);
    },
  },
  {
    id: "doctor-no-project",
    title: "doctor outside a project fails and says so",
    entryPoint: "ajs doctor (empty folder)",
    async run(context) {
      const run = await context.ajs("doctor without a project", ["doctor"]);
      context.expect(run.folder, [exitIs(run, 1), has("stderr", run.stderr, /No AntelopeJS project found/)]);
    },
  },
];
