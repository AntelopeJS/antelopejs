import path from "node:path";

import { answers, equal, exitIs, has, lacks } from "../lib/checks.mts";
import type { Journey } from "../lib/journey.mts";
import { FIXTURE_MESSAGE } from "../lib/sources.mts";
import { messageIs, messageSource, readStderr, WATCH_SETTLE_MS, watchedProject } from "./watched-project.mts";

/** What `ajs project dev --watch` does with an edit that breaks a module. */
export const failureJourneys: Journey[] = [
  {
    id: "dev-failed-reload",
    title: "a reload whose build fails keeps the previous module serving, and the next good edit recovers",
    entryPoint: "ajs project dev --watch, write a syntax error, then fix it",
    async run(context) {
      const { dev, message } = await watchedProject(context);
      context.edit("write a syntax error", message, "export const message = ;\n");
      const logged = await context.httpUntil("fixture while the build is broken", dev, () => /Failed to reload module verify-http-fixture/.test(readStderr(dev.folder)));
      context.expect(logged.folder, [
        has("stderr", readStderr(dev.folder), /Failed to reload module verify-http-fixture/),
        answers(logged, "message", FIXTURE_MESSAGE),
      ]);
      context.edit("fix the syntax error", message, messageSource("recovered"));
      const recovered = await context.httpUntil("fixture after the fix", dev, messageIs("recovered"));
      context.expect(recovered.folder, [answers(recovered, "message", "recovered")]);
      const stop = await context.stop("stop with SIGINT", dev);
      context.expect(stop.folder, [exitIs(stop, 130), has("stderr", stop.stderr, /Stopped the project/)]);
    },
  },
  {
    id: "dev-failed-restart",
    title: "a restart whose module does not build leaves dev waiting, and the edit that repairs the module starts the project",
    entryPoint: "ajs project dev --watch, write a syntax error, edit .env, then fix the syntax error",
    async run(context) {
      const { project, dev, message } = await watchedProject(context);
      context.edit("write a syntax error", message, "export const message = ;\n");
      await context.httpUntil("fixture while the build is broken", dev, () => /Failed to reload module verify-http-fixture/.test(readStderr(dev.folder)));
      context.edit("create .env, which restarts the project", path.join(project, ".env"), "VERIFY_RESTART=1\n");
      const waiting = await context.httpUntil("no fixture once the restart failed", dev, (result) => result.status === null && /waits for the next one/.test(readStderr(dev.folder)));
      await context.settle("let a second launch show", WATCH_SETTLE_MS, "dev must not launch again until an edit");
      context.expect(waiting.folder, [
        lacks("stderr", readStderr(dev.folder), /Unhandled rejection/),
        equal("launches that failed", (readStderr(dev.folder).match(/waits for the next one/g) ?? []).length, 1),
      ]);
      context.edit("fix the syntax error", message, messageSource("repaired"));
      const repaired = await context.httpUntil("fixture after the fix", dev, messageIs("repaired"));
      context.expect(repaired.folder, [answers(repaired, "message", "repaired")]);
      const stop = await context.stop("stop with SIGINT", dev);
      context.expect(stop.folder, [exitIs(stop, 130), has("stderr", stop.stderr, /Stopped the project/)]);
    },
  },
];
