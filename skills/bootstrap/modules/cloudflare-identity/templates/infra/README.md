# Infrastructure

The identity stack for every project's admin section, managed here with
[OpenTofu](https://opentofu.org), the open-source fork of Terraform (same HCL,
providers and state format): the Zero Trust organisation, its login method,
one admin Access application per project with one shared owner policy, and
Turnstile widgets. The only things outside OpenTofu are the state bucket (it
must exist before OpenTofu can use it) and the CI credentials below.

State lives in the R2 bucket `{{slug}}-tfstate`, never in git.

## Workflows

| Workflow | Trigger | What it does |
|---|---|---|
| `infra.yml` | PR touching `infra/` (plan); push to `main` (apply); manual | Format check, validate, plan; refuses any plan that deletes or replaces unless run by hand with `allow_deletes` ([Deleting resources](#deleting-resources)). Skips the repository's first push, before credentials exist |
| `bootstrap-state.yml` | Manual | Creates the state bucket if it's missing; safe to re-run |{{fragment_identity_readme_workflow_row}}

## Changing infrastructure

Everything `infra/` declares (the organisation settings, the login method, the
owner policy, every application and every widget) changes only through a PR to
`infra/`, applied by `infra.yml`. The organisation is set read-only in the
dashboard, so a change there is refused; make it in code.

- Before writing to Cloudflare through an API, an MCP tool or the dashboard,
  check whether `infra/` declares that resource. If it does, make the change
  there instead.
- In an emergency, a change by hand needs the maintainer's explicit OK first.
  Then declare the same resource in `infra/` straight away, with an `import`
  block for anything created by hand, so the next apply adopts it instead of
  failing to create it again.

{{fragment_deleting_resources}}

## What it manages

{{fragment_identity_readme_manages}}## Setup

1. The Cloudflare account has a Zero Trust organisation and its Cloudflare
   login method.
2. Create the R2 state credentials and the GitHub secrets and variables. Add
   this project's entries to Coraxia's policies (the credentials below), by
   running `node <plugin>/skills/bootstrap/scripts/coraxia-policy.mjs <project dir>`.
3. Run "Bootstrap OpenTofu state bucket".
4. Run "Infra" (dispatch it, or merge a change under `infra/`).

### Cloudflare credentials

No Cloudflare token is stored on GitHub. Every job that talks to Cloudflare asks
Coraxia for a short-lived credential, and Coraxia mints it from this
repository's policy. The infra apply also waits for the owner's approval in
Engage and Coraxia; the PR plan doesn't.

`node <plugin>/skills/bootstrap/scripts/coraxia-policy.mjs <project dir>`
prints this repository's policy entries for the maintainer to add to the
policies file in the vault. Add `--resolve` to fill in the permission-group
ids. Neither credential has a zone permission.

| Credential | Coraxia environment | Permissions |
|---|---|---|
| Infra plan | `plan` | Account: Workers R2 Storage Read{{fragment_identity_readme_plan_permissions}} |
| Infra apply | `infra` | Account: Workers R2 Storage Edit{{fragment_identity_readme_apply_permissions}} |

{{fragment_identity_readme_organisations_note}}If a job fails with an authorisation error, the error names the missing
permission: add exactly that one to the policy entry.

An existing repository moves to Coraxia's credentials by the repository-move
runbook in the vault, not by re-rendering.

{{fragment_r2_state_credentials}}

{{fragment_opentofu_version}}

### Variables

`CLOUDFLARE_ACCOUNT_ID` as a repository variable. It isn't confidential.{{fragment_identity_readme_variables}}

{{fragment_identity_readme_operations}}## Disaster recovery

1. Run "Bootstrap OpenTofu state bucket".
2. Run "Infra" to recreate everything managed here.

## Teardown

Deliberately deleting the stack:

1. Set `is_ui_read_only` to `false` in a PR and let Infra apply it, so the
   dashboard can be edited again.
2. Remove the organisation and the login method from state, so the destroy
   leaves the account's own Zero Trust organisation and login method alone:
   `tofu state rm cloudflare_zero_trust_organization.this cloudflare_zero_trust_access_identity_provider.login`.
3. Remove `prevent_destroy` from every resource in a PR (the infra workflow
   refuses plans that delete, so run the destroy locally).
4. Locally, with the infra apply token and state credentials in your
   environment:
   `tofu init -backend-config="endpoints={s3=\"https://<account id>.r2.cloudflarestorage.com\"}"`
   then `tofu destroy`.
5. Empty and delete the `{{slug}}-tfstate` bucket in the dashboard.
6. Revoke the two Cloudflare tokens and the R2 credentials.
