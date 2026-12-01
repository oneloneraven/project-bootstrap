import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveAnswers } from "../skills/bootstrap/scripts/state.mjs";
import { readRecord } from "../skills/bootstrap/scripts/record.mjs";
import { generateStandard } from "../skills/bootstrap/scripts/standard.mjs";
import { brokenLinks, files, realModulesDir, renderReal } from "./helpers.mjs";

const content = renderReal([], { releases: false });
const explicit = renderReal([], { releases: true });
const implicit = renderReal([]);
const read = (dir, path) => readFileSync(join(dir, path), "utf8");
const list = dir => [...files(dir)].sort();
const answers = { owner_type: "User", name: "Demo", owner: "sample-owner", visibility: "public", merge_policy: "claude" };
const tmp = () => mkdtempSync(join(tmpdir(), "releases-"));

const RELEASE_FILES = [
  ".github/workflows/release.yml",
  ".github/workflows/require-release-label.yml",
  ".github/release-paths.json",
  ".github/scripts/plan-releases.mjs",
  ".github/scripts/whats-new.mjs",
  ".github/scripts/check-whats-new.mjs",
  ".github/scripts/check-release-paths.mjs",
  "docs/versioning.md",
  ".bootstrap/github/ruleset-tags.json",
];

test("answering releases true renders the same as leaving it unanswered", () => {
  assert.deepEqual(list(explicit), list(implicit));
  for (const file of list(implicit)) assert.equal(read(explicit, file), read(implicit, file), file);
});

test("a default render still has the release machinery", () => {
  for (const file of RELEASE_FILES) assert.ok(existsSync(join(implicit, file)), file);
});

test("releases false leaves out the release workflows, scripts, paths config, versioning doc and tag ruleset", () => {
  for (const file of RELEASE_FILES) assert.ok(!existsSync(join(content, file)), file);
});

test("releases false keeps the rest of core", () => {
  const kept = list(content);
  for (const file of [
    ".github/workflows/project-status-sync.yml",
    ".github/workflows/check-public-pages.yml",
    ".github/workflows/zizmor.yml",
    ".github/ISSUE_TEMPLATE/bug.yml",
    ".github/ISSUE_TEMPLATE/feature.yml",
    ".github/pull_request_template.md",
    ".github/dependabot.yml",
    "docs/workflow.md",
    "docs/definition-of-done.md",
    "CLAUDE.md",
    ".bootstrap/github/ruleset.json",
    ".bootstrap/github/labels.json",
  ]) assert.ok(kept.includes(file), file);
});

test("releases false leaves no release label to create, and none on Dependabot's pull requests", () => {
  assert.deepEqual(JSON.parse(read(content, ".bootstrap/github/labels.json")), []);
  assert.doesNotMatch(read(content, ".github/dependabot.yml"), /labels:|release:/);
  assert.match(read(content, ".github/dependabot.yml"), /package-ecosystem: "github-actions"/);
});

test("releases false requires only the public pages check", () => {
  const ruleset = JSON.parse(read(content, ".bootstrap/github/ruleset.json"));
  const checks = ruleset.rules.find(rule => rule.type === "required_status_checks").parameters.required_status_checks;
  assert.deepEqual(checks, [{ context: "check-public-pages" }]);
});

test("releases false drops release wording from every rendered document", () => {
  for (const file of ["CLAUDE.md", "docs/workflow.md", "docs/definition-of-done.md", ".github/pull_request_template.md", "SECURITY.md", ".bootstrap/vault/threat-model.md"]) {
    const text = read(content, file);
    assert.doesNotMatch(text, /release label|release:|versioning|What's new|Labelled|Announced|release App|release token|release job|`vX\.Y\.Z`/i, file);
  }
});

test("releases false still tells a contributor to open a draft PR, and keeps the Supported versions section honest", () => {
  assert.match(read(content, "CLAUDE.md"), /^- Open every PR as a draft, then mark it ready: \[workflow\]\(docs\/workflow\.md#pull-requests\)\.$/m);
  assert.match(read(content, "docs/workflow.md"), /^- Open as a draft, then mark it ready\.$/m);
  assert.match(read(content, "SECURITY.md"), /## Supported versions\n\nThis repository publishes no releases/);
});

test("releases false leaves no broken link", () => {
  assert.deepEqual(brokenLinks(content), []);
});

test("the definition of done and PR template still end on a complete list", () => {
  const done = read(content, "docs/definition-of-done.md");
  assert.match(done, /^7\. \*\*Clean\.\*\*/m);
  assert.ok(!/^8\. /m.test(done));
  assert.ok(done.endsWith("scripts or tests.\n"));
  const template = read(content, ".github/pull_request_template.md");
  assert.match(template, /^Closes #\n\n## What changed\n/);
  assert.ok(template.endsWith("- [ ] Clean: nothing the change replaced is left behind\n"));
});

test("the merge policies lose their release wording when there are no releases", () => {
  const claude = renderReal([], { releases: false, merge_policy: "claude" });
  assert.doesNotMatch(read(claude, "docs/workflow.md"), /release label|cuts a release|release PRs/i);
  assert.doesNotMatch(read(claude, "CLAUDE.md"), /release/i);
  assert.match(read(claude, "CLAUDE.md"), /^- Merge a PR yourself once it meets the definition of done and every required check passes; this is standing approval: /m);
  const maintainer = renderReal([], { releases: false, merge_policy: "maintainer" });
  assert.match(read(maintainer, "CLAUDE.md"), /^- Never merge a PR: /m);
});

test("saving answers refuses the merge policy that asks before a release", () => {
  assert.throws(() => saveAnswers(tmp(), { ...answers, releases: false, merge_policy: "claude-except-release" }, [], realModulesDir), /merge_policy claude-except-release.*releases is false.*claude, maintainer/s);
  assert.doesNotThrow(() => saveAnswers(tmp(), { ...answers, releases: true, merge_policy: "claude-except-release" }, [], realModulesDir));
  assert.doesNotThrow(() => saveAnswers(tmp(), { ...answers, merge_policy: "claude-except-release" }, [], realModulesDir));
});

test("saving answers refuses a releases answer that isn't true or false", () => {
  for (const releases of ["no", 0, null]) assert.throws(() => saveAnswers(tmp(), { ...answers, releases }, [], realModulesDir), /releases must be true or false/);
});

const CONFLICTING = ["js-toolchain", "python-toolchain", "android-toolchain", "web-app", "cloudflare-opentofu", "cloudflare-identity", "cloudflare-zone"];

for (const module of CONFLICTING) {
  test(`${module} can't be selected without releases`, () => {
    const extra = { zone_name: "example.test", zone_shared: false, beta: false, admin: false, turnstile: false, d1: false, application_id: "org.example.app", apex_redirect: false };
    assert.throws(() => saveAnswers(tmp(), { ...answers, ...extra, releases: false }, [module], realModulesDir), new RegExp(`releases is false.*${module}`, "s"));
    assert.throws(() => renderReal([module], { ...extra, releases: false }), /releases is false/);
    assert.doesNotThrow(() => saveAnswers(tmp(), { ...answers, ...extra, releases: true }, [module], realModulesDir));
  });
}

test("the refusal names every module that conflicts, including the ones another module pulls in", () => {
  assert.throws(
    () => renderReal(["cloudflare-opentofu"], { zone_name: "example.test", beta: false, releases: false }),
    error => ["js-toolchain", "web-app", "cloudflare-opentofu"].every(name => error.message.includes(name)),
  );
});

test("the record keeps releases false, and leaves a default record as it was", () => {
  const off = tmp();
  saveAnswers(off, { ...answers, releases: false }, [], realModulesDir);
  assert.equal(readRecord(off).flags.releases, false);
  assert.equal(JSON.parse(readFileSync(join(off, ".bootstrap", "state.json"), "utf8")).answers.releases, false);
  const on = tmp();
  saveAnswers(on, { ...answers, releases: true }, [], realModulesDir);
  assert.deepEqual(readRecord(on).flags, { owner_org: false });
  const unanswered = tmp();
  saveAnswers(unanswered, answers, [], realModulesDir);
  assert.deepEqual(readRecord(unanswered).flags, { owner_org: false });
});

test("releases is a boolean core question that defaults to true", () => {
  const manifest = JSON.parse(readFileSync(join(realModulesDir, "core", "manifest.json"), "utf8"));
  const question = manifest.questions.find(item => item.key === "releases");
  assert.equal(question.type, "boolean");
  assert.equal(question.default, true);
});

const standard = generateStandard();

test("the standard doesn't expect release machinery from a repository without releases", () => {
  assert.deepEqual(standard.flagDefaults, { releases: true });
  assert.deepEqual(standard.requiredChecks.core, [{ context: "check-label", when: "releases" }, "check-public-pages"]);
  assert.deepEqual(standard.expected.apps.core, [{ slug: "{repo}-release", when: "releases" }]);
  assert.deepEqual(standard.expected.secrets.core.find(secret => secret.name === "RELEASE_APP_PRIVATE_KEY"), { name: "RELEASE_APP_PRIVATE_KEY", when: "releases" });
  for (const label of standard.expected.labels) assert.equal(label.when, "releases", label.name);
  assert.ok(standard.expected.labels.length > 0);
  for (const id of ["tag-ruleset-enforced", "release-gate"]) assert.equal(standard.checks.find(check => check.id === id).when, "releases", id);
});

test("every other check in the standard still applies without releases", () => {
  const conditional = standard.checks.filter(check => check.when).map(check => check.id).sort();
  assert.deepEqual(conditional, ["release-gate", "tag-ruleset-enforced"]);
});

test("the docs describe the answer", () => {
  const skill = readFileSync(new URL("../skills/bootstrap/SKILL.md", import.meta.url), "utf8");
  assert.match(skill, /`releases`/);
  assert.match(skill, /content repositor/i);
  const core = readFileSync(join(realModulesDir, "core", "MODULE.md"), "utf8");
  assert.match(core, /`releases`/);
  assert.match(core, /core:1.*releases/is);
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.match(readme, /content repositor/i);
});
