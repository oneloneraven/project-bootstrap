# Module contract

A module is a folder `modules/<name>/` with `manifest.json`, `MODULE.md`
and `templates/`.

## manifest.json

| Field | Meaning |
|---|---|
| `name` | Folder name |
| `dependsOn` | Modules that must also be selected; the renderer pulls them in first |
| `conflictsWith` | Modules that cannot be selected together with this one, whether chosen directly or pulled in through `dependsOn`; resolution fails naming both |
| `maxSlugLength` | The longest slug the module's derived names allow (default 63) |
| `questions` | Interview questions: `{ key, type, prompt }`, where `type` is `boolean`, `string`, `hostname`, `dns_label` (one lower-case DNS label) or `application_id` (a lower-case reverse domain with no Java or Kotlin keyword as a segment); answers are checked against it. A question with `when: <answer key>` is asked, and checked, only when that answer is truthy, and one with `unless: <answer key>` only when that answer is falsy. A question with a `default` may be left unanswered: it counts as the default |
| `mergePolicies` | Core only: `{ "<policy>": { rule, index } }`, the allowed `merge_policy` answers, each with its `docs/workflow.md` rule (an array of lines) and CLAUDE.md index line. `withoutReleases` (`{ rule, index }`) replaces them when the `releases` answer is false, and `needsReleases: true` marks a policy that is refused then |
| `files` | `{ from, to, when?, stage? }`; `from` is relative to the module's folder and may reach into another module's templates (`../<module>/templates/...`) for a file two modules share; `when` is an answer key (truthy), `!key` (falsy) or an array of those, included when any element holds; `module:<name>` is true when that module is selected, and `a&b` is true when both conditions hold; `stage` is `initial` (default, pushed with the initial commit) or `app` (shipped in the first PR); `merge: true` deep-merges a JSON file into the one an earlier module writes |
| `overrides` | Destination paths of other modules' files that this module replaces wholesale; prefer `merge` |
| `allowBuilds` | pnpm install-script decisions: `{ "<package>": { "allow": true or false, "reason": "…" } }`, rendered into `pnpm-workspace.yaml` |
| `requiredChecks` | Status check names added to the default branch ruleset: a name, or `{ "context": name, "when": key }` (an array of keys works as it does for `files`) to depend on an answer |
| `requiresReleases` | `true` on a module that releases, deploys or labels its PRs for release: with the core answer `releases` false it is refused, naming the module (every module but core sets it) |
| `releasePaths` | `{ noneAllowed, noneForbidden }` globs for the `release: none` guard |
| `fragments` | `{ "<name>": "templates/<file>" }`, or `{ "path": "templates/<file>", "when": "<answer key>" }` (or an array of keys, as for `files`) for a fragment that is empty unless that answer is truthy, or any of them: text other modules' templates can place with `{{fragment_<name>}}`. The fragment is rendered only when a file uses it, with the same values as that file, so `{{slug}}` and the other keys work inside it; it may place another fragment with `{{fragment_<name>}}`, and fragments that place each other fail the render. A fragment name is declared once across the selected modules, and an unknown `{{fragment_<name>}}` fails the render |
| `claudeIndexLines` | Lines added to the generated `CLAUDE.md` index |
| `screening` | Dependency and vendor screening rows: `{ dependency, usedFor, maintainer, listed, decision, screenedOn }`, all required: `listed` is `Y` or `N`, `decision` says what was decided and why, and `screenedOn` is `YYYY-MM-DD` |

Templates use `{{key}}` for answers and derived keys, and so does a file's
`to` path. `${{ … }}` (GitHub
Actions expressions) is never substituted. An unresolved placeholder fails
the render, and nothing is written.

Derived keys: `slug`, `required_checks_json`, `claude_index`,
`coding_standards_modules`, `screening_table`, `release_paths_json`,
`repo_url`, `claude_stack_section`, `allow_builds_yaml`. Answers also gain `private`,
`owner_org` (true when the `owner_type` answer is `Organization`; `owner_type` itself is `User` or
`Organization`, and a file's `when` can use `owner_org`),
`licensor` (defaulted), and escaped forms of the name for code and markup:
`name_js`, `greeting_js`, `name_html`, `description_toml`; and
`python_package`, the slug as a Python identifier (`-` becomes `_`, and a
trailing `_` is added when that is a Python keyword); `name_kotlin` and
`greeting_kotlin`, Kotlin string literals; `name_android`, the name escaped
for an Android string resource; and, when there's an `application_id`
answer, `application_id_path`, the id as a directory path. Core also
derives `merge_rule` and `merge_index` from the `merge_policy` answer and
its manifest's `mergePolicies` (each policy's rule for `docs/workflow.md`
and its CLAUDE.md index line). Never put
`{{name}}` inside a JS, Python or Kotlin string, HTML or an Android
resource, or `{{description}}` inside a TOML string.

Binary templates (images, archives, `.jar`) are copied as they are, and a
template that is executable in the plugin is rendered executable.

A module with a release artefact renders its own workflow that runs on
`release: published`, builds the artefact with the module's toolchain, and
attaches it with `gh release upload`. Core's release workflow creates the
release with the release App's token, which is what lets that event fire.

## MODULE.md sections

1. **Depends on**
2. **Interview questions**: what to ask and why, matching `questions`,
   plus any "Plan warnings" the plan-and-confirm phase must show
3. **Files**: what the templates produce and any conditionals
4. **GitHub configuration**: exact `gh` commands, in order
5. **Manual steps**: in `manual-step-format.md` form. A step that can only
   be verified once the first PR exists says "(after the first PR)" in
   its heading
6. **Standards**: the module's `templates/standards-fragment.md`, rendered into
   `docs/coding-standards.md`
7. **Smoke check**: the commands that prove the module works after setup
