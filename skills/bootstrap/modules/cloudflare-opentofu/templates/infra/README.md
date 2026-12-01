# Infrastructure

{{fragment_infra_readme_intro_owned}}{{fragment_infra_readme_intro_shared}}{{fragment_identity_readme_intro}}

State lives in the R2 bucket `{{slug}}-tfstate`, never in git.

## Workflows

| Workflow | Trigger | What it does |
|---|---|---|
| `infra.yml` | PR touching `infra/` (plan); push to `main` (apply); manual | Format check, validate, plan; refuses any plan that deletes or replaces unless run by hand with `allow_deletes` ([Deleting resources](#deleting-resources)). Skips the repository's first push, before credentials exist |
| `bootstrap-state.yml` | Manual | Creates the state bucket if it's missing; safe to re-run |{{fragment_identity_readme_workflow_row}}
| `preview.yml` | PR | Uploads a Preview named `pr-<n>` and comments its URL |
| `deploy.yml` | `v*` tag | Deploys the tag (to beta when the project has one, otherwise production) |
| `promote.yml` | Manual, with a tag | Deploys a released tag to production (beta projects only) |

## Changing infrastructure

{{fragment_infra_readme_changing_owned}}{{fragment_infra_readme_changing_shared}}{{fragment_identity_readme_changing}}

- Before writing to Cloudflare through an API, an MCP tool or the dashboard,
  check whether `infra/` declares that resource. If it does, make the change
  there instead. Anything new in a zone `infra/` manages goes into `infra/`
  too, even when OpenTofu would leave it alone, because otherwise the
  repository stops being the record of what's live.
- In an emergency, a change by hand needs the maintainer's explicit OK first.
  Then declare the same resource in `infra/` straight away, with an `import`
  block for anything created by hand, so the next apply adopts it instead of
  failing to create it again.

{{fragment_deleting_resources}}

{{fragment_infra_readme_adopting_owned}}{{fragment_identity_readme_manages_section}}## Setup

{{fragment_infra_readme_setup_owned}}{{fragment_infra_readme_setup_shared}}{{fragment_identity_readme_setup}}

### Cloudflare credentials

No Cloudflare token is stored on GitHub. Every job that talks to Cloudflare asks
Coraxia for a short-lived credential, and Coraxia mints it from this
repository's policy. The policy lists, for each environment below, the
workflows and refs that may ask, and what the credential can do. Production
and infra credentials also wait for the owner's approval in Engage and
Coraxia; preview, plan and beta ones don't.

`node <plugin>/skills/bootstrap/scripts/coraxia-policy.mjs <project dir>`
prints this repository's policy entries for the maintainer to add to the
policies file in the vault. Add `--resolve` to fill in the permission-group
ids and Worker tags. The credentials are scoped to this account and, for zone
permissions, to `{{zone_name}}` only.

| Credential | Coraxia environment | Permissions |
|---|---|---|
| Preview | `preview` | Account: Individual Workers Editor (this project's `preview` Worker only), Account Settings Read{{fragment_d1_readme_write}} |
| Deploy | `production`, and `beta` if used | Account: Individual Workers Editor (this project's Workers for those environments only), Account Settings Read, Workers Scripts Read{{fragment_d1_readme_write}}. Zone: Workers Routes Edit |
| Infra plan | `plan` | Account: Workers R2 Storage Read{{fragment_zone_owned_readme_transform_read}}{{fragment_d1_readme_read}}{{fragment_identity_readme_plan_permissions}}. Zone: DNS Read{{fragment_zone_owned_readme_read}} |
| Infra apply | `infra` | Account: Workers R2 Storage Edit{{fragment_zone_owned_readme_transform_write}}{{fragment_d1_readme_write}}{{fragment_identity_readme_apply_permissions}}. Zone: DNS Edit{{fragment_zone_owned_readme_write}} |

Workers Scripts Read is account-scoped too, so the Deploy token can read every Worker's code and settings in the account, but not its secrets. Wrangler needs it to deploy a Worker whose last change didn't come from Wrangler (a secret or setting changed through the API or the dashboard). In that case, before uploading, it reads the Worker's routes through an account endpoint that neither Individual Workers Editor nor Workers Routes Edit can read (cloudflare/workers-sdk#16390).

{{fragment_infra_readme_transform_owned}}{{fragment_identity_readme_organisations_note}}If a plan or apply fails with an authorisation error, the error names theIf a job fails with an authorisation error, the error names the missing
permission: add exactly that one to the policy entry.

The preview and deploy credentials can edit only this project's own Workers,
named by Wrangler environment: `{{slug}}-preview`, `{{slug}}-production` and,
with a beta, `{{slug}}-beta` (the name in `wrangler.jsonc` plus the
environment). Scoping a credential to a Worker names the Worker by its tag,
not its name, so a Worker has to exist before its entry can be resolved.

An existing repository moves to Coraxia's credentials by the repository-move
runbook in the vault, not by re-rendering.

{{fragment_r2_state_credentials}}

{{fragment_opentofu_version}}

### Variables

`CLOUDFLARE_ACCOUNT_ID` as a repository variable. It isn't confidential.{{fragment_identity_readme_variables}}

### Worker secrets

Set each runtime secret once per environment with
`pnpm exec wrangler secret put <NAME> --env <env>`. Setting one environment
never sets another. Local development reads them from `.dev.vars`, which is
gitignored.

{{fragment_sync_secrets_readme}}{{fragment_admin_readme}}{{fragment_turnstile_readme}}{{fragment_d1_readme}}{{fragment_identity_readme_operations}}## Disaster recovery

1. Run "Bootstrap OpenTofu state bucket".
2. Run "Infra" to recreate everything managed here.
3. Set the Worker secrets again, per environment.
4. Redeploy the latest release: run "Deploy" from its tag (and "Promote to
   production" where there's a beta).

## Teardown

Deliberately deleting the project's infrastructure:

{{fragment_identity_readme_teardown}}{{fragment_infra_readme_teardown_owned}}{{fragment_infra_readme_teardown_shared}}
