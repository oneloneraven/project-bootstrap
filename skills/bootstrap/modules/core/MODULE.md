# Module: core

Always selected. Stack-agnostic: the workflow, release machinery, standards,
privacy and security docs, licence and Claude configuration every project
gets. A content repository (a brand kit, private documentation: nothing that
is released or deployed) answers `releases` false and gets everything but the
release machinery.

## 1. Depends on

Nothing.

## 2. Interview questions

Core's questions are the project basics asked by the orchestrator: name,
description, GitHub owner and visibility. The one question in the manifest is
`releases` (boolean, default true): does the repository release anything?
Ask it with the module choice. Answer false only for a content repository that
nothing consumes as a version.

With `releases` false the repository is core only, because every other module
releases, deploys or labels its PRs for release. `state.mjs save-answers` and
the renderer refuse the combination and name the modules, and refuse the
`claude-except-release` merge policy, which has nothing to ask about. The
answer is recorded in `.bootstrap/record.json` (as `releases: false`; a record
with no `releases` flag means true), so a re-render keeps it, and the
conformance standard doesn't expect the release machinery from such a
repository.

## 3. Files

- `CLAUDE.md`: the index of one-line rules; stack modules add lines under
  "Stack".
- `docs/`: workflow, versioning, coding standards (stack modules add their
  sections), definition of done, privacy, record of processing, working
  with Claude, the ADR index and the shared ethics and privacy page base
  (`docs/public/`).
- `.bootstrap/record.json`, the project's public record: its modules,
  visibility, boolean flags, skipped steps with their reasons, and
  conformance exceptions. `state.mjs` rewrites it whenever the answers or a
  step's status change, and refuses a reason that would publish an email
  address, a URL with credentials or a private answer. It's the only file in
  `.bootstrap/` that's committed. Add a conformance exception by editing its
  `exceptions` (`check`, optional `match`, `reason`); rewrites keep them.
- `.bootstrap/vault/`, for the owner's private docs repository
  (`<owner>-vault`), never committed to the project: the threat model,
  ADRs 0001 and 0002, the incident runbooks and the public pages runbook.
  Stack modules stage theirs here too. `github:core:vault` moves them into
  the vault.
- `SECURITY.md`, `README.md`, `LICENSE.md`, `LICENSE-SCHEDULE.md`,
  `.gitignore`.
- `.claude/settings.json` (blocks edits while on `main`) and the
  `engineering-standards` skill.
- `.github/`: see section 4.
- `.github/scripts/coverage-summary.mjs` and
  `.github/actions/coverage-summary`, only with a JavaScript, Python or
  Android toolchain: they show the coverage report in the CI run's summary.
- With `releases` false, core leaves out `.github/workflows/release.yml`,
  `.github/workflows/require-release-label.yml`, `.github/release-paths.json`,
  `.github/scripts/plan-releases.mjs`, `whats-new.mjs`, `check-whats-new.mjs`
  and `check-release-paths.mjs`, `docs/versioning.md` and
  `.bootstrap/github/ruleset-tags.json`. `labels.json` is an empty list, and
  the release wording is dropped from `CLAUDE.md`, `docs/workflow.md`, the
  definition of done, the PR template (its "What's new" section and two
  checklist items), `SECURITY.md`, Dependabot's labels and the staged threat
  model. Board sync, the issue templates, the security workflows and
  everything else stay. The only required check is `check-public-pages`.

## 4. GitHub configuration

Run in order, one command at a time, at least a second apart. Each numbered
item is step `github:core:<n>`. The JSON payloads are rendered into
`.bootstrap/github/` (the private variant of `repo-settings.json` leaves out
the security features a private repo can't use).

1. Repo settings: `gh api -X PATCH repos/$R --input .bootstrap/github/repo-settings.json`.
2. Private vulnerability reporting and Dependabot alerts (public repos only):
   `gh api -X PUT repos/$R/private-vulnerability-reporting`, then
   `gh api -X PUT repos/$R/vulnerability-alerts`. If the second is refused
   because an enforced security configuration controls it, check the alerts
   with `gh api repos/$R/vulnerability-alerts -i`: 204 is on, and 404 is off.
   If they're off, stop and tell the user.
3. Labels: for each entry in `.bootstrap/github/labels.json`,
   `gh label create "<name>" --repo $R --color <color> --description "<description>"`.
   With `releases` false the file is an empty list: there is nothing to
   create, so record the step done.
4. Ruleset (when the recorded `github_plan` is `free` on a private repo,
   skip it as the plan said and record it with `state.mjs skip`):
   `gh api -X POST repos/$R/rulesets --input .bootstrap/github/ruleset.json`.
   The release-tag ruleset (`.bootstrap/github/ruleset-tags.json`) is created
   later, in `core:1`, because it names the release App as its one bypass and
   the App doesn't exist yet. With `releases` false there is no tag ruleset.
5. Board, copied from the private `Project template` project on `<owner>`
   (for an organisation owner, the organisation's own template):
   1. Look for an existing project titled `<name>`
      (`gh project list --owner <owner> --format json`). If one exists,
      don't copy: record its `project_number` and `project_id`, then
      continue at sub-step 4.
   2. Otherwise look up the template by its exact title in the same list.
      Several projects with that title is an error: stop and say so. If
      there's none, follow "Without the template" below.
   3. Copy it with the `copyProjectV2` GraphQL mutation
      (`includeDraftIssues: false`, the template's id as `projectId`, the
      owner's id as `ownerId`, `title: "<name>"`), then make the copy
      private with `updateProjectV2` (`public: false`). Record
      `project_number` and `project_id`.
   4. `gh project link <number> --owner <owner> --repo $R`.
   5. Read the Status field
      (`gh project field-list <number> --owner <owner> --format json`).
      Record `status_field_id`, and find the option ids for `In progress`
      and `In review` by option name: record them as `in_progress_option`
      and `in_review_option`.
   6. Fail loudly if the Status options aren't exactly Backlog, Ready,
      In progress, In review and Done. Never rewrite them: the mutation
      regenerates option ids.

   **Without the template** (the user chose this at the plan): instead of
   sub-steps 2 and 3, run
   `gh project create --owner <owner> --title "<name>" --format json` and
   record `project_number` and `project_id`. Then continue at sub-step 4,
   but before the options check, set the Status options to Backlog, Ready,
   In progress, In review, Done with the `updateProjectV2Field` GraphQL
   mutation (only if they differ: the mutation regenerates option ids),
   and read the field again so `status_field_id`, `in_progress_option` and
   `in_review_option` come from the new options.
6. Repository variables for the board sync workflow, from the recorded ids:
   `gh variable set PROJECT_ID`, `PROJECT_STATUS_FIELD_ID`,
   `PROJECT_IN_PROGRESS_OPTION` and `PROJECT_IN_REVIEW_OPTION`, each with
   `--repo $R --body <value>`.
7. Actions workflow permissions, so a workflow's `GITHUB_TOKEN` can only
   read unless the workflow asks for more, and can never approve a pull
   request:
   `gh api -X PUT repos/$R/actions/permissions/workflow --input .bootstrap/github/actions-permissions.json`.
   If the owner's own policy refuses the change (a `409`), read the current
   value: when it already matches, record the step done; otherwise stop and
   say which setting the owner must change.

**`github:core:vault`** runs last in the GitHub configuration, after every
selected module's section 4, because their steps add rows to the staged
threat model. It moves `.bootstrap/vault/` into the owner's private docs
repository, `<owner>/<owner>-vault`, in one PR:

1. Find the vault checkout: `--vault <dir>` if the user gave one, otherwise
   `../<owner>-vault` beside the project. If it isn't a git checkout whose
   `origin` is `<owner>/<owner>-vault`, record
   `node scripts/state.mjs skip <dir> github:core:vault "no vault checkout"`
   and go on. The staged files stay, so the step can run later.
2. If the vault's `main` already has a `<slug>/` folder, stop and ask: never
   overwrite another project's docs.
3. Reuse a recorded `vault_issue` and `vault_pr` on a resume; otherwise open
   an issue in the vault, "Add <name>'s private docs", and record its number
   as `vault_issue`.
4. Never touch the checkout's current branch. Make a worktree from the
   vault's `origin/main`:
   `git -C <vault> fetch origin main`, then
   `git -C <vault> worktree add -b docs/<vault_issue>-<slug>-docs <tmp> origin/main`.
   If that branch already exists from an earlier attempt, check it out in the
   worktree instead of creating it.
5. Copy the staged files in: `cp -R <dir>/.bootstrap/vault/. <tmp>/<slug>/`.
6. Commit (signed) "Add <name>'s private docs", push, and open a ready PR
   that closes the issue
   (`gh pr create --repo <owner>/<owner>-vault --title "Add <name>'s private docs" --body "Closes #<vault_issue>."`).
   Skip the PR if `vault_pr` is already recorded. Record its URL as
   `vault_pr`, then remove the worktree
   (`git -C <vault> worktree remove <tmp>`).

Leave the PR for the user to merge at the handover. Once a module has added
its rows, never re-render `.bootstrap/vault/threat-model.md`: it's
untracked, so nothing would show the rows were lost. A row a module adds
after this step goes into the vault by hand, in another vault PR.

Verify: `gh api repos/$R/rulesets` lists `default-branch-protection` as
`active` (unless skipped; the tag ruleset is checked in `core:1`); `gh label list --repo $R` shows the four release
labels (none when `releases` is false); `gh variable list --repo $R` shows the four project variables;
`gh api repos/$R/actions/permissions/workflow` matches
`.bootstrap/github/actions-permissions.json`;
`gh pr view <vault_pr> --json files --jq '.files[].path'` lists every file
under `.bootstrap/vault/`, under `<slug>/` (unless skipped).

## 5. Manual steps

### core:1 Create the release GitHub App

**Skip this step when `releases` is false.** Don't list it in the plan or
walk the user through it, and don't mark it done: record it with
`node scripts/state.mjs skip <dir> manual:core:1 "no releases"`. There is no
release workflow to tag, so there is no App to create and no tag ruleset.

**Why:** a tag pushed with the default workflow token doesn't trigger other
workflows, so releases (and deploys) would never fire.

**Do:** run
`node <skill dir>/scripts/secrets.mjs release-app <project dir>`. In the
browser it opens, click "Create GitHub App", then install the App on this
repository only. The script stores the key in Proton Pass and sets the
variable and secret. When the owner is an organisation, the App is created
under that organisation.

**By hand:**
1. GitHub → Settings → Developer settings → GitHub Apps → New GitHub App.
   For an organisation, use the organisation's settings
   (`https://github.com/organizations/<owner>/settings/apps/new`), not
   your account's: an App owned by your account can't be installed on the
   organisation's repositories.
2. Name: `<slug>-release`. Homepage URL: the repository URL. Untick
   Webhook → Active.
3. Repository permissions: Contents → Read and write, and Workflows → Read
   and write. Nothing else. (GitHub refuses to create a tag when the tagged
   commit's workflow files differ from the default branch's, unless the
   App has Workflows.)
4. "Where can this GitHub App be installed?": Only on this account.
5. Create it, note the Client ID, then Generate a private key (a `.pem`
   downloads).
6. Install App → choose Only select repositories → this repository.
7. Run:
   `gh variable set RELEASE_APP_CLIENT_ID --repo <owner>/<slug> --body <client id>`
   `gh secret set RELEASE_APP_PRIVATE_KEY --repo <owner>/<slug> < <path to .pem>`
8. Delete the downloaded `.pem`.

**Then protect release tags.** Skip this when the repository's ruleset was
skipped (a private repository on the free plan). A `v*` tag has to mean a
merged commit: beta deploys from release tags with no approval, and the
approval page for production shows the tag the owner is approving. So only the
release App, which `release.yml` uses to tag a merged release, and the
repository's admin role, so the maintainer can still tag by hand, may create,
move or delete a `v*` tag.
1. Find the App's ID. It's the "App id" field of the `release App` item in
   Pass, and "App ID" on the App's settings page. There is no default: ask the
   user for it, as the protection-rule step asks for Engage's App.
2. Write it into the payload and check none is left:
   `sed -i 's/@@RELEASE_APP_ID@@/<App id>/' .bootstrap/github/ruleset-tags.json`
   then `! grep -n '@@' .bootstrap/github/ruleset-tags.json`.
3. Create it, following GitHub's rulesets API
   (<https://docs.github.com/en/rest/repos/rules#create-a-repository-ruleset>):
   `gh api -X POST repos/$R/rulesets --input .bootstrap/github/ruleset-tags.json`.

**Verify (Claude runs):** `gh variable list --repo $R` and
`gh secret list --repo $R`; with the tag ruleset,
`gh api repos/$R/rulesets --jq '[.[] | select(.target == "tag") | .name]'`.
**Expected:** `RELEASE_APP_CLIENT_ID` and `RELEASE_APP_PRIVATE_KEY` listed, and
`["release-tag-protection"]`.

### core:2 Set up board sync

**Why:** the workflow token can't reach Projects v2. A personal account's
board needs a personal access token, because a GitHub App can't reach it.
An organisation's board can be reached by a GitHub App, so the
organisation gets one App for all its repositories.

**Organisation owner (`owner_type` is `Organization`)**

**Do:** the board-sync App must exist for the organisation. Run
`node <skill dir>/scripts/secrets.mjs board-app <project dir>`. It does
nothing if the App already exists, apart from checking that it's installed
on all repositories; otherwise it opens the page to create the App, stores
the key in Proton Pass (in a folder named after the organisation), sets the
organisation secret and variable, and waits for the install. In the install
page choose **All repositories**.

On a private repository on GitHub Free, organisation secrets aren't
readable, so also run
`node <skill dir>/scripts/secrets.mjs board-app-repo <project dir>`. It
copies the key and client id from Pass to the repository.

**By hand:**
1. Organisation → Settings → Developer settings → GitHub Apps → New GitHub
   App.
2. Name: `<owner>-board-sync`. Homepage URL: `https://github.com/<owner>`.
   No webhook (untick Active).
3. Organization permissions → Projects: Read and write. Repository
   permissions → Issues: Read-only. Create the App.
4. Install it on the organisation, choosing **All repositories**.
5. Generate a private key (a `.pem` downloads) and note the client id.
6. Run: `gh secret set BOARD_SYNC_APP_PRIVATE_KEY --org <owner> --visibility all < key.pem`
   and `gh variable set BOARD_SYNC_APP_CLIENT_ID --org <owner> --visibility all --body <client id>`.
7. Delete the `.pem`.

**Verify (Claude runs):** `gh variable list --org <owner>` and
`gh secret list --org <owner>`; for a private repository on GitHub Free
also `gh variable list --repo $R` and `gh secret list --repo $R`.
**Expected:** `BOARD_SYNC_APP_CLIENT_ID` and `BOARD_SYNC_APP_PRIVATE_KEY`
listed at organisation level (and at repository level in the private Free
case).

**Personal owner (`owner_type` is `User`)**

**Do:** run
`node <skill dir>/scripts/secrets.mjs board-token <project dir>`. In the
page it opens, set the expiration to 1 year and generate the token, then
paste it at the script's hidden prompt. The script stores it in Proton Pass
and sets the secret.

**By hand:**
1. GitHub → Settings → Developer settings → Personal access tokens →
   Tokens (classic) → Generate new token.
2. Note: `<slug> board sync`. Expiration: 1 year. Scope: `project` only.
3. Run: `gh secret set PROJECT_STATUS_PAT --repo <owner>/<slug>` and paste
   the token when prompted.

**Verify (Claude runs):** `gh secret list --repo $R`
**Expected:** `PROJECT_STATUS_PAT` listed.

### core:3 Turn on the board's Auto-add workflow

**Why:** the board is copied from the template with every workflow except
Auto-add, which is set per repository. The API can read workflows but not
create or configure them.

**Do:** open the project → ⋯ → Workflows → **Auto-add to project**, set it
to this repository with the filter `is:issue`, and enable it.

**Without the template:** the board has no workflows or views, so the user
also does these by hand:
1. Enable **Item added to project** (Status: Backlog), **Item closed**
   (Status: Done), **Pull request merged** (Status: Done) and
   **Auto-archive items** (filter `is:closed updated:<@today-2w`).
2. Create the four views from the tables in
   `docs/runbooks/board-template.md`.

**Verify (Claude runs):**
`gh api graphql -f query='query($n:Int!){ user(login:"<owner>"){ projectV2(number:$n){ workflows(first:20){ nodes{ name enabled } } } } }' -F n=<project_number> --jq '.data.user.projectV2.workflows.nodes[] | select(.enabled) | .name'`
for a personal owner. For an organisation owner use `organization(login:"<owner>")` and `.data.organization.projectV2.workflows.nodes[]` instead; the query is otherwise the same.
**Expected:** exactly these eight names are listed: Auto-add sub-issues to
project, Auto-add to project, Auto-archive items, Auto-close issue, Item
added to project, Item closed, Pull request linked to issue, Pull request
merged. The API doesn't expose each workflow's settings, so ask the user to
confirm by eye that Auto-add's filter is `is:issue` for this repository and
that Auto-archive items' filter is `is:closed updated:<@today-2w`.
Without the template, expect exactly these five instead: Item added to
project, Item closed, Pull request merged, Auto-add to project, Auto-archive
items.

### Coraxia's read-only GitHub App

Coraxia (the One Lone Raven Core Suite's credential broker) reads Actions,
Contents and Metadata through its own GitHub App. It isn't part of a new
project's checklist; the maintainer runs it once, from the Coraxia project.

**Do:** run
`node <skill dir>/scripts/secrets.mjs coraxia-app <Coraxia project dir>`.
It opens the page to create `<owner>-coraxia` (read-only Actions, Contents
and Metadata; no events; webhook off), stores the key in Proton Pass (in a
folder named after the owner), converts it to PKCS#8 in process and sets the
Worker secret `GITHUB_APP_PRIVATE_KEY` with
`pnpm exec wrangler secret put GITHUB_APP_PRIVATE_KEY --env production` in
the project directory, with the key on stdin. It then waits for the install:
choose **All repositories**. It prints the App's client id, which goes to the agent
for `GITHUB_APP_CLIENT_ID`; the step never edits `wrangler.jsonc`.

If wrangler fails, run `pnpm exec wrangler login` and re-run: the step finds
the App in Pass, doesn't create a second one, and sends the stored key again.
GitHub has no API to make a new App key, so `--rotate` only explains the
by-hand route.

### Engage's Promote GitHub App

Engage (the One Lone Raven Core Suite's command console) starts a project's
Promote workflow through its own GitHub App. It isn't part of a new project's
checklist; the maintainer runs it once, from the Engage project.

**Do:** run
`node <skill dir>/scripts/secrets.mjs engage-promote-app <Engage project dir>`.
It opens the page to create `<owner>-engage-promote` (Actions write and
Metadata read; no events; webhook off), stores the key in Proton Pass (in a
folder named after the owner), converts it to PKCS#8 in process and sets the
Worker secret `PROMOTE_APP_PRIVATE_KEY` with
`pnpm exec wrangler secret put PROMOTE_APP_PRIVATE_KEY --env production` in
the project directory, with the key on stdin. It then waits for the install:
choose **Only select repositories**, because the step refuses an installation
on all repositories, and lists the repositories the installation covers. Each
project with a beta is added to it by its own manual step
(`cloudflare-opentofu:10`). The step prints the App's client id, which goes to the
agent for the Worker variable `PROMOTE_APP_CLIENT_ID`; it never edits
`wrangler.jsonc`.

If wrangler fails, run `pnpm exec wrangler login` and re-run: the step finds
the App in Pass, doesn't create a second one, and sends the stored key again.
GitHub has no API to make a new App key, so `--rotate` only explains the
by-hand route.

### Coraxia's broker token

Coraxia's broker mints short-lived Cloudflare tokens from a parent account
API token whose only permission is managing account API tokens. Cloudflare
refuses to let a token create one that manages tokens, so the maintainer
makes this one in the dashboard.

**Do:** Cloudflare dashboard → **Manage Account** → **Account API Tokens** →
**Create Token** → **Custom token**. Name it `Coraxia broker`, give it only
Account → **Account API Tokens: Edit**, scope it to the account, and set it to
expire in one year. Copy the value once. Then run
`node <skill dir>/scripts/secrets.mjs coraxia-broker-token <Coraxia project dir>`.
Give the account id when asked, type the owner's email (the address used to
sign in to Access) at the hidden prompt, and paste the token at the hidden
prompt (the long value from the Copy button, not the token ID).

The script verifies the token is active, reads its permissions back to check
it holds one permission, about account API tokens, and prints its name and expiry for
you to confirm. It stores the token in Proton Pass in the project's folder
(value hidden, with the token id, expiry and owner email), then sets the Worker
secrets `CLOUDFLARE_BROKER_TOKEN` and `OWNER_EMAIL` with
`pnpm exec wrangler secret put <name> --env production` in the project
directory, each value on stdin. It prints the token id: add it to Guardian's
known tokens as "Coraxia broker".

**Rerun:** without `--rotate`, the step finds the token in Pass and sends the
stored values to the Worker again (run `pnpm exec wrangler login` first if
wrangler failed). To rotate, make a new `Coraxia broker` token in the
dashboard and run with `--rotate`: the step verifies the new token, sets it on
the Worker, deletes the old token by id using the new one, and then bins the
old Pass item, so there is never a gap. If setting the Worker fails, the old
token stays in use.
