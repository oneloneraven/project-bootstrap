# Module: cloudflare-opentofu

A Cloudflare Worker serving the app's static assets and a `/api/health`
endpoint, deployed by wrangler from release tags, with the zone's DNS,
TLS, headers, cache rules and a `www` redirect in OpenTofu (the open-source
Terraform fork) and state in R2. On a zone another project's stack manages, it
adds only its own records and leaves the zone to that stack.

## The three shapes of a zone

A zone's baseline is what applies to every host on it: the CAA records,
DNSSEC, the TLS, HTTPS and HSTS settings, and the zone rulesets (security
headers, cache rules and redirects). A zone allows one ruleset per phase, so
whoever declares a phase declares it for every app on the zone. Pick the shape
that says who owns the baseline:

1. **A single-app domain** (`zone_shared` no): this module owns the zone. The
   app serves the apex, and this stack declares the baseline.
2. **A tenant on a shared zone** (`zone_shared` yes): another stack owns the
   baseline, and this module declares only the app's own records. The app is
   served from `<app_subdomain>.<zone>`, or from the apex with `serves_apex`.
   Either way the baseline, including the `www` redirect, stays with the zone's
   stack.
3. **A zone stack**: the `cloudflare-zone` module, which declares only the
   baseline and has no Worker. Use it for a zone with more than one app, or
   when the baseline must outlive any one app. Its resources have the same
   addresses as this module's, so a zone moves between the two with `import`
   and `removed` blocks (the README's "Adopting an existing zone").

## 1. Depends on

`web-app` (and through it, `js-toolchain`).

It can be selected with `cloudflare-identity`, for a repository that runs the
shared identity stack and also has its own Worker: the two render one
`infra/` (this module's `main.tf`, the identity module's `variables.tf` and
`outputs.tf` with the app's variable and output added), one token definition
file carrying both modules' permissions, one `infra.yml` and one infra README.
`cloudflare-identity`'s MODULE.md says what each file holds. With both, the
steps that say to add the project to "the central identity stack" mean this
repository's own `apps` and `widgets` lists in `infra/terraform.tfvars.json`.

## 2. Interview questions

- **`zone_name`**: the domain the app is served from. It must already be an
  active zone in the user's Cloudflare account. Ask them to confirm.
- **`zone_shared`** (yes or no): whether the zone is already managed by another
  project's stack, so this project adds only its own records. If yes, the app
  is served from `<app_subdomain>.<zone>` instead of the apex (unless
  `serves_apex`), and the module leaves out everything zone-wide: the
  redirect, CAA, TLS, HTTPS, HSTS, DNSSEC, the security header and cache
  rules, and their permissions on the infra tokens. Those stay with the stack
  that owns the zone.
- **`serves_apex`** (yes or no; asked only when `zone_shared` is yes, and
  defaults to no): whether the app serves the zone's apex and `www.` instead of
  a subdomain of its own, as a brand website does on a domain that other apps
  share and whose baseline another stack owns. If yes, the app's host is the zone itself, the
  module declares the apex and `www.` records (and `beta.` with a beta), and
  `app_subdomain` isn't asked. It still declares no redirect ruleset and no
  baseline: the `www` to apex redirect is a rule in the redirect ruleset of the
  stack that owns the zone, so tell the user to make sure that stack has it.
- **`app_subdomain`** (asked only when `zone_shared` is yes and `serves_apex`
  is no): the app hostname's first label, such as `status` for
  `status.<zone>`. One lower-case DNS label, different from `admin_subdomain`.
  With a beta, the beta hostname is `<app_subdomain>-beta.<zone>`.
- **`beta`** (yes or no): with a beta, each release tag deploys to
  `beta.<zone>` and a person promotes a chosen tag to production with
  "Promote to production". Its GitHub Release is a pre-release until then, so
  the latest release is always what's in production. Without one, each tag
  deploys straight to production.
- **`admin`** (yes or no): whether the app has an admin section for its
  owner. If yes, the module adds the admin hostname, its Worker route, the
  Access vars and an owner check in the Worker (with `run_worker_first`, so
  static files on the admin host pass the check too), and the project's Access
  application is added to the central identity stack by hand (a manual step).
  The owner's email, `OWNER_EMAIL`, is a Worker secret set through the "Sync
  Worker secrets" workflow.
- **`admin_subdomain`** (asked only when `admin` is yes; default `admin`): the
  hostname's first label, such as `admin` for `admin.<zone>`. One lower-case DNS
  label. There is no admin hostname on a beta: each admin hostname needs its
  own Access application, so the admin section is production only.
- **`turnstile`** (yes or no): whether the app has a public form guarded by a
  Turnstile widget that lives in the central identity stack. If yes, the module
  adds the sitekey var, a fail-closed verifier in the Worker's `src/lib`, and
  the "Sync Worker secrets" workflow, and the widget is added to the identity
  stack by hand (a manual step).
- **`uptime`** (yes or no): whether Better Stack checks the app's
  `/api/health` from outside. If yes, OpenTofu declares one Better Stack
  monitor for the production host, which gives Engage the product's health.
  It sends no email: the team's outgoing webhook in Better Stack posts every
  monitor's incidents to the alert channel. The Better Stack token is a
  manual step before the first apply.
- **`d1`** (yes or no): whether the app keeps data in a D1 database. If yes, the
  module adds the database to OpenTofu, binds it as `DB` in every environment,
  applies migrations on each release tag's deploy, gives every PR's Preview its
  own database, and adds the D1 permissions to the project's tokens.

The slug is limited to 40 characters here: Worker names, the state bucket
and preview hostnames are built from it.

### Plan warnings

- **Better Stack** (with `uptime`): the token has no read-only form, so the
  repository secret can change and delete the team's monitors. It's a
  repository secret, not an environment one, because pull requests' plans
  refresh the monitor too. Better Stack's free plan allows ten monitors across
  the team: count the ones already in use before saying yes.

- **The app takes over the zone's apex** (without `zone_shared`). OpenTofu adds a proxied
  placeholder A record for `<zone>` (and `beta.<zone>`), a proxied `www`
  CNAME to the apex with a rule that 301s `www.<zone>` to `https://<zone>`,
  and the production Worker route is `<zone>/*`. Ask the user to check the
  zone's DNS records in the dashboard. If the apex, `www.` or `beta.` already
  has a record, or the domain already serves something, stop and agree what
  happens to it before going on: apply fails on an existing CNAME and splits
  traffic with an existing A record. If the zone already has Redirect Rules,
  stop and agree what happens to them too: the apply fails while a
  `http_request_dynamic_redirect` ruleset exists.
- **On a shared zone, the app adds records to a zone it doesn't own** (with
  `zone_shared`). OpenTofu adds proxied placeholder A records for
  `<app_subdomain>.<zone>` (and `<app_subdomain>-beta.<zone>`, and the admin
  hostname), and the production Worker route is `<app_subdomain>.<zone>/*`.
  Ask the user to check none of those hostnames has a record or a Worker route
  yet, and that the stack managing the zone doesn't declare them: stop and
  agree what happens if one does. The zone's TLS, HSTS and security headers
  come from that stack and apply to these hostnames too.
- **On a shared zone with `serves_apex`, the app takes over the zone's apex.**
  OpenTofu adds proxied placeholder A and CNAME records for `<zone>` and
  `www.<zone>` (and `beta.<zone>`), and the production Worker route is
  `<zone>/*`. Ask the user to check the apex, `www.` and `beta.` have no record
  yet, and that the zone stack's redirect ruleset has the `www` to apex rule,
  and apply the zone stack first: without the rule, `www.` answers with the
  placeholder instead of redirecting.
- **A first apply that would create what the zone already has fails before it
  applies.** `infra.yml` checks the plan against the zone and names each CAA
  record, DNSSEC or zone ruleset it would create that already exists. The
  README's "Adopting an existing zone" says how to import them and release
  them from their previous owner.
- Without a beta, the first merged release deploys straight to the apex (or,
  with `zone_shared` and no `serves_apex`, to `<app_subdomain>.<zone>`).
- **Coraxia's credentials may edit only this project's own Workers,** and a
  credential can only be scoped to a Worker that exists, so the policy entries
  carry placeholder Worker tags until the first deploy has created each Worker.
  Say so, and that `coraxia-policy.mjs --resolve` fills them in afterwards.
- **With `admin`, `<admin_subdomain>.<zone>` is a new hostname.** OpenTofu
  adds a proxied placeholder A record for it and production gets a Worker
  route for it. If it already has a record, stop and agree what happens to it
  before going on. Say that its access control is added to the central
  identity stack by a manual step, so until then the Worker refuses
  everyone on it.

- **With `d1`, the app's data is in one account-wide-permissioned database.**
  The Preview, Deploy and Infra apply credentials gain D1 Write and the Infra
  plan credential D1 Read, and Cloudflare can't scope either to one database. Say so.
  Production and beta share the database, so a migration in a beta deploy
  changes production's data too, and the live code must tolerate it (expand and
  contract).

## 3. Files

- `wrangler.jsonc`: environments `production`, `beta` (beta only),
  `preview` (the only one with workers.dev) and `e2e`, each repeating every
  binding. A Workers Preview inherits nothing from its environment, so a
  binding added to `env.preview` is repeated under `env.preview.previews`
  too; a test checks they match.
- With `admin`: the proxied admin DNS record (`infra/dns-admin.tf`), a
  production route for it, `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` (empty, so
  the check fails closed) and `ADMIN_HOST` in the production vars,
  `ADMIN_ACCESS_CHECK` `"off"` in the `e2e` environment and in
  `.dev.vars.example` for development only,
  `src/lib/access.js` (the owner check) and its tests, and a stub in
  `src/worker.js` that answers 404 to anyone the check refuses. No project
  token gains an Access or Turnstile permission.
- With `turnstile`: `TURNSTILE_SITEKEY` in the `production` (and `beta`)
  vars, empty so verification fails closed until the identity stack's
  `widget_sitekey` is set; Cloudflare's published always-pass test sitekey and
  secret as vars in `preview` (and its `previews` block) and `e2e`, and in
  `.dev.vars.example`; `src/lib/turnstile.js` (`verifyTurnstile`, which
  refuses on a missing token, secret or sitekey, a non-OK response, a timeout
  or anything but `success: true`) and its tests; and the manual workflow
  `sync-worker-secrets.yml`, whose `TURNSTILE_SECRET_KEY` step sets the secret
  on the production Worker and, with a beta, the beta Worker (see below). The
  secret is never a var and no wrangler file holds it.
- With `admin` or `turnstile`: the manual workflow `sync-worker-secrets.yml`
  ("Sync Worker secrets"). It runs on `main` only, in the `production`
  environment, with the deploy token, and has one step per secret the project
  has: `OWNER_EMAIL` with `admin` (production only, as admin has no beta host)
  and `TURNSTILE_SECRET_KEY` with `turnstile` (production and, with a beta,
  beta). Each secret is in its own step's env only, piped on stdin to
  `wrangler secret put`, never printed or written to a summary, and the step
  fails when its secret is empty.
- With `uptime`: `infra/uptime.tf` (the `betteruptime` provider, the
  sensitive `betterstack_api_token` variable, a `betteruptime_monitor` named
  after the project that checks `https://<app host>/api/health` for
  `"ok":true` every three minutes from the EU and US, with email off because
  the team's outgoing webhook already posts its incidents (Better Stack's free
  plan refuses SSL expiry warnings and push alerts), and the
  `uptime_monitor_id` output); the provider in
  the `terraform` block; and `TF_VAR_betterstack_api_token` from the
  `BETTERSTACK_API_TOKEN` repository secret in `infra.yml`.
- With `d1`: `infra/d1.tf` (a `cloudflare_d1_database` named after the slug,
  in `weur`, with `prevent_destroy`, and its `d1_database_id` output); a `DB`
  binding with `migrations_dir` `migrations` in the top level and every
  environment of `wrangler.jsonc`, with an empty `database_id` until it's set
  by PR from the output (`preview` and its `previews` block use
  `<slug>-preview`, which the Preview workflow replaces); an empty
  `migrations/` directory (`.gitkeep`, no migration); `D1 Write` on the
  Preview, Deploy and Infra apply tokens and `D1 Read` on Infra plan; a D1
  section in the vault's `infra/README.md`; and `wrangler d1 migrations apply` before
  `wrangler dev` in `dev`, `e2e:server` and `preview` (without `--env` in `dev`).
  The tag deploy records a Time Travel bookmark in its job summary, then runs
  `wrangler d1 migrations apply` before `wrangler deploy`. "Promote to
  production" doesn't migrate. `preview.yml` creates and migrates
  `<slug>-pr-<number>` for each PR, writes a temporary `.wrangler-preview.jsonc`
  that points the Preview's `DB` binding at it, and deletes the database
  when the PR closes.
- `infra/`: provider and R2 backend, DNS placeholder records (and `beta.`),
  CAA, TLS 1.2 minimum, HSTS, always HTTPS, DNSSEC, security headers, cache
  rules, and a README with setup, deleting resources, disaster recovery and
  teardown. With `zone_shared`, only the provider, backend, this project's own
  placeholder records (`infra/dns-shared.tf`: the app's subdomain, or with
  `serves_apex` the apex and `www.`; and the beta and admin ones) and the
  README.
- The workflows `infra.yml`, `preview.yml`, `deploy.yml`, and `promote.yml`
  (beta only), and with `admin` or `turnstile` `sync-worker-secrets.yml`.
  `infra.yml` refuses plans that delete or replace; a manual run with
  `allow_deletes` applies one on purpose. After the plan it runs
  `scripts/zone-preflight.mjs` (from `cloudflare-tofu-base`), which reads the
  plan with `tofu show -json` and fails when the plan would create a zone
  ruleset for a phase the zone already has, a CAA record when the zone has CAA
  records this stack doesn't manage, or DNSSEC when it is already enabled. It
  reads the zone with the job's own credential and only when the plan creates
  one of those, so a tenant makes no call. `scripts/bootstrap-state.mjs`
  and `bootstrap-state.yml` come from `cloudflare-tofu-base`, which also
  carries the OpenTofu version pin for `infra.yml`.
- Merges into `package.json`: adds wrangler, and its `e2e:server` script
  runs `wrangler dev`, so e2e tests the real Worker. Allows `workerd`'s
  install script in `pnpm-workspace.yaml`.
- Application (first PR): `src/worker.js`, `test/worker.test.js`,
  `src/lib/log.js`, `src/lib/metrics.js` and their tests, and with
  `admin` also `src/lib/access.js` and `test/lib/access.test.js`, and with
  `turnstile` also `src/lib/turnstile.js` and `test/lib/turnstile.test.js`.

`src/lib/log.js` is the logging module. `createLogger` writes one JSON line
per event with `event`, `level`, `version` (`RELEASE_VERSION`) and
`environment` (`APP_ENV`), plus the request's ray id, method and country, and
drops every field outside its allowlist, which follows the core privacy
template's "Operational telemetry" rules. `withErrorBoundary(handler, routeOf)`
wraps the Worker's `fetch`: it logs each request with its route template,
status and duration, and logs an uncaught error by class and stack frames
(never its message) with a reference id from `crypto.randomUUID()`, which the
500 response gives the user (JSON on `/api/`, plain text elsewhere, both
`no-store`). Workers Logs' invocation logs stay on: they are the host's own
request record.

`src/lib/metrics.js` records request metrics in Workers Analytics Engine,
which keeps about three months. Every wrangler environment binds `REQUESTS`
to the dataset `<slug>_requests` (hyphens become underscores), which is
created on its first write and needs no token permission beyond deploying
the Worker. `withErrorBoundary` writes one data point per request: the index
is the environment, because Analytics Engine samples each index separately;
`blob1` to `blob4` are the route template, method, environment and version;
`double1` and `double2` are the status and the duration in milliseconds.
Nothing else from the request is recorded. The Worker writes every request
and Analytics Engine does its own sampling, so every query weights by
`_sample_interval`. A missing binding or a failed write never fails the
request. Availability, error rate and p95 duration for one day in production,
leaving out the uptime checks:

```sql
SELECT
  sum(_sample_interval) AS requests,
  sumIf(_sample_interval, double1 < 500) / sum(_sample_interval) AS availability,
  sumIf(_sample_interval, double1 >= 500) / sum(_sample_interval) AS error_rate,
  quantileExactWeighted(0.95)(double2, _sample_interval) AS p95_ms
FROM <slug>_requests
WHERE index1 = 'production'
  AND blob1 != '/api/health'
  AND timestamp >= toDateTime('2026-12-01 00:00:00')
  AND timestamp < toDateTime('2026-12-02 00:00:00')
```

It runs against the account's SQL API
(`/accounts/<account id>/analytics_engine/sql`) with a token that has
`Account Analytics Read`. The status class is `intDiv(double1, 100)`.

### Adopting logging and request metrics in an existing project

1. Copy `templates/src/lib/log.js` to `src/lib/log.js` and
   `templates/test/lib/log.test.js` to `test/lib/log.test.js`.
2. Wrap the Worker: `export default { fetch: withErrorBoundary(handle, routeOf) }`,
   where `handle(request, env, ctx, log)` is the existing `fetch` and
   `routeOf(url, env)` returns a route template, never the raw path.
3. Replace every other `console` call, and any log helper of the project's
   own, with the `log` the handler receives, or `createLogger({ env })`
   outside a request (a cron trigger or an email handler). Add a field to
   the allowlist only after checking it against
   `docs/privacy.md#operational-telemetry`.
4. Check that every wrangler environment sets `APP_ENV`, and that deploys
   pass `RELEASE_VERSION` as this module's deploy workflows do.
5. Add the `REQUESTS` Analytics Engine binding, with the dataset
   `<slug>_requests`, to the top level and every environment of the wrangler
   file (and `env.preview.previews`), and copy `templates/src/lib/metrics.js`
   and `templates/test/lib/metrics.test.js` alongside the logging module.
6. Move any secret carried in a URL into a request body or a header.
7. Add the module's two standards bullets ("Logs go through `src/lib/log.js`"
   and "No secret in a URL") to the project's coding standards, then run
   `pnpm lint && pnpm typecheck && pnpm test`.

Every `runs-on` in this module's workflows is `ubuntu-26.04`, so a runner
image migration is a deliberate change: when GitHub moves `ubuntu-latest` to
a new image, move the pin to that image by hand.

## 4. GitHub configuration

After `cloudflare-tofu-base`'s configuration. Steps `github:cloudflare-opentofu:<n>`.

1. The deploy environments, each limited to the refs that may deploy from
   it, created and verified as in `github:cloudflare-tofu-base:1`:
   - `production`: `main` and tags `v*` with a beta, `admin` or `turnstile`
     (with a beta, for projects whose promote still runs from `main`; with
     `admin` or `turnstile`, "Sync Worker secrets" runs from it), or
     tags `v*` only with none of them;
   - `beta` (beta only): tags `v*`.

   Verify each one's expected refs: `["branch:main","tag:v*"]` for
   `production` with a beta, `admin` or `turnstile`, `["tag:v*"]` for `production`
   with none of them and for `beta`. If one fails, follow the fallback in
   `github:cloudflare-tofu-base:1`, recording it as skipped under
   `github:cloudflare-opentofu:1`.

   Then add Engage's App as a custom deployment protection rule on
   `production`, exactly as `github:cloudflare-tofu-base:1` does for `infra`
   (the App's slug is asked once, with no default). `beta` has no rule: its
   credentials need no approval.
2. With `d1`, add a row to `.bootstrap/vault/threat-model.md`'s STRIDE table, after the
   existing rows: threat "Cloudflare D1 permissions
   can't be scoped to one database, so a leaked Preview, Deploy or Infra apply
   token can read, change or delete every D1 database in the account",
   category Elevation of privilege, mitigation "Tokens are separate per
   purpose, held as environment or repository secrets and expire after a
   year, and the Workers edit permission is limited to this project's own
   Workers. `prevent_destroy` guards only OpenTofu plans, not a deletion
   through the API, and the Time Travel bookmark taken before each deploy
   covers a bad migration, not a deleted database, which can't be restored",
   status Accepted.

## 5. Manual steps

Do these in order. `.bootstrap/vault/infra/README.md` (in the vault once
`github:core:vault` has run) has the same steps for later rebuilds.

### cloudflare-opentofu:1 Apply the infrastructure

**Why:** the Worker routes need the DNS records to exist before the first
deploy.

**Do:** with `uptime`, step 9 first: the plan needs its token. Then nothing by hand. Claude runs `gh workflow run infra.yml --repo $R`.
(The initial push skipped this workflow on purpose: no credentials existed
yet.)

**Verify (Claude runs):** `gh run watch --repo $R --exit-status`.
**Expected:** success. On an authorisation error, the log names the missing
permission: the user adds exactly that one to the infra token and Claude
re-runs it.

### cloudflare-opentofu:2 Confirm DNSSEC

Only without `zone_shared`: on a shared zone, DNSSEC belongs to the stack that
manages it.

**Why:** DNSSEC isn't fully active until the DS record is published.
Cloudflare Registrar adds it itself, from the zone's CDS and CDNSKEY
records, within one to two days of DNSSEC being enabled.

**Do:** nothing by hand.

**Verify (Claude runs):** `dig +short DS <zone_name>`.
**Expected:** a DS record. If it isn't there yet, note it in the hand-over
rather than blocking, along with the fact that infra plans show
`status: "pending" -> "active"` on the DNSSEC resource until it is.

### cloudflare-opentofu:3 Add the admin section to the identity stack

Only with `admin`.

**Why:** the admin hostname refuses everyone until its Access application
exists and the Worker knows its audience tag and team domain.

**Do:**
1. In the central identity stack, add the project to `apps` in
   `infra/terraform.tfvars.json`, with a name and `<admin_subdomain>.<zone>`
   as its domain, by PR. After its apply, read the outputs: `app_aud` for the
   project and `team_domain`.
2. In this project's `wrangler.jsonc`, set `ACCESS_AUD` and
   `ACCESS_TEAM_DOMAIN` in the `production` vars to those two values, by PR.

**Verify:** an unauthenticated request to `https://<admin_subdomain>.<zone>/`
is sent to the sign-in page, and the signed-in owner reaches the admin stub.
Ask the user to try it and tell you what they see.

### cloudflare-opentofu:4 Set OWNER_EMAIL

Only with `admin`.

**Why:** the Worker checks the signed-in email against the owner's, and
refuses everyone while it isn't set.

**Do:**
1. The user runs `gh secret set OWNER_EMAIL --env production --repo $R` and
   enters the owner's email at the hidden prompt. They never paste it into
   chat, and it is never committed. With `turnstile` too, they also do step
   `cloudflare-opentofu:7`'s first action now: the workflow sets every secret
   the project has and fails on an empty one.
2. Claude runs `gh workflow run sync-worker-secrets.yml --repo $R --ref main`
   and watches it with `gh run watch --repo $R --exit-status`.

**Verify (Claude runs):** `pnpm exec wrangler secret list --env production`.
**Expected:** `OWNER_EMAIL` is listed.

### cloudflare-opentofu:5 Confirm Worker preview URLs (after the first PR)

**Why:** Cloudflare keeps preview URLs off until asked, and PR previews need
them. The tokens step's `coraxia-policy.mjs --resolve` turns on workers.dev
and preview URLs for every Worker whose wrangler environment sets
`workers_dev` and `preview_urls`, whether it created the Worker or it
already existed, so there's nothing to do in the dashboard. Re-running it
repairs an older project.

**Verify (Claude runs):** the PR's preview comment URL answers
`curl -s <url>/api/health` with `"ok":true`.

### cloudflare-opentofu:6 Add the Turnstile widget to the identity stack

Only with `turnstile`.

**Why:** the Worker refuses every token until the widget exists and
`TURNSTILE_SITEKEY` holds its sitekey.

**Do:**
1. In the central identity stack, add the project to `widgets` in
   `infra/terraform.tfvars.json`, keyed by the project slug, by PR:
   `"<slug>": { "name": "<slug>", "domains": ["<app host>"], "mode": "managed" }`,
   where the app host is `<zone_name>`, or `<app_subdomain>.<zone_name>` with
   `zone_shared` and no `serves_apex`. With a beta, `domains` also lists
   `beta.<zone_name>` (or `<app_subdomain>-beta.<zone_name>`). After its apply, read
   the `widget_sitekey` output for the project.
2. In this project's `wrangler.jsonc`, set `TURNSTILE_SITEKEY` in the
   `production` vars (and the `beta` vars, with a beta) to it, by PR.

**Verify (Claude runs):** `grep TURNSTILE_SITEKEY wrangler.jsonc`.
**Expected:** the `production` entry (and the `beta` one) is not empty.

### cloudflare-opentofu:7 Set the widget secret

Only with `turnstile`.

**Why:** the secret is never an output of the identity stack, and the Worker
refuses every token without it.

**Do:**
1. The user reads the secret on the widget's Turnstile page in the Cloudflare
   dashboard and runs
   `gh secret set TURNSTILE_SECRET_KEY --env production --repo $R`. It
   prompts with hidden input. They never paste it into chat.
2. Claude runs `gh workflow run sync-worker-secrets.yml --repo $R --ref main`
   and watches it with `gh run watch --repo $R --exit-status`. With `admin`
   too, one run covers both secrets once both environment secrets are set, and
   running it again is harmless.

**Verify (Claude runs):** `pnpm exec wrangler secret list --env production`
(and `--env beta`, with a beta).
**Expected:** `TURNSTILE_SECRET_KEY` is listed.

### cloudflare-opentofu:8 Set the D1 database ID

Only with `d1`.

**Why:** the Worker's `DB` binding has no database until `database_id` holds
the ID of the one OpenTofu creates.

**Do:** after the infra apply, read the `d1_database_id` output (`tofu output
d1_database_id` in `infra/`, with the state credentials) and set `database_id`
of the `DB` binding in `wrangler.jsonc`, in the top level and in `production`,
`beta` (with a beta) and `e2e`, by PR. `preview` and `previews` stay empty.

**Verify (Claude runs):** `grep database_id wrangler.jsonc`.
**Expected:** every entry but the two Preview ones is not empty.

### cloudflare-opentofu:9 Set the Better Stack token

Only with `uptime`. Do it before step 1.

**Why:** OpenTofu reads and writes the monitor with this token, and every
infra plan needs it.

**Do:**
1. In Better Stack, under **Settings → API tokens → Uptime**, the user copies
   the team token for the team that holds One Lone Raven's monitors (the
   Telemetry tokens don't work). Every product on the team shares it.
2. They store it in Pass, in the project's folder of the `Dev` vault, as a
   custom item titled `Better Stack Uptime token` with the token in a hidden
   field, then run
   `gh secret set BETTERSTACK_API_TOKEN --repo $R`. It prompts with hidden
   input. They never paste it into chat.

**Verify (Claude runs):** `gh secret list --repo $R`.
**Expected:** `BETTERSTACK_API_TOKEN` is listed. After step 1, the
`uptime_monitor_id` output names the monitor, and Better Stack shows it up.

### cloudflare-opentofu:10 Add this repository to the Engage Promote App

Only with `beta`.

**Why:** Engage starts Promote through the `<owner>-engage-promote` App, which
can only act on repositories its installation includes.

**Do:** GitHub → **Settings** → **Applications** → **Installed GitHub Apps** →
`<owner>-engage-promote` → **Configure**. Under **Repository access** keep
**Only select repositories** and add this repository. The App itself is
created once by `engage-promote-app` (core, "Engage's Promote GitHub App").

**Verify:** no API check is available to Claude, so ask the user to open the
App's installation settings and confirm.
**Expected:** the installation's repository list includes this repository.

## 6. Standards

`templates/standards-fragment.md`, rendered as "Cloudflare and OpenTofu".

## 7. Smoke check

Local, on the full render: `tofu -chdir=infra init -backend=false`,
`tofu -chdir=infra validate`, `tofu fmt -check -recursive infra`,
then `pnpm build && pnpm exec wrangler deploy --dry-run --env <env>` for
each environment, then js-toolchain's and web-app's smoke checks (e2e runs against
`wrangler dev`).

After the first release: `curl -s https://<host>/api/health` reports the
release tag (on `beta.<zone>` with a beta, after promoting on `<zone>`).
