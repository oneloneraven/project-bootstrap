import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { generateStandard } from "../skills/bootstrap/scripts/standard.mjs";
import { files, realModulesDir, renderReal } from "./helpers.mjs";

const core = renderReal([]);
const coreDoc = readFileSync(join(realModulesDir, "core", "MODULE.md"), "utf8");
const standard = generateStandard();
const rendered = () => readFileSync(join(core, ".bootstrap", "github", "ruleset-tags.json"), "utf8");
const payload = id => JSON.parse(rendered().replace("@@RELEASE_APP_ID@@", String(id)));

test("every project gets a payload for a ruleset on v* tags that restricts creation, update and deletion", () => {
  assert.ok([...files(core)].includes(".bootstrap/github/ruleset-tags.json"));
  const ruleset = payload(1234);
  assert.equal(ruleset.name, "release-tag-protection");
  assert.equal(ruleset.target, "tag");
  assert.equal(ruleset.enforcement, "active");
  assert.deepEqual(ruleset.conditions, { ref_name: { include: ["refs/tags/v*"], exclude: [] } });
  assert.deepEqual(ruleset.rules.map(rule => rule.type).sort(), ["creation", "deletion", "update"]);
});

test("only the release App and the repository admin role can bypass it", () => {
  const { bypass_actors: actors } = payload(1234);
  assert.deepEqual(actors, [
    { actor_id: 1234, actor_type: "Integration", bypass_mode: "always" },
    { actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" },
  ]);
});

test("the App's id is a token the setup fills in, with no default, and the docs say how and why", () => {
  assert.equal(rendered().match(/@@RELEASE_APP_ID@@/g).length, 1);
  assert.throws(() => JSON.parse(rendered()));
  assert.match(coreDoc, /\*\*Then protect release tags\.\*\*/);
  assert.match(coreDoc, /"App id" field of the `release App` item in\s+Pass/);
  assert.match(coreDoc, /There is no default: ask the\s+user for it/);
  assert.match(coreDoc, /sed -i 's\/@@RELEASE_APP_ID@@\/<App id>\/' \.bootstrap\/github\/ruleset-tags\.json/);
  assert.match(coreDoc, /gh api -X POST repos\/\$R\/rulesets --input \.bootstrap\/github\/ruleset-tags\.json/);
  assert.match(coreDoc, /https:\/\/docs\.github\.com\/en\/rest\/repos\/rules#create-a-repository-ruleset/);
  assert.match(coreDoc, /A `v\*` tag has to mean a\s+merged commit: beta deploys from release tags with no approval/);
  assert.match(coreDoc, /approval page for production shows the tag/);
  assert.match(coreDoc, /Skip this when the repository's ruleset was\s+skipped/);
});

test("the standard checks that the tag ruleset is enforced, and expects the same rules as the payload", () => {
  const check = standard.checks.find(item => item.id === "tag-ruleset-enforced");
  assert.equal(check.group, "security");
  assert.equal(check.kind, "tag-ruleset-enforced");
  assert.equal(check.ruleset, "release-tag-protection");
  assert.deepEqual(check.notExpected, { visibility: "private", plans: ["free"] });
  const expected = standard.expected.tagRuleset;
  assert.equal(expected.target, "tag");
  assert.deepEqual(expected.rules.map(rule => rule.type).sort(), ["creation", "deletion", "update"]);
  assert.deepEqual(expected.conditions.ref_name.include, ["refs/tags/v*"]);
  assert.deepEqual(expected.bypass_actors, [
    { actor_type: "Integration", bypass_mode: "always" },
    { actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" },
  ]);
  assert.equal(standard.checks.filter(item => item.kind === "ruleset-enforced").length, 1);
});
