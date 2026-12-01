### OpenTofu version

`infra.yml` pins OpenTofu exactly in `tofu_version`. Dependabot doesn't bump
it. To upgrade, take the newest `opentofu/opentofu` release that is more than
72 hours old (not a pre-release), change `tofu_version`, and run the same
version locally.

### Provider versions

`infra/.terraform.lock.hcl` pins each provider's version and hashes, and CI
runs `tofu init -lockfile=readonly`, so a job never picks up a provider the
lock doesn't name. Dependabot proposes provider bumps as `release: patch` PRs
that update the lock. To change a provider by hand, edit its constraint, run
`tofu -chdir=infra init -upgrade` and commit the lock with the change.
