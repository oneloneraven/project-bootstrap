# Adding a module

A module is a folder under `skills/bootstrap/modules/<name>/`. The contract
is in [module-contract.md](../skills/bootstrap/reference/module-contract.md);
manual steps follow [manual-step-format.md](../skills/bootstrap/reference/manual-step-format.md).

1. **Open an issue** describing the stack and what the module sets up.
2. **Screen its default dependencies and vendors** against the BDS lists and
   record them in the manifest's `screening`. Each row needs `dependency`,
   `usedFor`, `maintainer`, `listed` (`Y` or `N`), `decision` and `screenedOn`
   (`YYYY-MM-DD`, the day it was screened); the render fails without them.
   Core renders the rows into the project's `docs/dependency-register.md`.
3. **Write `manifest.json`**: `dependsOn`, `conflictsWith` (for a stack that excludes another), `requiresReleases` (`true` unless the module works in a repository that never releases, which only core does today), `questions`, `files` (mark
   application files `"stage": "app"` so they ship in the first PR),
   `merge: true` to extend another module's JSON (such as `package.json`),
   `"vault": true` on every ADR, spec, plan, runbook, playbook, threat model,
   architecture doc and `infra/README.md`, with `to` as its path in the
   project's vault folder (it's staged in `.bootstrap/vault/` and never
   committed to the project; link from it to public docs by `{{repo_url}}`),
   `overrides` only to replace a file wholesale, `allowBuilds` for any
   package's install script, `requiredChecks`,
   `releasePaths`, `claudeIndexLines`, and what the module sets up on
   GitHub: `environments` (`name`, `refs` such as `branch:main` or `tag:v*`,
   each a string or `{ "ref", "when" }`), `secrets` (`name`, `scope`
   `repository` by default or `environment` with `environment`) and `apps`
   (`slug`, with `{repo}` or `{owner}`). Any of them can take a `when`, and a
   `step` naming the step that creates it: when the record skips that step,
   the environment isn't expected and its secrets are expected at
   repository level instead, as the fallback sets them. A test fails when a
   secret a module sets isn't declared, or the reverse. Engage checks every
   repository's required checks against `conformance/rules.json`, and the
   published standard is `conformance/standard.json`, so after changing a
   manifest run `node skills/bootstrap/scripts/conformance-rules.mjs --write`
   and `node skills/bootstrap/scripts/standard.mjs --write`; `pnpm test`
   fails until you do.
4. **Write the templates.** Use `{{key}}` for answers and derived keys.
   GitHub Actions expressions (`${{ … }}`) pass through untouched. Pin every
   action by commit SHA with a version comment, and give every workflow
   least-privilege `permissions:`.
5. **Write `templates/standards-fragment.md`**: a `###` section with the
   stack's platform persona and its rules. It's added to the project's
   coding standards.
6. **Write `MODULE.md`** with the seven sections.
7. **Test it.** Add `tests/<module>.test.mjs` with render assertions, then
   render it with its dependencies into a temporary directory and run the
   module's smoke check for real.
8. Run `pnpm test` and the identifier guard, then open the PR with
   `release: minor`.

## Sharing text between modules

A module's manifest can declare `fragments`: a name for each file of text
that other modules' templates place with `{{fragment_<name>}}`. A fragment is
rendered with the same values as the file it lands in, so `{{slug}}` and the
other keys work inside it. A fragment may place another fragment, and a `when` on a file or fragment
can be an array of answer keys, true when any of them is. Names are unique across the selected modules, and
an unknown name fails the render. Use it when two modules need the same prose
or code in files they each own, such as a README section.

## Building a Cloudflare stack module on the base

`cloudflare-tofu-base` holds the OpenTofu plumbing every Cloudflare stack
needs: the state bucket script and workflow, the R2 backend, the OpenTofu
version pin, the `infra` environment and the shared README sections. A stack
module, such as `cloudflare-opentofu`, builds on it like this:

1. Put `cloudflare-tofu-base` in `dependsOn`.
2. In `infra/main.tf`, place `{{fragment_tofu_terraform_block}}`, then the
   provider and the stack's own data sources.
3. In `infra/README.md`, place `{{fragment_deleting_resources}}`,
   `{{fragment_r2_state_credentials}}` and `{{fragment_opentofu_version}}`
   where they belong in the stack's own sections. Repeat the disaster
   recovery and teardown steps listed in the base's
   `templates/readme-shared-steps.md` in the stack's own lists; a test checks
   they are there.
4. Ship the stack's own `infra.yml`. It must match the base's
   `templates/infra.skeleton.yml` apart from its `TF_VAR_*` lines, which a
   test checks. Keep the `@@TOFU_VERSION@@` token in it: the base's scaffold
   step fills it in.
5. Write the stack's token definitions (`.bootstrap/cloudflare/tokens.json`),
   its questions, resources and manual steps. The base's manual steps run
   first and cover creating the tokens from those definitions, the state
   bucket and the R2 credentials (`cloudflare-tofu-base:1` to `:3`). Number
   the stack's own steps from 1 in its `MODULE.md`. A token with a zone
   permission sets `"zone": true` in its definition; with none, the token
   script never asks for a zone id. The stack's
   `infra/README.md` needs a "Cloudflare API tokens" table with one row per
   token, giving its permissions, secret name and where the secret belongs.

Two stack modules that write the same files, such as the token definitions,
declare `conflictsWith` on each other, unless they are meant to be used
together (see "Letting two stacks share a repository").

## Letting two stacks share a repository

`cloudflare-identity` and `cloudflare-opentofu` can be selected together, so
that a repository that runs the identity stack can also have its own Worker.
To let a stack combine with another:

1. Leave `conflictsWith` off, and choose one module to write each file both
   stacks write. A `when` can test a module with `module:<name>` (true when
   the module is selected, in any order), and `a&b` is true only when both
   hold, so the other module's copy is written only when the first isn't
   there: `"when": "!module:cloudflare-opentofu"`.
2. Don't merge the shared files. Put each stack's contribution to one in a
   fragment of `cloudflare-tofu-base` (the one module both stacks always
   have) with `"when": "module:<name>"`, and place it with
   `{{fragment_<name>}}` at the end of a line (or the end of the file) in the
   file the other stack writes, so the fragment is empty and the file
   unchanged when the module isn't selected. A fragment that starts with the
   newline it needs keeps a single-stack render byte-identical.
3. Use the same fragment in the contributing stack's own template, so the text
   has one source.
4. Test that each stack alone renders byte-identically, and that the
   combination validates (`tofu validate`), has each Terraform block, variable
   and output once, and keeps every permission.

A file two stack modules both render, such as the zone baseline's OpenTofu,
lives once in `cloudflare-tofu-base` and each manifest points its `from` at it
(`../cloudflare-tofu-base/templates/...`). Don't copy it: a copy drifts, and
the stacks stop agreeing on resource addresses.
