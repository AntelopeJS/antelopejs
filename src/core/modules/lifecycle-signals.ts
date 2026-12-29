import { Events } from "@antelopejs/interface-core/modules";

import type { ResolverDetour } from "./resolver-detour";

/** The projects of the process that began a start and no stop since. */
const activeProjects = new WeakSet<ResolverDetour>();

/**
 * Marks the start of a set of modules, so a stop from now on is announced
 * even if their `start` has not settled yet.
 *
 * @returns announces to `project`, through `Events.ModulesStarted`, that every
 * module of this start is ready to serve. It announces nothing once the
 * project began stopping after this start began, so a stop is never followed
 * by "started".
 */
export function beginModulesStart(project: ResolverDetour): () => void {
  activeProjects.add(project);
  return () => {
    if (activeProjects.has(project)) {
      Events.ModulesStarted.emitTo((context) => project.reaches(context));
    }
  };
}

/**
 * Announces to `project`, through `Events.ModulesStopping`, that its modules
 * are about to stop: a shutdown or a full teardown, never one module stopped,
 * reloaded or removed at runtime. Its subscribers close the whole project
 * (the HTTP startup gate answers 503), so a single module must not trigger it.
 * It is announced once a start has begun, so work a `start` awaits can stop,
 * and only once per start, so a `stopAll` followed by `destroyAll` is a single
 * "stopping".
 */
export function announceModulesStopping(project: ResolverDetour): void {
  if (activeProjects.delete(project)) {
    Events.ModulesStopping.emitTo((context) => project.reaches(context));
  }
}
