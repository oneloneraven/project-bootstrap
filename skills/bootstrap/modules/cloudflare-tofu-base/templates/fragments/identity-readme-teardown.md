Before the steps below, make the identity stack safe to destroy:

- Set `is_ui_read_only` to `false` in a PR and let Infra apply it, so the
  dashboard can be edited again.
- Remove the organisation and the login method from state, so the destroy
  leaves the account's own Zero Trust organisation and login method alone:
  `tofu state rm cloudflare_zero_trust_organization.this cloudflare_zero_trust_access_identity_provider.login`.

