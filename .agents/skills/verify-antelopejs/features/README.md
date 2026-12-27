# Feature map

One file per feature. `covers:` lists the source globs it owns, and `docs:` the pages to judge against what the journeys show. Its body describes each journey. `node .agents/skills/verify-antelopejs/bin/verify-ajs.mts map` checks that every `src/**` file is covered.

| Feature | What the user does |
|---|---|
| [cli-shell](cli-shell.md) | The root of `ajs`: version, help, command routing, exit codes and the output flags shared by every command. |
| [config](config.md) | `ajs config show\|get\|set\|reset` reads and writes `~/.antelopejs/config.json`, shared by every project. |
| [embedded-runtime](embedded-runtime.md) | `createRuntime` from `@antelopejs/core` lets a host application load modules and call interfaces without the CLI. |
| [interface-resolution](interface-resolution.md) | Every interface package has one shared copy per project. A consumer's range must admit it, and a provider must implement it. |
| [interface-lookup](interface-lookup.md) | The interface resolver of the agent-skills plugin reads the versioned `.antelope/cache/<package>@<version>` folders that `ajs project build` fills, offline. |
| [library-launch](library-launch.md) | `launch`, `build` and `launchFromBuild`, exported by `@antelopejs/core`, run a project from code. |
| [module-init](module-init.md) | `ajs module init` creates a module from a template of the interface repository given by `--git`, `ANTELOPEJS_GIT` or the git setting. |
| [module-test](module-test.md) | `ajs module test` loads and starts a module with the test configuration `antelopeJs.test` names, then runs its mocha tests. |
| [plugins](plugins.md) | `ajs plugins` lists the official plugins and where they resolve from; `ajs <plugin>` delegates to the plugin's binary; `ajs update` updates a global install. |
| [project-build](project-build.md) | `ajs project build` resolves the project's modules once and writes `.antelope/build/build.json`, which `ajs project start` and `launchFromBuild` read. |
| [project-dev](project-dev.md) | `ajs project dev` (alias `ajs project run`) installs and loads the project's modules and keeps them running. `--watch` reloads a module when its watched files change; a failed reload keeps the previous instance. |
| [project-init](project-init.md) | `ajs project init` creates a project folder with `antelope.config.ts` and its first module from a template of the interface repository. Without a terminal it never prompts: a missing answer exits 2 and writes nothing. |
| [project-logging](project-logging.md) | `ajs project logging show\|set` reads and changes the `logging` block of `antelope.config.ts`. |
| [project-module-locks](project-module-locks.md) | `ajs project build` records the lockfile of each npm module in `antelope-lock/`, replays it, `modules update` resolves it again, and `--frozen-modules` requires it. |
| [project-modules](project-modules.md) | `ajs project modules add\|list\|remove\|install\|update` edits the modules of `antelope.config.ts` and downloads them. Every mutation is read back with `ajs project modules list --json`. |
| [project-start](project-start.md) | `ajs project start` runs a project from its build artifact, without downloading modules. `--refresh-config` resolves the configuration again and exits 3 when the module set differs from the build. |
| [smoke](smoke.md) | The fixed journey every run drives, whatever the diff touches: create a project from a template, run it, call its module over HTTP, stop it. |

The smoke journey (`init -> dev -> fixture call -> stop`) runs for every diff. Every feature runs when the diff changes a file that the `shared` globs of `../verify.config.ts` match, and when `plan --all` asks for it before a release.
