# Module: cloudflare-zone

A zone stack in OpenTofu: the baseline of one Cloudflare zone (CAA records,
DNSSEC, the TLS, HTTPS and HSTS settings, and the zone rulesets for security
headers, cache rules and redirects), with state in R2. It has no Worker, no
app, no web stack and no release artefact: the repository is `infra/` and its
workflows. Every app on the zone is a tenant (`cloudflare-opentofu` with
`zone_shared`) that declares only its own DNS records.

## 1. Depends on

`core` and `cloudflare-tofu-base`. It conflicts with `cloudflare-opentofu` and
`cloudflare-identity`: all three write the same token definitions, and a
repository is one of them.

## 2. Interview questions

- **`zone_name`**: the domain whose baseline this stack holds. It must already
  be an active zone in the user's Cloudflare account. Ask them to confirm.
- **`apex_redirect`** (yes or no): whether an app serves the zone's apex. If
  yes, the stack's redirect ruleset has the rule that sends `www.<zone>` to the
  apex, keeping the path and query, and the app that serves the apex declares
  the `www` record (`cloudflare-opentofu` with `zone_shared` and
  `serves_apex`). If no, the stack declares no redirect ruleset at all.

The slug is limited to 40 characters: the state bucket is named from it.

### Plan warnings

- **A zone allows one ruleset per phase, so the baseline is shared by every
  host on it.** The security headers apply to every response, with the
  expression `true`, and the cache rules to every host. App-specific rules are
  added later as rules with the host in the expression. Say so, and that
  changing a rule here changes it for every app on the zone.
- **The zone may already have a baseline, declared by another stack.** Ask the
  user whether another repository's `infra/` already declares the zone's CAA
  records, DNSSEC, TLS, HTTPS or HSTS settings, or a zone ruleset (security
  headers, cache, redirects). If it does, this stack must adopt them, not
  create them: the first plan must show imports only, and the previous owner
  releases them afterwards. The README's "Adopting an existing zone" has the
  recipe, and `infra.yml` fails a plan that would create what the zone already
  has. Stop and agree the order with the user before going on: nothing is
  released until this stack's apply has succeeded, so the zone always has an
  owner.
- **Cloudflare Registrar publishes the DS record itself,** from the zone's CDS
  and CDNSKEY records, within one to two days of DNSSEC being enabled. A zone
  whose DNSSEC is already active is unaffected.
- **Free private repository**: as in `cloudflare-tofu-base`.

## 3. Files

- `infra/`: provider and R2 backend (from `cloudflare-tofu-base`), the CAA
  records (`dns.tf`), the TLS 1.2 minimum, always-HTTPS and HSTS settings,
  DNSSEC and the security headers ruleset (`security.tf`), the cache rules
  ruleset (`cache.tf`), with `apex_redirect` the redirect ruleset
  (`redirects.tf`), the DNSSEC DS output, and a README with setup, adopting an
  existing zone, deleting resources, disaster recovery and teardown. Its
  templates are the ones `cloudflare-opentofu` renders for a zone it owns, kept
  in `cloudflare-tofu-base` and used by both, so a resource has the same address
  in either (`cloudflare_dns_record.app_caa`, `cloudflare_zone_dnssec.app`,
  `cloudflare_zone_setting.app_hsts`, `cloudflare_ruleset.security_headers`,
  `cloudflare_ruleset.app_cache_rules`, `cloudflare_ruleset.app_redirects`) and
  a zone moves between a project's stack and this one with `import` and
  `removed` blocks.
- The workflow `infra.yml`. It matches `cloudflare-tofu-base`'s skeleton apart
  from its `TF_VAR_*` lines and the plan check, which runs
  `scripts/zone-preflight.mjs` (from `cloudflare-tofu-base`) after the plan and
  fails when the plan would create a CAA record, DNSSEC or a zone ruleset the
  zone already has.
- `.bootstrap/cloudflare/tokens.json`: the permissions of the infra plan and
  apply credentials Coraxia mints, for this zone only. They hold the zone's
  DNS, settings, WAF, cache and redirect permissions, and Transform Rules, and
  nothing about Workers, so `coraxia-policy.mjs` writes no Worker tag.

Every Worker-related file, token and workflow is absent: a test checks that no
render holds one.

## 4. GitHub configuration

After `cloudflare-tofu-base`'s configuration. This module adds none: the `infra`
environment it needs is the base's.

## 5. Manual steps

Do these in order, after `cloudflare-tofu-base`'s steps.

### cloudflare-zone:1 Adopt what the zone already has

Only if another stack already declares part of the zone's baseline.

**Why:** a zone allows one ruleset per phase and one of each setting, so
creating what already exists fails the apply, or takes it over while its old
owner still declares it.

**Do:** nothing by hand unless the user must change the old owner. Claude
declares each existing resource in `infra/` with the values it has on the zone
now, with an `import` block for each, following "Adopting an existing zone" in
the vault's `infra/README.md`. Claude reads the values from the zone's API
with the user's agreement, never changes one, and opens the PR. The
previous owner's `removed` blocks come after this stack's apply, in a PR to
that repository.

**Verify (Claude runs):** `gh pr checks <number> --repo $R` once the PR's plan
has run, and read its log.
**Expected:** the plan shows imports only: no create, change or destroy. If a
value differs, the declaration here is fixed to match Cloudflare.

### cloudflare-zone:2 Apply the baseline

**Why:** this puts the zone's baseline in this stack's state.

**Do:** nothing by hand. Claude runs `gh workflow run infra.yml --repo $R`.
(The initial push skipped this workflow on purpose: no credentials existed
yet.) With imports to adopt, the apply happens when their PR is merged
instead.

**Verify (Claude runs):** `gh run watch --repo $R --exit-status`.
**Expected:** success. On an authorisation error, the log names the missing
permission: the user adds exactly that one to the infra credential's policy
and Claude re-runs it. On a failure from the plan check, the log names a
resource the zone already has: go back to step 1.

### cloudflare-zone:3 Confirm DNSSEC

**Why:** DNSSEC isn't fully active until the DS record is published.
Cloudflare Registrar adds it itself, from the zone's CDS and CDNSKEY records,
within one to two days of DNSSEC being enabled.

**Do:** nothing by hand.

**Verify (Claude runs):** `dig +short DS <zone_name>`.
**Expected:** a DS record. If it isn't there yet, note it in the hand-over
rather than blocking, along with the fact that infra plans show
`status: "pending" -> "active"` on the DNSSEC resource until it is.

## 6. Standards

None of its own.

## 7. Smoke check

Local, on the full render: `tofu -chdir=infra init -backend=false`,
`tofu -chdir=infra validate`, `tofu fmt -check -recursive infra`.
