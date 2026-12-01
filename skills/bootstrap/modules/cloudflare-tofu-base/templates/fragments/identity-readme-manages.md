- **The Zero Trust organisation**, adopted with an `import` block.
  `is_ui_read_only` and `ui_read_only_toggle_reason` are set, so the dashboard
  is read-only and says why. `service_token_inactivity` is declared in full
  with enforcement off, because the API rejects an update that carries only
  part of it. Every other organisation setting is left as it is
  (`ignore_changes`).
- **The login method**: the Cloudflare login method (sign in with a
  Cloudflare account), adopted with an `import` block, restricted to members of
  the account.
- **One owner policy**: allows the one email in `OWNER_EMAIL`.
- **One admin application per project**, from the `apps` map. Every
  application gets the same settings, and none can be changed per project: the
  login method is the only one allowed and is signed in to without a choice
  screen, the binding cookie and `HttpOnly` are on, `SameSite` is `lax`,
  sessions last 8 hours, and the owner policy is the only policy.
- **Turnstile widgets**, from the `widgets` map, with `prevent_destroy`.

