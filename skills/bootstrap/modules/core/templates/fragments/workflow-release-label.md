- Open as a draft with the release label set at creation
  (`gh pr create --draft --label "release: patch"`), then mark it ready. The
  label check skips drafts, as `check-label (draft)`, and only reports the
  required `check-label` once the PR is ready.