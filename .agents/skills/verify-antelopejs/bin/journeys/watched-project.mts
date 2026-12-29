import { readFileSync } from "node:fs";
import path from "node:path";

import { answers } from "../lib/checks.mts";
import type { HttpResult } from "../lib/evidence.mts";
import { field } from "../lib/json.mts";
import type { JourneyContext } from "../lib/journey.mts";
import { useProject } from "../lib/shared-project.mts";
import { FIXTURE_MESSAGE } from "../lib/sources.mts";

export const WATCH_SETTLE_MS = 3000;

export function readStderr(folder: string): string {
  return readFileSync(path.join(folder, "stderr.txt"), "utf8");
}

export function messageSource(text: string): string {
  return `export const message = ${JSON.stringify(text)};\n`;
}

export function messageIs(text: string) {
  return (result: HttpResult) => field(result.json, "message") === text;
}

export async function watchedProject(context: JourneyContext) {
  const project = await useProject(context);
  const dev = await context.background("project dev --watch", ["project", "dev", "--watch"], { cwd: project });
  const ready = await context.waitReady("ready", dev);
  context.expect(ready.folder, [answers(ready, "message", FIXTURE_MESSAGE)], { critical: true });
  await context.settle("let the watcher arm", WATCH_SETTLE_MS, "the watcher hashes watched files after startAll and prints no armed line");
  return { project, dev, message: path.join(project, "src", "message.ts") };
}
