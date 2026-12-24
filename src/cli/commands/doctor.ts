import { Command } from "commander";

import { withExamples } from "../../core/output";
import { lazyAction } from "../lazy-action";
import { Options } from "../options";

export default function () {
  const command = new Command("doctor")
    .summary("Find the routes that no guard protects")
    .description(
      "Load the modules of the project without starting them, and report each route of its own source that answers a caller who is not signed in and carries no @PublicRoute(reason) marker. Routes marked public and routes with an optional guard are listed apart. Exits with code 1 on any finding.",
    )
    .addOption(Options.project)
    .addOption(Options.env)
    .addOption(Options.json)
    .action(
      lazyAction(async () => (await import("./doctor-action")).runDoctor),
    );
  return withExamples(command, [
    { description: "Check the project", command: "ajs doctor" },
    {
      description: "Print the findings of the production environment as JSON",
      command: "ajs doctor -e production --json",
    },
  ]);
}
