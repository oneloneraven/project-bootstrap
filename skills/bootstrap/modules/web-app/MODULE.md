# Module: web-app

A browser app built with Vite, tested end to end with WebdriverIO in
Chromium and Firefox, plus real Safari on a macOS runner for public
repositories, with axe-core checking WCAG 2.2 AA.

## 1. Depends on

`js-toolchain`.

## 2. Interview questions

None.

## 3. Files

- Tooling (initial commit): merges into `package.json` (Vite, WebdriverIO
  and axe-core; scripts `dev`, `build`, `preview`, `test:e2e` and
  `e2e:server`, which serves the built app for the e2e run) and
  `tsconfig.json` (adds the DOM library); `vite.config.js`, `wdio.conf.js`,
  `e2e/accessibility.spec.js`,
  `.github/workflows/test.yml` (replaces js-toolchain's: the same `lint`,
  `typecheck` and `test` jobs, plus the browser runs; the Safari run is for
  public repos only, as macOS minutes are billed at ten times the Linux rate
  on private ones), `.github/scripts/browser-scope.mjs`,
  `.github/workflows/release-artefacts.yml` (when a release is published,
  builds it and attaches `dist/` as `<slug>-dist.zip`),
  `.claude/launch.json`. `wdio.conf.js` starts the server with
  `pnpm --silent e2e:server`, because stopping it after the run otherwise
  makes pnpm print `[ELIFECYCLE] Command failed.` on a passing run.
- Application (first PR, `stage: app`): `index.html`, `src/main.js`,
  `e2e/home.spec.js`.

The browser runs (`e2e-run`, and `e2e-safari-run` on public repos) need
`lint` and `typecheck`, so a push that fails a quick check never starts a
browser. They don't wait for `test`: that would add the unit tests' run time
to every green PR. The required checks `e2e` and `e2e-safari` are small jobs
that need the quick checks and the browser run, and fail with the reason when
the run was skipped, because a skipped required check would pass. The shared
jobs stay identical to js-toolchain's, which a render test enforces.

The `scope` job skips the browser runs when a pull request only changes files
the app isn't built from: `docs/`, `infra/`, root Markdown, `.claude/`,
`.bootstrap/`, and `.github/` apart from `test.yml`, the actions and the
scripts it uses. Anything not listed runs every browser. `e2e` and
`e2e-safari` still report: they pass when `scope` says nothing is affected,
and fail when `scope` itself fails. If a project builds its app from one of
those paths, take it off the list in `browser-scope.mjs`.

Safari runs only while the repository variable `SAFARI_TESTS_ENABLED` is
`true`, so it can be switched off when GitHub has no macOS runners to give.
While it's off or unset, `e2e-safari` passes with a warning that Safari was
not tested. A repository with an older copy of `test.yml` needs the variable
set when it takes this one, or its Safari tests stop.

**Scaffold:** as js-toolchain's (install, then format).

## 4. GitHub configuration

The ruleset from core already includes `e2e`, and `e2e-safari` on public
repos.

1. On a public repo, switch the Safari tests on:
   `gh variable set SAFARI_TESTS_ENABLED --repo $R --body true`. Verify with
   `gh variable get SAFARI_TESTS_ENABLED --repo $R`, which prints `true`. On
   a private repo, skip the step: it has no Safari tests.

## 5. Manual steps

None.

## 6. Standards

`templates/standards-fragment.md`, rendered as "Web app".

## 7. Smoke check

After js-toolchain's: `pnpm test:e2e && pnpm build`. Both exit 0 and the
e2e run passes in Chromium and Firefox. After the first release, the
release carries `<slug>-dist.zip`. Safari runs only in CI: confirm the
`e2e-safari-run` job passes, rather than being skipped, on the first PR
(public repos).
