---
name: bootstrap
description: Set up a new project from an empty directory - GitHub repo, branch protection, project board, CI, tag-based releases, coding standards, privacy and security docs, and Claude configuration - from selectable modules (core, js-toolchain, python-toolchain, android-toolchain, web-app, cloudflare-opentofu, cloudflare-identity, cloudflare-zone). Use when the user asks to bootstrap, scaffold or set up a new project or repository.
---

# Bootstrap a project

You turn an empty directory into a fully configured project, then ship its
first change through its own process. Work the phases in order. The scripts
are in `scripts/` next to this file; run them with `node`. `<dir>` is the
target directory, `$R` is `<owner>/<slug>`.

## Routing

The main session (this one) keeps the work that needs judgement or the
user: `preflight`, `interview`, `tools`, `plan-confirmed`, the go-ahead for
each public or irreversible step, `repo-created` and `initial-push`, the
manual steps with the user, verification and `handover`.

One `bootstrap-executor` agent does the mechanical phases: `scaffold` and
its smoke check, the GitHub configuration, the first-PR mechanics and CI
log digging. Brief it with the phase, the step ids, `<dir>` and `$R`, the
approvals already given, and the instruction to run slow commands in the
foreground and to report real command output. Send follow-ups to the same
executor; the plugin's routing mod runs it on Sonnet and refuses a second
one while it's active.

Check its report against real output (`state.mjs show`, `gh`, `git log`)
before marking a step done or telling the user it worked.

## Rules for the whole run

- **Load a module's `modules/<name>/MODULE.md` only once that module is
  selected.** The contract is in `reference/module-contract.md`.
- **Nothing public, paid or irreversible happens without an explicit yes.**
  The plan-and-confirm phase is that yes for everything it lists; anything
  not listed needs its own.
- **You never create tokens, enter secrets or click through consoles for
  the user.** Those are manual steps (`reference/manual-step-format.md`).
  Never ask the user to paste a secret into the conversation.
- **Pace GitHub mutations**: one at a time, at least a second apart. On a
  rate-limit error, stop, record state and report. Never retry into it.
- **Retry transient GitHub errors, boundedly.** A 5xx response, or a GraphQL
  "Something went wrong" error, is transient; a rate limit is not. First
  check whether the mutation took effect (look the resource up, as under
  Resuming) so a create that succeeded server-side isn't duplicated. If it
  didn't, retry at most 3 times, pausing about 5, 15 and 30 seconds, on top
  of the normal pacing. If it still fails, stop, record state and report
  the request id (`gh api -i`, or the `X-GitHub-Request-Id` header).
- **Record every step** as soon as it succeeds:
  `node scripts/state.mjs done <dir> <step-id>`. Record every id a create
  returns (`state.mjs record <dir> <key> <value>`) before the next command.
- **Record a deliberately skipped step** with
  `node scripts/state.mjs skip <dir> <step-id> <reason>`: a step the plan
  says to skip on a free private repo, or one the user declines. Never mark
  a skipped step done.
- Write generated text in British English and a professional register.
  Never put a real name, email address or personal detail in any file.

## Resuming

`node scripts/preflight.mjs <dir>` answers `"resume": true` when
`.bootstrap/state.json` exists. Then read state (`state.mjs show <dir>`),
load the selected modules' MODULE.md files and continue from
`state.mjs next <dir> <ids>`, with the step ids below in order. Skipped
steps count as settled. If the saved answers lack one the interview now asks
(such as `merge_policy`, added after a run began), ask it and run
`save-answers` again before rendering anything. Before re-running a create:

- if the resource has a recorded id (`state.mjs get`), it exists: don't
  re-create it, and mark the step done;
- a create that fails with "already exists" (labels, ruleset name,
  environments) counts as done;
- `repo-created`: if `gh repo view $R` succeeds, add `origin` if
  `git remote` lacks it, and mark the step done;
- the board and the first issue have no uniqueness error, so look for them
  (`gh project list --owner <owner>`, `gh issue list --repo $R --search "<title> in:title"`)
  before creating either.

## Adopting a module in an existing repository

Adopting a module in a project that wasn't bootstrapped with it (or was
bootstrapped by an older plugin) needs only its `.bootstrap/` files, such as
`.bootstrap/cloudflare/tokens.json`, never a render over the project's own
files. `<dir>` is the existing project:

1. Write the answers to a temporary JSON file, as in the interview, and run
   `node scripts/state.mjs save-answers <dir> <file> <modules>`.
2. Run the renderer:

   ```
   node scripts/render.mjs --modules <modules> \
     --answers <dir>/.bootstrap/answers.json --dest <dir> --bootstrap-only
   ```

   It writes the selected modules' files whose destination is under
   `.bootstrap/` and nothing outside `.bootstrap/`, except the staged vault
   docs in `.bootstrap/vault/`, which it leaves alone. It then records the modules
   and this plugin's version in `.bootstrap/state.json`.

   If `.bootstrap/cloudflare/tokens.json` already exists and the render would
   drop a token or a permission from it, the renderer writes nothing, exits
   non-zero and names each one dropped, because rotating tokens from a file
   with fewer permissions would issue tokens that can't do their job. Answer
   the question that brings them back (such as `d1`), or add
   `--allow-dropped-permissions` to write the file anyway; it then prints
   what was dropped as a warning.

The same command is what `secrets.mjs` prints when a `.bootstrap/` file it
needs is missing.

## Phases and step ids

1. **`preflight`**: `node scripts/preflight.mjs <dir>`. It must be an empty
   directory, not inside another git work tree. Report the reason and stop
   otherwise.
2. **`interview`**: ask in plain chat for:
   - project name, one-line description, GitHub owner (default
     `oneloneraven`), visibility (public or private);
   - the owner's type (`owner_type`): record it from
     `gh api users/<owner> --jq .type`, which prints `User` or
     `Organization`. For an organisation, check that `gh auth status` lists
     the `admin:org` scope, because the board-sync App's organisation
     secret and variable need it. If it's missing, ask the user to run
     `gh auth refresh -h github.com -s admin:org`;
   - for a private repo only, the owner's GitHub plan (`github_plan`: `free`,
     `pro`, `team` or `enterprise`). First try
     `gh api user --jq '.plan.name // empty'` for a personal owner, or
     `gh api orgs/<owner> --jq '.plan.name // empty'` for an organisation
     owner. The user endpoint returns `plan` only to a token with the `user`
     scope, and the organisation endpoint only to an organisation admin, so
     the command may print nothing. If it
     prints a plan, record it lower-cased. If it prints nothing, say the token
     can't read the plan and ask which plan the owner is on. Public repos get
     these features on every plan: don't ask and record no plan;
   - the licence's copyright holder, defaulting to
     `One Lone Raven (https://github.com/oneloneraven)`; never a real name
     unless the user insists;
   - modules: `core` is always on; offer `js-toolchain` (any JavaScript
     project), `python-toolchain` (any Python project) or
     `android-toolchain` (a native Android app) as the project's one stack,
     never more than one; then `web-app` (a browser app; needs
     `js-toolchain`) and `cloudflare-opentofu` (needs `web-app`), which
     rule out the other two stacks; or `cloudflare-identity` (a central
     identity stack: it needs none of the app modules, so on its own it is
     a repository with no Worker; it can also be added to
     `cloudflare-opentofu`, for a repository that runs the shared identity
     stack and has its own Worker, and then renders one `infra/` with both
     stacks' resources, one set of tokens and one infra README, and asks
     the app's questions only); or `cloudflare-zone` alone (a zone stack: the
     baseline of one zone shared by several apps, with no Worker; it needs
     none of the app modules and rules out `cloudflare-opentofu` and
     `cloudflare-identity`);
     and `brand-repo` for the organisation's brand repository, which
     exports brand assets to the product websites with the brand-export
     App (it renders no files, so an existing brand repository adopts it
     as "Adopting a module in an existing repository" describes);
   - whether the repository releases anything (`releases`, default yes).
     Ask it before the modules. Answer no only for a content repository: a
     brand kit, private documentation, anything nothing consumes as a
     version and nothing deploys. It then gets no release workflow, release
     labels, `release-paths.json`, `docs/versioning.md`, release App or
     release-tag ruleset, and `check-label` isn't required; board sync, the
     issue templates and the rest of core stay. A content repository is core
     only: every other module releases, deploys or labels its PRs for
     release, so don't offer one with `releases: false` (`state.mjs
     save-answers` refuses it, naming the modules);
   - each selected module's questions from its MODULE.md.
   - after the module questions, `merge_policy`: who merges a PR, and when.
     Explain that a merge to `main` that carries a release label cuts a
     release, so the right rule depends on what a release reaches. Offer:
     `claude` (Claude merges once the definition of done is met and every
     required check passes, release PRs included, as standing approval),
     `claude-except-release` (the same, but Claude asks before merging a PR
     that cuts a release) or `maintainer` (Claude marks PRs ready and the
     maintainer merges). Recommend from the answers so far:
     `cloudflare-opentofu` with `beta: true` → `claude` (a release goes to
     beta, and a person promotes it); `cloudflare-opentofu` with
     `beta: false` → `claude-except-release` (a release deploys straight to
     production); otherwise `claude`, unless the user says the project's
     releases reach anyone but the maintainer, then `claude-except-release`.
     With `releases` false offer only `claude` and `maintainer`, and
     recommend `claude`: no PR cuts a release, so `claude-except-release` is
     refused.

   Write the answers to a temporary JSON file and run
   `node scripts/state.mjs save-answers <dir> <file> <modules>`. It
   validates them, applies the modules' slug limit and prints the slug:
   show it back for confirmation.
3. **`tools`**: `node scripts/preflight.mjs --tools <modules>`. It checks
   core, the selected modules and their dependencies. Report every failing
   tool with its fix at once, and don't work around a missing tool.
4. **`plan-confirmed`**: show the plan and get a yes:
   - the files (`node scripts/render.mjs --modules <list> --answers <dir>/.bootstrap/answers.json --dest <dir> --dry-run`);
   - the GitHub repository and its visibility, the board, ruleset,
     environments, the security features and the Actions workflow
     permissions (`GITHUB_TOKEN` read-only by default);
   - for a private repo, read the recorded `github_plan` (never the API
     again, and a resumed run uses the saved value); on `free`, say
     the ruleset, secret scanning, push protection, dependency review and
     code scanning uploads aren't available, and that those steps will be
     skipped. Environments are different: GitHub's documentation says they
     need a paid plan for private repositories, but the bootstrap checks
     rather than assumes. It creates them and verifies their branch policies,
     and only if that check fails does the module fall back to repository-level
     secrets;
   - for an organisation owner with a private repo on `free`, say the
     board-sync key is also set on the repository, because organisation
     secrets aren't readable by private repositories on Free;
   - that the private docs (threat model, ADRs, runbooks and any infra
     README) are staged in `.bootstrap/vault/` and proposed to
     `<owner>/<owner>-vault` in one issue and PR, or kept staged when there's
     no vault checkout;
   - every manual step ahead, and its cost (usually nothing). Say plainly
     that there's nothing to do for them yet: you'll walk the user through
     each one, one at a time, after the GitHub configuration;
   - every screening row marked listed (`Y`) in the modules' manifests, with
     its note, so the user decides with the facts;
   - each module's plan warnings from its MODULE.md;
   - if the owner's account has no `Project template` project
     (`gh project list --owner <owner> --format json`), a plan warning: new
     boards are copied from it. The user chooses between stopping to create
     one (see `docs/runbooks/board-template.md` in this plugin's repository)
     and the "Without the template" fallback in core's MODULE.md;
   - the "as at" date in `modules/core/templates/LICENSE-SCHEDULE.md`; warn
     if it's more than six months old;
   - that the initial commit is pushed straight to `main` once, before
     protections exist, and never again.
   - for a public repo, that Claude Code's permission checks may block
     creating it even after this yes, and that the user will be asked to
     confirm that step again at `repo-created`.
5. **`scaffold`**: `git init -b main`, then set the project's commit
   identity to the user's GitHub login and noreply address, so no personal
   name or address reaches a public history:
   `git config user.name "$(gh api user --jq .login)"` and
   `git config user.email "$(gh api user --jq '"\(.id)+\(.login)@users.noreply.github.com"')"`.
   Prove signing still works with that identity before any real commit:
   `git commit-tree -S -m check "$(git write-tree)"` must succeed (it makes
   no commit on any branch). If it fails, GPG users need `user.signingkey`
   set, and GitHub only shows a GPG signature as verified when the key's
   user ids include the noreply address: tell the user and stop.
   Then render with `--stage initial`
   (no `--dry-run`). Run each module's scaffold instructions. Also render
   the full set (no `--stage`) into a temporary directory and run each
   module's smoke check there, so the first PR will be green. Run the
   checks on the initial render as well, so the first commit is green. Fix template
   defects in the plugin, not by hand in the project.
6. **`repo-created`**: `gh repo create $R --<visibility> --source <dir> --remote origin --description "<description>"`.
   Creating a public repo may be blocked by the harness's permission
   checks even though `plan-confirmed` was a yes. That block is expected,
   not a failure. Ask the user to confirm this step in the running session,
   and run it only after they do. Never work around the block: no other
   command, no nested session, no other way of making the repo public.
7. **`initial-push`**: if `git log` shows no commit yet, commit (signed);
   then `git push -u origin main`.
8. **GitHub configuration**: each selected module's section 4, in module
   order, one step id per numbered item (`github:<module>:<n>`). Then
   `github:core:vault` last, which moves the staged private docs
   (`.bootstrap/vault/`) into the owner's vault in one PR.
9. **Manual steps** (`manual:<module>:<n>`): each one in turn. With
   `releases` false, skip `manual:core:1` (the release App) as core's
   MODULE.md says, and leave it out of the plan. Give the
   instruction, wait for "done", run its verification, and only then mark it
   done. A step marked "after the first PR" waits for phase 10: in the step
   list you pass to `state.mjs next`, put its id after `first-pr-merged`.
10. **`first-pr-merged`**: the first user-facing change ships through the
    project's own process and proves the pipeline.
    - If any selected module has `stage: "app"` files: find or create the
      issue "Initial application" (record `first_issue`), add it to the
      board if it isn't there
      (`gh project item-add <project_number> --owner <owner> --url <issue-url> --format json --jq .id`)
      and confirm it's listed
      (`gh project item-list <project_number> --owner <owner> --format json`).
      If the issue is already on the board (the built-in auto-add workflow may
      have added it), take the item id from the `item-list` entry whose
      content URL matches the issue. Record it
      (`state.mjs record <dir> first_issue_item <id>`) so a resume can reuse
      it, then set it to In progress with the recorded ids
      (`gh project item-edit --id <item-id> --project-id <project_id> --field-id <status_field_id> --single-select-option-id <in_progress_option>`).
      Only then create the branch
      `feature/<n>-initial-app`, render with
      `--stage app`, run the scaffold formatting, commit, and open a draft
      PR with `release: minor` set at creation (`gh pr create --draft --label`).
      Include `.bootstrap/record.json` if the GitHub configuration's skips
      changed it.
      Mark it ready, wait with `gh pr checks --watch --fail-fast`, and merge
      once green. Then run the manual steps marked "after the first PR".
      Confirm the `v0.1.0` tag, the GitHub Release with any artefact, and
      the deploy where a module deploys.
    - If none do (core only), there's nothing user-facing to release yet.
      Say the pipeline is unproven until the first real change, and mark the
      step done.
11. **`handover`**: summarise what exists, what was verified and how, what
    was skipped (list the skipped steps and their reasons from
    `state.mjs show`), and every listed screening row. Give the vault PR
    (`vault_pr`) for the user to merge, or say the private docs are still
    staged in `.bootstrap/vault/` when `github:core:vault` was skipped.
    Leave `.bootstrap/` in place: everything in it but `record.json` is
    gitignored. If `git status` shows `.bootstrap/record.json` changed since
    the last merge (a later skip changes it), open an issue for it, commit it
    on `chore/<issue>-bootstrap-record` and open a PR with `release: none` (no
    label when `releases` is false).

## When something fails

Stop at the failing step. Say what failed, with the real output, and what
you think the cause is. Don't skip ahead and don't mark the step done. If
the defect is in a template, fix the template in this plugin, re-render that
file and carry on.
