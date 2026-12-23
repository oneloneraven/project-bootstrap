### JavaScript toolchain

Platform persona for this stack: runtime differences between Node and
wherever the code runs, module boundaries, async error handling, and the
supply-chain exposure of every dependency.

- **pnpm only.** `pnpm install`, `pnpm exec`, lockfile committed.
  `pnpm-workspace.yaml` holds new releases for three days
  (`minimumReleaseAge`) and denies install scripts unless a package is
  listed in `allowBuilds` with a reason. Don't approve a build script
  without knowing why it's needed. Transitive security fixes go in
  `overrides`, scoped to the major line they fix.
- **pnpm is the exact release in `packageManager`**, and `pnpm-lock.yaml`
  records it with its hashes, so CI's `--frozen-lockfile` install fails if
  the two disagree. Move it with `pnpm self-update <version>`, which updates
  both, to a release at least three days old, and commit them together.
- **Node is the exact release in `.nvmrc`.** Every `setup-node` step reads
  it (`node-version-file`) and `nvm use` picks it up locally. Dependabot
  doesn't update it, so move it by hand: to each new patch release on the
  current line once it's three days old (sooner for a security release), and
  to the newest Active LTS line when that changes. Any `@types/node` stays
  on the same major.
- **Lint and format with Biome.** Warnings fail CI. A deliberate exception
  gets a `biome-ignore` comment saying why.
- **Type-check with `tsc`** over JavaScript with JSDoc types and
  `strictNullChecks`. Types live in JSDoc, not TypeScript files.
- **Unit tests with Vitest**, against real code; mock only what the
  runtime can't produce.
- **Coverage is information, not a target.** `pnpm test:coverage` counts
  every source file, including those no test loads, but not the CI scripts
  that come from the bootstrap. On a pull request, the
  summary of the `Test` run lists the added or changed lines that no unit
  test runs. Browser tests aren't counted.
- **Validate URL schemes server-side** for user-submitted URLs: `http:` and
  `https:` only.
- **Client-generated UUIDs** for entity ids, so a duplicate write is an
  idempotent replay rather than a collision.
