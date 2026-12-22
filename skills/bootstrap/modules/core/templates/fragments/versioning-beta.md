
Each release starts as a pre-release, because its tag only deploys to beta.
"Promote to production" deploys a chosen tag to production, then marks its
release as the latest one, so GitHub's latest release is always what's in
production. Run it on the tag itself:
`gh workflow run promote.yml --ref vX.Y.Z -f tag=vX.Y.Z`.
