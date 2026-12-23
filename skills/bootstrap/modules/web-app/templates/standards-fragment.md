### Web app

Platform persona for this stack: what ends up in the bundle and its size,
browser support, loading, empty and error states, and accessibility.

- **End-to-end tests with WebdriverIO** in Chromium and Firefox, against the
  built app, and in Safari on a macOS runner for public repositories
  (`E2E_BROWSERS` picks the browsers). axe-core checks every page against WCAG 2.2 AA at phone width
  in light and dark themes; a new page joins the accessibility spec's list.
- **Browser runs wait for lint and typecheck.** The `e2e` and `e2e-safari`
  checks fail with a reason if a quick check failed, rather than passing as
  skipped. Superseded pull request runs are cancelled.
- **Browser runs are skipped when the app can't be affected,** such as a
  docs-only change. `.github/scripts/browser-scope.mjs` lists the paths that
  don't count; take one off if the app starts being built from it.
- **Safari runs only specs tagged `@safari`.** Safari on GitHub's macOS
  runners opens no WebDriver BiDi session, so a spec that uses BiDi
  (`browser.mock`, `emulate`, `setViewport`, `parallelMode`, per-user-context
  cookies) fails there. Put `@safari` in a `describe` title only when every
  command it and the shared hooks use is WebDriver Classic. Other browsers
  run every spec. Keep the shared hooks Classic-only, or untagged specs and
  tagged ones will diverge.
- **Safari runs only while `SAFARI_TESTS_ENABLED` is `true`.** It's a
  repository variable, for when GitHub has no macOS runners to give. While
  it's off, `e2e-safari` passes with a warning, and the change goes out
  untested in Safari. Switch it off with
  `gh variable set SAFARI_TESTS_ENABLED --body false`, and back on with
  `--body true`.
- **Escape all user-controlled data** before it's interpolated into HTML.
  Never build markup from raw input.
- **A real `<button>` for anything clickable.** Modals have
  `role="dialog"`, `aria-modal`, a focus trap and Escape to close.
- **Links in running text are underlined**, not told apart by colour alone.
- **A button that opens something uses `aria-expanded`; one that toggles a
  setting uses `aria-pressed`.** Never both on the same button.
- **Don't style an empty state as an error.**
