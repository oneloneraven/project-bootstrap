# Infrastructure

The baseline of the zone `{{zone_name}}`, managed here with
[OpenTofu](https://opentofu.org), the open-source fork of Terraform (same HCL,
providers and state format): the CAA records, DNSSEC, the TLS, HTTPS and HSTS
settings, and the zone rulesets for security headers, cache rules and
redirects. Every host on the zone gets them, so every app on the zone is a
tenant that declares only its own DNS records. This stack has no Worker and no
app. The only things outside OpenTofu are the state bucket (it must exist
before OpenTofu can use it) and the CI credentials below.

State lives in the R2 bucket `{{slug}}-tfstate`, never in git.

## Workflows

| Workflow | Trigger | What it does |
|---|---|---|
| `infra.yml` | PR touching `infra/` (plan); push to `main` (apply); manual | Format check, validate, plan, then a check of the plan against the zone ([Adopting an existing zone](#adopting-an-existing-zone)); refuses any plan that deletes or replaces unless run by hand with `allow_deletes` ([Deleting resources](#deleting-resources)). Skips the repository's first push, before credentials exist |
| `bootstrap-state.yml` | Manual | Creates the state bucket if it's missing; safe to re-run |

## Changing infrastructure

Everything `infra/` declares (the CAA records, the TLS, HTTPS, HSTS and DNSSEC
settings, and the security header, cache and redirect rules for
`{{zone_name}}`) changes only through a PR to `infra/`, applied by `infra.yml`.

A zone allows one ruleset per phase, so each ruleset here holds the rules of
every app on the zone. A rule that applies to one app names its host in the
rule's expression. Each ruleset starts with the rules that apply to every
host: the security headers (expression `true`) and the cache rules. {{fragment_zone_redirect_readme}}{{fragment_zone_no_redirect_readme}}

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

{{fragment_adopting_existing_zone}}

## Setup

1. The zone `{{zone_name}}` is active on Cloudflare. If other stacks already
   declare its baseline (CAA, DNSSEC, the settings or the rulesets), follow
   [Adopting an existing zone](#adopting-an-existing-zone) before the first
   apply; the first plan must show imports only.
2. Create the R2 state credentials and the GitHub secrets and variables, and
   add this project's entries to Coraxia's policies (the credentials below):
   `node <plugin>/skills/bootstrap/scripts/coraxia-policy.mjs <project dir>`
   prints them.
3. Run "Bootstrap OpenTofu state bucket".
4. Run "Infra" (dispatch it, or merge a change under `infra/`).
5. Cloudflare Registrar adds the DS record within one to two days of DNSSEC
   being enabled; check it with `dig +short DS {{zone_name}}`. Until then,
   plans show the DNSSEC status as `pending -> active`. That's expected, and it
   clears once the registry has the record. A zone whose DNSSEC is already
   active is unaffected.

### Cloudflare credentials

No Cloudflare token is stored on GitHub. Every job that talks to Cloudflare asks
Coraxia for a short-lived credential, and Coraxia mints it from this
repository's policy. The policy lists, for each environment below, the
workflows and refs that may ask, and what the credential can do. The infra
apply also waits for the owner's approval in Engage and Coraxia; the PR plan
doesn't.

`node <plugin>/skills/bootstrap/scripts/coraxia-policy.mjs <project dir>`
prints this repository's policy entries for the maintainer to add to the
policies file in the vault. Add `--resolve` to fill in the permission-group
ids. The credentials are scoped to this account and, for zone permissions, to
`{{zone_name}}` only. Neither can touch a Worker.

| Credential | Coraxia environment | Permissions |
|---|---|---|
| Infra plan | `plan` | Account: Workers R2 Storage Read, Transform Rules Read. Zone: DNS Read, Zone Settings Read, Zone WAF Read, Cache Settings Read, Single Redirect Read |
| Infra apply | `infra` | Account: Workers R2 Storage Edit, Transform Rules Edit. Zone: DNS Edit, Zone Settings Edit, Zone WAF Edit, Cache Settings Edit, Single Redirect Edit |

Transform Rules is account-scoped, so the infra tokens' Transform Rules
permission covers every zone in the account, not just `{{zone_name}}`.

The infra workflow's check of the plan against the zone reads the zone's
rulesets, its CAA records and its DNSSEC status with the same credential, so it
needs no permission beyond the ones above.

If a job fails with an authorisation error, the error names the missing
permission: add exactly that one to the policy entry.

An existing repository moves to Coraxia's credentials by the repository-move
runbook in the vault, not by re-rendering.

{{fragment_r2_state_credentials}}

{{fragment_opentofu_version}}

### Variables

`CLOUDFLARE_ACCOUNT_ID` as a repository variable. It isn't confidential.

## Disaster recovery

1. Run "Bootstrap OpenTofu state bucket".
2. Run "Infra" to recreate everything managed here.

## Teardown

Deliberately deleting the zone's baseline. Every app on the zone loses it:
the security headers, HSTS, CAA records and cache rules stop applying to all of
them.

1. In a PR to `infra/`, set `cloudflare_zone_dnssec.app`'s `status` to
   `"disabled"` and let Infra apply it.
2. Wait until the zone's DNSSEC status is `disabled`. Cloudflare Registrar
   withdraws the DS record once the zone's CDS records are zeroed; check with
   `dig +short DS {{zone_name}}` returning nothing.
3. Wait at least 1.5 times the DS record's TTL before continuing.
4. Remove `prevent_destroy` from every resource in a PR (the infra workflow
   refuses plans that delete, so run the destroy locally).
5. Locally, with the infra apply token and state credentials in your
   environment:
   `tofu init -backend-config="endpoints={s3=\"https://<account id>.r2.cloudflarestorage.com\"}"`
   then `tofu destroy`.
6. Empty and delete the `{{slug}}-tfstate` bucket in the dashboard.
7. Revoke the two Cloudflare tokens and the R2 credentials.
