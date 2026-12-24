---
covers:
  - src/cli/commands/doctor*.ts
  - src/core/runtime/doctor.ts
  - src/core/runtime/route-guards.ts
  - src/core/runtime/source-location.ts
docs:
  - docs/5.cli/9.doctor.md
---

# Doctor

`ajs doctor` loads the project's modules without starting them and reports each route that answers a signed-out caller without saying so.

## Sub-features

- `doctor-find-fix`: an unguarded route exits 1 with its check, route and source location, in text and JSON. Once a guard refuses the signed-out caller, the same command exits 0.
- `doctor-no-project`: error path: a folder without a project exits 1.

## How to get to it (user POV)

- `ajs doctor`
- `ajs doctor --json`
- `ajs project dev` and `ajs project start` print the unguarded routes as a warning.

## Driving it with verify-ajs

```bash
node .agents/skills/verify-antelopejs/bin/verify-ajs.mts journey "$RUN" doctor [journey-id...]
```

Each journey's steps, checks and evidence are in `bin/journeys/` and under `$RUN/evidence/doctor/<journey>/`.

## Gotchas

- The journeys link `@antelopejs/interface-api` from the checkout's own `node_modules`.
- `@PublicRoute` needs the `@antelopejs/interface-auth` release that exports it, so `test/integration/doctor.test.ts` covers the marker with a stand-in package.
