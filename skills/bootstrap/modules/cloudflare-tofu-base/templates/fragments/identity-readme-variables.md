

`ACCESS_LOGIN_METHOD_ID` as a repository variable: the ID of the account's
Cloudflare login method (Zero Trust → Integrations → Identity providers). It
isn't confidential. The first apply adopts that login method.

`OWNER_EMAIL` as a repository secret: the one email every admin application
lets in. It is never committed.