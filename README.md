# project-bootstrap

A Claude Code plugin that turns an empty directory into a fully set-up
project: GitHub repository, branch protection, project board, CI,
tag-based releases, coding standards, privacy and security docs, and Claude
configuration. You pick the building blocks; Claude does the setup and walks
you through the few steps only you can do.

## Install

```
/plugin marketplace add oneloneraven/project-bootstrap
/plugin install project-bootstrap@oneloneraven
```

Each GitHub Release also carries the plugin as a zip.

## Update

Claude Code keeps running the installed version until you refresh it. After
each release, run:

```
claude plugin marketplace update oneloneraven
claude plugin update project-bootstrap@oneloneraven
```

Then restart any open sessions.

## Use

Open a new Claude Code session in an empty directory and ask Claude to
bootstrap a project. It will:

1. check your tools (`git`, `gh` with the `project` scope, commit signing,
   and whatever the chosen modules need);
2. ask for the project's name, description, owner, visibility and modules;
3. show you everything it will create, and what's public, before doing
   anything;
4. render the project, create the repository, push the initial commit, and
   configure protections, labels and the board;
5. walk you through each manual step (tokens, secrets) and check each one;
6. ship the first change through the project's own PR process, which cuts
   `v0.1.0`.

A run can stop and resume: progress is kept in `.bootstrap/state.json`.

## Modules

| Module | What it adds |
|---|---|
| `core` (always) | Workflow, versioning and release labels, tag-based releases (left out when the interview answer `releases` is false, for a core-only content repository such as a brand kit or private documentation), coding standards, definition of done, privacy, record of processing, threat model, ADRs, incident runbooks, security policy, licence, Claude configuration, GitHub rulesets, board and security workflows |
| `js-toolchain` | Any JavaScript project: pnpm with supply-chain controls, Biome, `tsc` over JSDoc, Vitest with coverage |
| `python-toolchain` | Any Python project, as the alternative to `js-toolchain` (one stack per repo): mise-pinned tools, uv with a lockfile, ruff, pytest with coverage, and a `mise run check` that is exactly what CI runs |
| `android-toolchain` | A native Android app, as the alternative to the other stacks: Kotlin and Jetpack Compose, Gradle with a version catalog, Spotless (ktlint), detekt, Android Lint, Robolectric and Roborazzi tests, a `./gradlew check` that CI runs too, coverage with Kover, and signed release APKs attached to GitHub Releases |
| `web-app` | A browser app: Vite, and WebdriverIO end-to-end tests in Chromium and Firefox with axe-core accessibility checks |
| `cloudflare-opentofu` | A Cloudflare Worker deployed from release tags, optional beta environment with promotion, PR previews, and the zone's DNS, TLS, headers and cache rules in OpenTofu |
| `cloudflare-identity` | A central identity stack in OpenTofu, as the alternative to `cloudflare-opentofu`: the Zero Trust organisation, its login method, one admin Access application per project with a shared owner policy, Turnstile widgets, and a manual workflow that rotates a widget's secret |
| `cloudflare-zone` | A zone stack in OpenTofu, as the alternative to `cloudflare-opentofu` for a zone shared by several apps: the CAA records, DNSSEC, TLS, HTTPS and HSTS settings, and the security header, cache and redirect rulesets, with no Worker; apps on the zone are tenants that declare only their own records |

To add a stack, see [adding a module](docs/adding-a-module.md).

## Develop

`pnpm test` runs the test suite (Node's built-in runner; no dependencies).

## Licence

[One Lone Raven Noncommercial Licence](LICENSE.md).
