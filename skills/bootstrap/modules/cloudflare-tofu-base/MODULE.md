# Module: cloudflare-tofu-base

The OpenTofu plumbing any Cloudflare stack needs: the R2 state bucket and
backend, the OpenTofu version pin, the `infra` environment, and the README
sections for deleting resources, R2 credentials and the OpenTofu version.
Jobs get their Cloudflare credentials from Coraxia, not from stored tokens.
Stack modules such as `cloudflare-opentofu` depend on it and add their own
resources, tokens and `infra.yml`.

## 1. Depends on

Nothing.

## 2. Interview questions

None. The slug is limited to 40 characters: the state bucket is named from it.

### Plan warnings

- **Free private repository** (the recorded `github_plan` is `free`):
  GitHub's documentation says environments need a paid plan for private
  repositories, but the bootstrap checks rather than assumes. It creates the
  environments and verifies their branch and tag policies took effect. Say
  that the module falls back only if the check fails: then the infra apply
  and state read-write credentials become repository secrets, which any
  workflow on any branch can read, so a pull request that edits a workflow
  could reach the live zone and the state. In that case the alternative is
  upgrading the plan (GitHub Pro or Team); offer both and let the user
  choose.

## 3. Files

- `scripts/bootstrap-state.mjs` and the workflow `bootstrap-state.yml`,
  which create the state bucket. The stack supplies the token definitions
  (`.bootstrap/cloudflare/tokens.json`) that step 1 turns into Coraxia
  policy entries.
- `templates/infra.skeleton.yml`: the shape every stack's `infra.yml`
  follows. It isn't rendered; a test checks each stack's `infra.yml` matches
  it apart from the `TF_VAR_*` lines.
- Fragments for stack modules to place with `{{fragment_<name>}}`: the
  `terraform` block with the R2 backend (`tofu_terraform_block`), the README
  sections `deleting_resources`, `r2_state_credentials`, `opentofu_version` and
  `adopting_existing_zone`, the zone's CAA records (`caa_records`) and the
  `infra.yml` step that runs the zone check (`zone_preflight_step`).
- Fragments for the two stacks that can share a repository
  (`cloudflare-identity` with `cloudflare-opentofu`): the identity stack's
  token permissions, `TF_VAR_*` lines and README sections (`identity_*`, empty
  unless `cloudflare-identity` is selected), and the app's zone variable and
  DNSSEC output (`app_zone_variable`, `app_dnssec_output`, empty unless
  `cloudflare-opentofu` is selected). Each is one source for the stack's own
  file and for the combined one. A test checks the app's two against
  `templates/zone/`.
- `templates/zone/`: the zone baseline's OpenTofu (the provider and zone lookup,
  variables, the DNSSEC output, security settings and headers, cache rules and
  the `www` redirect) that `cloudflare-opentofu` renders for a zone it owns and
  `cloudflare-zone` renders for a zone stack. They live here once, and each
  module's manifest points its files at them, so a resource has the same
  address in either stack.
- `templates/scripts/zone-preflight.mjs`: run by those two modules' `infra.yml`
  after the plan. It reads `tofu show -json` and, only when the plan creates a
  CAA record, DNSSEC or a zone ruleset, reads the zone with the job's
  credential and fails if the zone already has one, naming each resource and
  pointing to the README's "Adopting an existing zone". An import, an update
  or a replacement is never a create. A stack that doesn't manage a zone
  (`cloudflare-identity`) doesn't render it.
- `templates/readme-shared-steps.md`: the disaster recovery and teardown
  steps every stack's README repeats, in order; a test checks each stack's
  README contains them. It isn't rendered.

The templates hold no OpenTofu version. `infra.yml` carries the token
`@@TOFU_VERSION@@` as `setup-opentofu`'s `tofu_version`, which the scaffold
fills in so nothing is stale on the day of the bootstrap. The render test
checks that the template carries the token; step 3 of the scaffold checks
that none is left after it.

**Scaffold:** after rendering the initial stage, and with `<dir>` as the
working directory. "Old enough" means published more than 72 hours ago, and a
release that is a draft or a pre-release is never used.

1. Resolve the OpenTofu version:

   ```bash
   gh api "repos/opentofu/opentofu/releases?per_page=30" --jq '[.[] | select(.prerelease == false and .draft == false and (.published_at | fromdateiso8601) < (now - 259200))][0].tag_name'
   ```

   Strip the leading `v`.
2. Replace the token: `sed -i 's/@@TOFU_VERSION@@/<version>/' .github/workflows/infra.yml`.
3. Check that none survives: `! grep -rn '@@[A-Z0-9_]*@@' .github/workflows`.
4. Lock the providers with the resolved OpenTofu version:
   `tofu -chdir=infra providers lock -platform=linux_amd64`. It writes
   `infra/.terraform.lock.hcl` without touching the backend. Commit it: CI
   runs `tofu init -lockfile=readonly`, which fails without it, and
   Dependabot's `opentofu` entry for `/infra` proposes provider bumps as
   `release: patch` PRs that update the version and every hash.

`tofu_version` is exact, so Dependabot never bumps it. To upgrade, resolve
the newest release more than 72 hours old as above, change `tofu_version` in
`infra.yml`, and keep the local `tofu` on the same version.

## 4. GitHub configuration

After core's configuration. Steps `github:cloudflare-tofu-base:<n>`.

1. Environments, on every plan, each limited to the refs that may deploy
   from it. Here that is `infra`: the `main` branch only. A stack module
   adds its own, such as a deploy environment, the same way.

   For each: `gh api -X PUT repos/$R/environments/<env> --input -` with
   `{"deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}`,
   then for each allowed ref
   `gh api -X POST repos/$R/environments/<env>/deployment-branch-policies -f name=<ref> -f type=<branch|tag>`.

   **Verify each one straight after creating it.** Both must pass:
   - `gh api repos/$R/environments/<env> --jq '.deployment_branch_policy'`
     prints `{"custom_branch_policies":true,"protected_branches":false}`,
     not `null`;
   - `gh api repos/$R/environments/<env>/deployment-branch-policies --jq '[.branch_policies[] | "\(.type):\(.name)"] | sort'`
     lists exactly the expected refs: `["branch:main"]` for `infra`.

   Then add Engage's GitHub App as a custom deployment protection rule on
   each environment that deploys through Coraxia: `infra` here, and
   `production` in `cloudflare-opentofu`. Ask the user for the App's slug
   (there's no default: it's the App Engage's release gate uses, and it must be
   installed on this repository), then:
   - find its integration id:
     `gh api repos/$R/environments/<env>/deployment_protection_rules/apps --jq '.available_custom_deployment_protection_rule_integrations[] | select(.slug == "<slug>") | .id'`;
     if nothing prints, the App isn't installed on this repository: stop and
     ask the user to add it;
   - add the rule:
     `gh api -X POST repos/$R/environments/<env>/deployment_protection_rules -F integration_id=<id>`;
   - verify it:
     `gh api repos/$R/environments/<env>/deployment_protection_rules --jq '[.custom_deployment_protection_rules[].app.slug]'`
     lists the slug.

   Tell the user the repository also needs a `release_repos` row in Engage
   before its first gated deploy, and a policy in Coraxia before its first
   credential (step 1 of the manual steps), or its jobs wait or are refused.

   If every environment passes, record the step done.

   **Fallback, only if a create or a verification above fails** (typically
   a free private repository, where GitHub's documentation says
   environments aren't available), and for no other reason:
   - record each environment that failed as skipped:
     `node scripts/state.mjs skip <dir> github:cloudflare-tofu-base:1 "environment branch policy not available: <what failed>"`;
   - record the skipped environments for the secrets script:
     `node scripts/state.mjs record <dir> skipped_envs <comma list of skipped environments>`;
   - set the secrets of a skipped environment at repository level (the
     manual steps say how);
   - add a row to `.bootstrap/vault/threat-model.md`'s STRIDE table, after the existing
     rows: threat "Any workflow on any branch can
     read the repository-level infra apply and state read-write
     credentials", category Elevation of privilege, mitigation "Environment
     branch policies weren't available on this repository when it was
     bootstrapped; upgrade the plan and move these secrets into the `infra`
     environment", status Accepted;
   - offer the plan upgrade (GitHub Pro or Team) and let the user choose.
2. `gh variable set CLOUDFLARE_ACCOUNT_ID --repo $R --body <account id>`
   (ask the user for it; it isn't confidential).

## 5. Manual steps

Do these in order. `.bootstrap/vault/infra/README.md` (in the vault once
`github:core:vault` has run) has the same steps for later rebuilds.

### cloudflare-tofu-base:1 Add this project to Coraxia's policies

**Why:** no Cloudflare token is stored on GitHub. Every CI job gets a
short-lived credential from Coraxia, which mints it from a policy for each
repository and environment. The policy lives in the vault, which this plugin
never writes.

**Do:** run `node <skill dir>/scripts/coraxia-policy.mjs <project dir>`. It
reads `.bootstrap/cloudflare/tokens.json` (the permissions each environment's
credential gets) and the workflows the project has, and prints the project's
policy entries as JSON. Without `--resolve` the permission-group ids and
Worker tags are placeholders. With `--resolve` it asks for a one-off
bootstrap token at a hidden prompt (Cloudflare dashboard → Manage Account →
Account API Tokens → Create Token → Custom token; its permissions are
Account: Account API Tokens: Edit and Account: Workers Scripts: Edit, and it
expires today), reads the permission groups and the Workers' tags, and
deletes the token. A Worker that doesn't exist yet has no tag, and its first
deploy can't get a credential without one, so the script creates it as an
inert stub (no routes or bindings; it answers 404) and uses its tag. The
Worker's first deploy replaces the stub and keeps the tag. It creates nothing
else. The user adds
the entries to the policies file in the vault and runs the command that
Coraxia's `scripts/policies.mjs` prints. Claude never writes to the vault.

A definition whose permissions include a zone permission sets `"zone": true`.
The script asks for the zone id only with `--resolve`, and only when some
definition does. A definition with the "Individual Workers Editor" permission
sets `"workers": [...]`, the Wrangler environments whose Workers it covers. A
Worker's name is `<name in wrangler.jsonc>-<environment>`, or the
environment's own `name`.

The ids aren't secret, so the script remembers them. The account id is the
same for every project, so it's stored once per user in
`${XDG_CONFIG_HOME:-~/.config}/project-bootstrap/cloudflare.json`
(mode 600). The zone id is per project, so it's stored in the project's
`.bootstrap/state.json` as `ids.cloudflare_zone_id`. Each run uses, in
order, the `--account-id` or `--zone-id` flag (32 hexadecimal characters; it
replaces the stored value), then the stored value, then a prompt whose
answer is stored.

**By hand:** write each environment's entry from the "Cloudflare credentials"
table in `.bootstrap/vault/infra/README.md`, in the shape of the entries
already in the vault's policies file.

**Verify (Claude runs):** nothing on GitHub: this step creates no secret. The
standard's check that no Cloudflare token secret exists then passes.
**Expected:** the user confirms the entries are in the vault and stored.

### cloudflare-tofu-base:2 Create the state bucket

**Why:** the state bucket must exist before OpenTofu can run.

**Do:** nothing by hand. Claude runs
`gh workflow run bootstrap-state.yml --repo $R` once core:1 and step 1 are
done.

**Verify (Claude runs):** `gh run watch --repo $R --exit-status` on that run.
**Expected:** success, with "Created bucket" or "already exists" in the log.

### cloudflare-tofu-base:3 Create the R2 state credentials

**Why:** the state backend reads and writes state through R2's S3 API.
PR plans get a read-only pair, so PR code can't rewrite state.

**Do:** make a fresh bootstrap token as in step 1 (only Account:
Account API Tokens: Edit, expiring today), then run
`node <skill dir>/scripts/secrets.mjs cloudflare-r2 <project dir>` and paste
it at the hidden prompt, with the account id when asked. The script creates
the two bucket-scoped tokens, derives the S3 key pairs, stores them in
Proton Pass, sets the four secrets, and deletes the bootstrap token. The
account id comes from the flag, the stored value or the prompt, as in step
1 (`--account-id` overrides it).

**By hand:** Cloudflare dashboard → R2 → Manage R2 API Tokens. Create two
tokens, both applied to the `<slug>-tfstate` bucket only:
1. Object Read & Write. Then
   `gh secret set TF_STATE_ACCESS_KEY_ID --repo $R --env infra` and
   `gh secret set TF_STATE_SECRET_ACCESS_KEY --repo $R --env infra`.
2. Object Read only. Then
   `gh secret set TF_STATE_READ_ACCESS_KEY_ID --repo $R` and
   `gh secret set TF_STATE_READ_SECRET_ACCESS_KEY --repo $R`.

If `infra` was skipped, set the read-write pair at repository level too.

**Verify (Claude runs):** `gh secret list --repo $R` and
`gh secret list --repo $R --env infra`.
**Expected:** the read-only pair at repository level, the read-write pair in
`infra` (or both at repository level if `infra` was skipped).

## 6. Standards

None of its own.

## 7. Smoke check

Run through a stack module, such as `cloudflare-opentofu`.
