import {
  GetModuleContext,
  RunWithModuleContext,
} from "@antelopejs/interface-core/modules";

import type { ModuleManager } from "../modules";

const CORE_MODULE_ID = "antelopejs";

interface RunningRuntime {
  manager: ModuleManager;
}

function isDestroyed({ manager }: RunningRuntime): boolean {
  return manager.closing !== undefined && manager.listModules().length === 0;
}

/** The runtimes of the process that one core interface answers for. */
export class RunningRuntimes<Runtime extends RunningRuntime> {
  /** The last one started first. */
  private runtimes: Runtime[] = [];

  add(runtime: Runtime): void {
    this.runtimes = [
      runtime,
      ...this.runtimes.filter((other) => !isDestroyed(other)),
    ];
  }

  /**
   * An interface function that runs `run` in the core's context, with the
   * runtime of its caller. Attach it outside any module context, so that it
   * is called in its caller's.
   */
  answer<Args extends unknown[], Result>(
    run: (runtime: Runtime, ...args: Args) => Result,
  ): (...args: Args) => Result {
    return (...args) => {
      const runtime = this.calling();
      return RunWithModuleContext({ module: CORE_MODULE_ID }, () =>
        run(runtime, ...args),
      );
    };
  }

  /**
   * The runtime that holds the module whose work is running. A caller that no
   * runtime holds, such as host code, gets the last runtime started, and one
   * that is stopping only when no other runs.
   */
  private calling(): Runtime {
    const running = this.runtimes.find(({ manager }) => !manager.closing);
    const caller = GetModuleContext();
    if (!caller) {
      return running ?? this.runtimes[0];
    }
    const holders = this.runtimes.filter(({ manager }) =>
      manager.getModule(caller.module),
    );
    return (
      holders.find(
        ({ manager }) =>
          manager.getModule(caller.module)?.contextOwner === caller.owner,
      ) ??
      holders.find(({ manager }) => !manager.closing) ??
      running ??
      this.runtimes[0]
    );
  }
}
