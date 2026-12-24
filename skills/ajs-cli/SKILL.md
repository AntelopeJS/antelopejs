---
name: ajs-cli
description: Guides running the `ajs` CLI (projects, modules, config, plugins, update). Use when creating, running, building, testing, or managing modules in an AntelopeJS project, listing or updating CLI plugins, when the user asks what an `ajs` command does, or when starting AntelopeJS inside an existing Node.js server (AdonisJS, Express, Fastify) with `createRuntime`, where `ajs project` does not apply. Everything under `ajs dms` belongs to the dms-frontend skill.
---

# The `ajs` CLI

`ajs` is the entry point to the AntelopeJS core (the `@antelopejs/core` package). Without a global install, run it as `npx @antelopejs/core <command>`; inside a project that lists `@antelopejs/core` as a dependency, npx runs that installed copy. The examples below write `ajs`. Create the first project or module with `npx @antelopejs/core project init <path> --template <slug>`. Command groups: `project`, `module`, `config`, plus `update` and `plugins`. Run any command with `--help` for current flags and examples; this skill covers the workflows. **Always pnpm**, never npm/yarn, in these projects.

## Projects

```bash
ajs project init <path>      # new project: antelope.config.ts + a first module (imported or from a template)
ajs project dev              # download/install modules, load & connect them, run (former name: ajs project run)
ajs project dev --watch      # reload modules when their files change (-w)
ajs project dev -e production    # select an environment of antelope.config.ts (env: ANTELOPEJS_LAUNCH_ENV)
ajs project dev -i           # REPL with the project loaded
ajs project dev --inspect    # Node inspector (default 127.0.0.1:9229)
ajs project build            # download & install modules, check they load and interface ranges, write .antelope/build/build.json (--frozen-modules in CI)
ajs project build --modules-only  # only install the npm and git modules from antelope.config.ts + antelope-lock/: a Dockerfile runs it before copying the sources, so source changes reuse the module layer
ajs project start            # launch from the build artifact with envOverrides read at start; --refresh-config re-resolves the config at start
ajs project logging show|set # view/change logging settings
```

`dev` resolves and wires the module graph every run; `start` trusts a prior `build`. Use `build` + `start` in production/CI, `dev --watch` while developing. `build.json` keeps the `envOverrides` mapping but none of its values, so secrets mapped there are set at `start`, not at `build`. `start --refresh-config` exits with code `3` when the configured module set differs from the build: rebuild then.

`init` asks its questions interactively; in scripts and CI answer them with flags (`--name`, `-t/--template <slug>`, `--interfaces a,b`, `--pm pnpm`, `--git-init`/`--no-git-init`) or accept defaults with `-y`. `--template` takes a template slug (its name in lower case, runs of other characters as `-`: "DMS Demo" is `dms-demo`) or the exact name; an unknown template exits with code `2` and lists the slugs. Without a terminal, an unanswered question exits with code `2` before anything is written.

## Modules in a project

```bash
ajs project modules list                 # configured modules + their sources (alias: ls; -j for JSON)
ajs project modules add <modules...>     # add & download modules you name (-m, --mode package|git|local|dir; default package = npm)
ajs project modules remove <modules...>  # remove from config (alias: rm; -f, --force)
ajs project modules update [modules...]  # move npm modules their range no longer satisfies to the newest release, resolve their locks again, check interface versions (--dry-run, --fix)
ajs project modules install              # add a provider module for every unresolved interface, then check interface versions (-y: never ask, --fix)
ajs project modules release-leases       # list the cache leases, delete those of exited runs of this host (--foreign: also other hosts/containers, asks; -y without a terminal)
```

`add` in package mode accepts `<name>@<exact|range|dist-tag>`; without a spec it writes a caret range of the latest version. `add` does no interface resolution.

`modules add|remove|update|install` and `logging set` edit only the values they change in `antelope.config.ts` and keep the rest of the source. They change a value only when it is a plain literal. On an expression (`version: CORE_VERSION`, `process.env.X ?? "1.0.0"`) they fail, name the value to edit by hand, and leave the file unchanged: make that edit, do not inline the expression to silence the error.

`modules install` (not `add`) fixes **unresolved imports**, and despite its name it installs no npm dependencies: it finds the interfaces no loaded module implements, looks up their implementing modules in the interface repository, and writes the chosen one into `antelope.config.ts`. A single implementer is added without a question; with several it asks, or takes the first with `-y`. It then runs the interface version check, which `modules update` also runs. `modules update`, with or without `--fix`, also exits `1` with `Unresolved interface dependencies` when a module of the project requires an interface no loaded module implements; it keeps the new versions, so run `modules install` next.

`modules install` and `modules update` find, for each interface package, the highest installed copy every module's range accepts. When the copy a launch would share is older, they fail (exit `1`) with `Interface packages need a newer copy` and the exact change: a local module whose interface package must be updated to the newer copy (its declared range is never edited), an npm module whose dependencies must be resolved again (`modules update <module>`), or, for a local module under `node_modules`, the project dependency to raise to a release on the newer copy (`--fix` never edits a `package.json` under `node_modules`). `--fix` applies the changes, updates that one package in the local module (through its workspace when a `pnpm-workspace.yaml` lists it) and checks again; it never raises `@antelopejs/interface-core` past the running core's copy. A local module that only compiles against an older copy gets a warning, and `--fix` gives it no update. For an interface nothing implements, the shared copy is that highest accepted copy, whatever the module order. `build`, `start` and `dev` fail with `Incompatible interface package resolution` when a module's declared range excludes the shared copy; run `modules install` to get the exact change, or update the module. Do not skip the build check. A module marked `optional: true` that would conflict only produces a warning, as `start` runs without it.

Modules declared in `antelope.config.ts` are downloaded into `.antelope/cache` by `dev`, `build`, and `modules add`; a module's own npm dependencies install inside its cache folder, at most four modules at once. Once loaded, `dev` and `build` remove every cached module that no live run's lease (`.antelope/cache/.leases/`), the project's `build.json` or a build pin (`.antelope/cache/.builds/`) points at. `ANTELOPEJS_NO_CACHE_PRUNE=1` turns that removal off. A run waits while another downloads the same version (`.antelope/cache/.downloads/`), then reuses it; `modules update` and an `ignoreCache` source keep a complete folder that another live run uses instead of replacing it. While a lease from another host or container is present nothing is pruned, and the warning names every such lease; once those runs are gone, delete their leases with `modules release-leases --foreign`.

**Module locks.** The lockfile an npm module's package manager writes in its cache folder is recorded in `antelope-lock/<package>@<version>/` (`pnpm-lock.yaml`, `package-lock.json` or `yarn.lock`), and replayed on every later install, so the same commit installs the same dependency versions on every machine and every day. Commit `antelope-lock/` with `antelope.config.ts`. A locked range (`^1.0.0`) stays on its recorded version. `modules update` moves an exact version to the newest release, and a `^` or `~` range only when the newest release does not satisfy it (`^1.5.0` with `2.0.0` out becomes `^2.0.0`). It keeps any other range (`>=0.20.2 <0.21.0`, a partial `1.2`), locking the newest release it accepts. Only `modules update` resolves the dependencies again (and drops the locks no environment uses, as `modules remove` does): that is how a dependency fix reaches the project, and its diff is the review. In CI and image builds run `ajs project build --frozen-modules` (env `ANTELOPEJS_FROZEN_MODULES`): it installs only from the locks and fails on an npm module without one. Git and local modules carry their own lockfiles and are not locked here.

## Routes nobody guards

```bash
ajs doctor                   # one line per route of the project's own source that answers a signed-out caller (-e, -j for JSON)
```

`ajs doctor` constructs the modules without starting them and runs each route's decorators with a request without credentials; handlers never run. It needs the services modules connect to while they are constructed (the database), as `dev` does. It exits `1` on a finding. For each `unguarded-route`, **ask the user** whether the route must be public, with your guess and why, before you choose a fix: add the guard that fits, or mark it `@PublicRoute("why it is public")` from `@antelopejs/interface-auth`. A check inside the handler (a webhook signature, a token it reads itself) is not seen, so such a route needs the marker too. `empty-public-reason` is a marker without a reason. `dev` and `start` print the unguarded routes as one warning.

## Embedded mode: no `ajs project`

In **embedded** mode the host application (AdonisJS, Express, Fastify…) owns the process and starts the runtime itself with `createRuntime({ projectFolder, modules, uses, provides })` from `@antelopejs/core`, calling `start()` and `stop()` from its own lifecycle (in AdonisJS, a service provider). Recognize it before running any `ajs project` command: **no `antelope.config.*`**, and a host file calls `createRuntime`.

- **No `ajs project …`**: `dev`, `build`, `start`, `modules add|remove|install` and `logging` need `antelope.config.ts` and do not apply. `envOverrides` and `environments` do not exist; configure modules in host code.
- **Modules are listed in code**, as keys of the `modules` map (`'@antelopejs/mongodb': { config: { ... } }`). To add one, `pnpm add` it (modules resolve from the host's `node_modules` or a local path, never `.antelope/cache`), add its key to the map, and restart the host. Do the same when `start()` fails with `Unresolved interface dependencies`, with a module that provides the interface.
- **No hot reload**: the runtime starts with `dev: false` unless the host passes `dev: true` to `createRuntime`, so modules apply their production behaviour (e.g. `@antelopejs/api` needs `publicBaseUrl` and listens on its own port). `dev: true` enables dev mode, including the dev server registry file that `DevRegistryStore` writes in the host project once a module calls `RegisterDevServer`, but still does not watch files. In a DMS app, `ajs dms dev` does not work either: build and start the dashboard (the **dms-project** skill).
- Host code reaches an interface through `runtime.use("<interface package>[/subpath]")`, never a plain `import` of `@antelopejs/interface-*`. Declare each request in the `EmbeddedInterfaces` map of `@antelopejs/core` first; a request missing from the map fails with TS2345. `use()` takes no type argument: it returns the declared type, so replace an old `runtime.use<T>("<request>")` with a map entry `"<request>": T`.

  ```ts
  declare module "@antelopejs/core" {
    interface EmbeddedInterfaces {
      "@antelopejs/interface-database": typeof import("@antelopejs/interface-database");
    }
  }

  const database = runtime.use("@antelopejs/interface-database");
  ```

  Type-only imports (`import type`, `typeof import(...)`) are safe in host code; a value import loads a second copy with no provider.
- For modules to call into the host, `runtime.provide(packageName, implementation)` after `start()`: the package must be listed in `provides` and declared in the same `EmbeddedInterfaces` map, which types `implementation`. Call `detach()` on the returned handle to remove it.
- `ajs module init` and `ajs module test` still work on module folders.

Guide: <https://framework.antelopejs.com/docs/guides/embedded-runtime>.

## Authoring a module

```bash
ajs module init <path>       # scaffold a module from a template (same flags as project init: -t, --interfaces, --pm, -y)
ajs module test [path]       # run the module's tests (-f, --file <path>, repeatable; --timeout <ms> for every test and hook, default 2000)
```

`ajs module test` reads the module's `antelopeJs.test` entry (e.g. `src/antelope.test.ts`) as a test *config* (`folder`, `setup`, `cleanup`) and runs the test files found there with the `mocha` the module installs (`npm install --save-dev mocha`; `@antelopejs/core` does not install it, and without it the command stops before starting any module). `init` and `test` are the only `ajs module` subcommands.

A module's `package.json` carries an `antelopeJs` block (it can also live in a dedicated `antelope.module.json`). The interface-relevant fields are `implements` (the interface packages this module *provides*, e.g. `["@antelopejs/interface-database"]`) and `test` (the test entry); the others are `defaultConfig`, `configVars` (config variables the module publishes), `configVarsFile` (the file exporting the pure `configVars(config)` that computes them, for tools reading the project without running it), `baseUrl`, `paths`, `moduleAliases`, and `skills` (the agent skills it ships, see **antelopejs**). Interfaces a module *consumes* are ordinary `dependencies` (or `optionalDependencies`), not a manifest field; see **ajs-consume-interface**.

## Plugins

Official plugins add command groups. Everything under `ajs dms` (the DMS frontend, `@antelopejs/dms-frontend`) belongs to the **dms-frontend** skill that package ships ([docs](https://dms.antelopejs.com/docs/frontend/cli/overview)). A plugin resolves from the nearest `node_modules/.bin` first, then `PATH`; a project that lists it in its dependencies always runs its own version. `ajs plugins` lists them with version, source, and compatibility; `ajs help dms` shows a plugin's help.

## Config

```bash
ajs config show|get|set|reset    # CLI settings; the only key is `git` (the interface repository URL)
```

The interface repository defaults to `https://github.com/AntelopeJS/interfaces.git`; a non-official URL triggers a warning. Override per command with `-g, --git <url>` (env: `ANTELOPEJS_GIT`) on `modules install` and `module init`.

## Common flags and output

Global: `--verbose[=channels]` (TRACE logs, stack traces, full output of failed commands; env `ANTELOPEJS_VERBOSE`), `-q, --quiet` (results, warnings and errors only), `--no-color`. Per command: `-p, --project <path>` (env `ANTELOPEJS_PROJECT`), `-e, --env` (env `ANTELOPEJS_LAUNCH_ENV`), `-j, --json` on the read commands (`modules list`, `logging show`, `config show|get`, `plugins`, `doctor`). Results go to stdout, progress and errors to stderr. Exit codes: `0` ok, `1` failure, `2` usage error, `3` refreshed config differs from the build, `130` cancelled. When a command misbehaves, re-run it with `--verbose` before guessing.

`ajs update` updates a global CLI install and its global plugins (`ajs update dms` for one plugin); plugins installed in a project are updated with pnpm instead.
