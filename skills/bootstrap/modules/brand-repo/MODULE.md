# Module: brand-repo

The organisation's brand repository. It holds the brand assets and exports
them to the product websites as pull requests, using the brand-export App.
That App's key is held only in this repository.

## 1. Depends on

Nothing beyond core.

## 2. Interview questions

None.

## 3. Files

None. The intake and export workflows belong to the brand repository itself.

## 4. GitHub configuration

Nothing beyond core.

## 5. Manual steps

### 1. Create the brand-export App

**Do:** run
`node <skill dir>/scripts/secrets.mjs brand-export-app <brand project dir>`.
In the browser it opens, click "Create GitHub App". It creates
`<owner>-brand-export` with Contents and Pull requests write, no events and
the webhook off, stores the key in Proton Pass and sets the secret
`BRAND_EXPORT_APP_PRIVATE_KEY` and the variable `BRAND_EXPORT_APP_CLIENT_ID`
on this repository. Then install the App with "Only select repositories":
this repository and the websites it exports to.

**Verify:** the step lists the repositories the App can see. They are this
repository and the websites it exports to, and nothing else.

**By hand:** create the App with those permissions in the organisation's
settings, generate a key, store it in Proton Pass, then
`gh secret set BRAND_EXPORT_APP_PRIVATE_KEY < key.pem` and
`gh variable set BRAND_EXPORT_APP_CLIENT_ID --body <client id>`.

## 6. Standards

None.

## 7. Smoke check

None: the module renders no files.
