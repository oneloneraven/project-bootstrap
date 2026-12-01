## Adding a project's admin section

1. Add an entry to `apps` in `infra/terraform.tfvars.json`, keyed by project:

   ```json
   {
     "apps": {
       "example": { "name": "Example admin", "domain": "admin.example.com" }
     },
     "widgets": {}
   }
   ```

2. Open a PR. The plan shows the new application; merge it and the apply
   creates it.
3. Read the outputs: `app_aud["example"]` and `team_domain`. In the project's
   `wrangler.jsonc`, set `ACCESS_AUD` and `ACCESS_TEAM_DOMAIN` to them. The
   Worker checks the Access token against both.

## Adding a widget

Add an entry to `widgets` in `infra/terraform.tfvars.json`, keyed by project,
with its `name` and `domains` (and `mode`, `managed` by default):

```json
{
  "apps": {},
  "widgets": {
    "example": { "name": "example-forms", "domains": ["example.com"] }
  }
}
```

After the apply, `widget_sitekey["example"]` is the sitekey for the page. The
widget's secret isn't an output: read it on the widget's Turnstile page in the
Cloudflare dashboard.

## Rotating a widget's secret

1. Run "Rotate a Turnstile widget secret" on `main` with the widget's
   sitekey. Tick `invalidate_immediately` only if the old secret must stop
   working at once; otherwise Cloudflare keeps it valid for a grace period.
   The workflow never prints the new secret.
2. Read the new secret on the widget's Turnstile page.
3. In the project that verifies tokens with it, set it as that project's
   Worker secret.

## Importing existing applications, policies and widgets

An application, policy or widget that already exists is adopted with an
`import` block, not recreated. A runbook for importing existing projects'
resources will be linked here.

## Account guidance

The Cloudflare account behind the login method is the way into every admin
section. Keep it on passkey or security-key two-factor only, with no
authenticator-app or email fallback, and keep its backup codes somewhere other
than the passkey's own store.

The GitHub organisation holds every repository and its secrets:

- Turn on "Require two-factor authentication" and "Only allow secure
  two-factor methods" in the organisation's authentication security settings.
- Sign in with passkeys, and remove the authenticator app (TOTP) once
  passkeys are set up, if GitHub allows it.

