import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brokenLinks, files, realModulesDir, renderReal } from "./helpers.mjs";
import { resolveModules } from "../skills/bootstrap/scripts/render.mjs";

const BOTH = ["cloudflare-identity", "cloudflare-opentofu"];
const every = { zone_name: "example.test", beta: true, admin: true, admin_subdomain: "admin", turnstile: true, d1: true };
const bare = { zone_name: "example.test", beta: false, admin: false, turnstile: false, d1: false };
const combos = {
  "an owned zone with every option": { ...every, zone_shared: false },
  "an owned zone with none": { ...bare, zone_shared: false },
  "a shared zone, on a subdomain": { ...every, zone_shared: true, serves_apex: false, app_subdomain: "app" },
  "a shared zone, at the apex": { ...bare, zone_shared: true, serves_apex: true },
};
const renders = Object.fromEntries(Object.entries(combos).map(([name, answers]) => [name, renderReal(BOTH, answers)]));
const identityAlone = renderReal(["cloudflare-identity"]);
const opentofuAlone = (answers = combos["an owned zone with every option"]) => renderReal(["cloudflare-opentofu"], answers);

const read = (dir, path) => readFileSync(join(dir, path), "utf8");
const blocks = (text, kind) => [...text.matchAll(new RegExp(`^${kind} "([^"]+)"`, "gm"))].map(match => match[1]);
const tf = dir => [...files(join(dir, "infra"))].filter(file => file.endsWith(".tf")).map(file => read(dir, join("infra", file))).join("\n");
const duplicates = list => list.filter((item, index) => list.indexOf(item) !== index);
const tokens = dir => JSON.parse(read(dir, ".bootstrap/cloudflare/tokens.json"));
const tokenNamed = (dir, name) => tokens(dir).find(token => token.token === name);

test("the two modules resolve together, in either order", () => {
  assert.deepEqual(resolveModules(BOTH, realModulesDir).map(m => m.name).sort(), ["cloudflare-identity", "cloudflare-opentofu", "cloudflare-tofu-base", "core", "js-toolchain", "web-app"]);
  assert.deepEqual(
    resolveModules([...BOTH].reverse(), realModulesDir).map(m => m.name).sort(),
    resolveModules(BOTH, realModulesDir).map(m => m.name).sort(),
  );
});

test("it still can't be combined with the zone stack", () => {
  assert.throws(() => resolveModules(["cloudflare-identity", "cloudflare-zone"], realModulesDir), /Conflicting modules/);
});

test("the infrastructure files don't depend on the order the modules are listed in", () => {
  const forwards = renders["an owned zone with every option"];
  const backwards = renderReal([...BOTH].reverse(), combos["an owned zone with every option"]);
  assert.deepEqual([...files(backwards)].sort(), [...files(forwards)].sort());
  const shared = [...files(forwards)].filter(file => /^infra\/|^\.bootstrap\/(cloudflare|vault\/infra)\/|^\.github\/workflows\//.test(file));
  assert.ok(shared.length > 10);
  for (const file of shared) assert.equal(read(backwards, file), read(forwards, file), file);
});

for (const [name, dir] of Object.entries(renders)) {
  test(`${name}: both stacks' files are there once`, () => {
    const rendered = [...files(dir)];
    for (const file of [
      "infra/main.tf", "infra/variables.tf", "infra/outputs.tf", "infra/identity.tf", "infra/apps.tf", "infra/widgets.tf", "infra/terraform.tfvars.json",
      "infra/terraform.tfvars.example", combos[name].zone_shared ? "infra/dns-shared.tf" : "infra/dns.tf",
      ".bootstrap/vault/infra/README.md", ".bootstrap/cloudflare/tokens.json", ".github/workflows/infra.yml", ".github/workflows/rotate-turnstile-secret.yml",
      ".github/workflows/bootstrap-state.yml", "wrangler.jsonc", "scripts/zone-preflight.mjs",
    ]) assert.ok(rendered.includes(file), file);
    assert.equal(rendered.length, new Set(rendered).size);
  });

  test(`${name}: one terraform, provider and backend block, and no variable, output, resource or data block twice`, () => {
    const all = tf(dir);
    assert.equal((all.match(/^terraform \{/gm) ?? []).length, 1);
    assert.equal(blocks(all, "provider").length, 1);
    assert.equal((all.match(/^\s+backend "s3" \{/gm) ?? []).length, 1);
    assert.deepEqual(duplicates(blocks(all, "variable")), []);
    assert.deepEqual(duplicates(blocks(all, "output")), []);
    assert.deepEqual(duplicates(blocks(all, "data")), []);
    const resources = [...all.matchAll(/^resource "([^"]+)" "([^"]+)"/gm)].map(match => `${match[1]}.${match[2]}`);
    assert.deepEqual(duplicates(resources), []);
    assert.match(read(dir, "infra/main.tf"), /backend "s3" \{\n\s+bucket\s+= "sample-project-tfstate"/);
  });

  test(`${name}: the variables and outputs are the union of both stacks'`, () => {
    const variables = blocks(read(dir, "infra/variables.tf"), "variable");
    const outputs = blocks(tf(dir), "output");
    const alone = [...blocks(read(identityAlone, "infra/variables.tf"), "variable"), ...blocks(read(opentofuAlone(), "infra/variables.tf"), "variable")];
    assert.deepEqual([...variables].sort(), [...new Set(alone)].sort());
    for (const output of blocks(read(identityAlone, "infra/outputs.tf"), "output")) assert.ok(outputs.includes(output), output);
    for (const variable of ["cloudflare_account_id", "owner_email", "login_method_id", "apps", "widgets", "app_zone_name"]) assert.ok(variables.includes(variable), variable);
    assert.equal(outputs.includes("app_dnssec_ds_record"), !combos[name].zone_shared);
    assert.match(read(dir, "infra/variables.tf"), /default\s+= "example\.test"/);
  });

  test(`${name}: each token carries the union of both stacks' permissions, with none twice`, () => {
    const merged = tokens(dir);
    assert.deepEqual(duplicates(merged.map(token => token.token)), []);
    for (const token of merged) assert.deepEqual(duplicates(token.permissions), [], token.token);
    const app = tokens(opentofuAlone(combos[name]));
    const identity = tokens(identityAlone);
    for (const source of [...app, ...identity]) {
      const token = merged.find(candidate => candidate.token === source.token);
      assert.ok(token, source.token);
      for (const permission of source.permissions) assert.ok(token.permissions.includes(permission), `${source.token}: ${permission}`);
      for (const key of ["zone", "workers"]) if (source[key]) assert.deepEqual(token[key], source[key], `${source.token}.${key}`);
    }
    assert.deepEqual(merged.map(token => token.token).sort(), [...new Set([...app, ...identity].map(token => token.token))].sort());
    assert.ok(tokenNamed(dir, "Infra apply").permissions.includes("Turnstile Sites Write"));
    assert.ok(tokenNamed(dir, "Infra plan").permissions.includes("DNS Read"));
  });

  test(`${name}: one infra workflow with both stacks' variables, and the zone preflight`, () => {
    const workflow = read(dir, ".github/workflows/infra.yml");
    assert.equal(workflow.match(/^\s+TF_VAR_/gm).length, 3);
    for (const variable of ["cloudflare_account_id", "owner_email", "login_method_id"]) assert.equal((workflow.match(new RegExp(`TF_VAR_${variable}:`, "g")) ?? []).length, 1, variable);
    assert.match(workflow, /TF_VAR_owner_email: \$\{\{ secrets\.OWNER_EMAIL \}\}/);
    assert.match(workflow, /TF_VAR_login_method_id: \$\{\{ vars\.ACCESS_LOGIN_METHOD_ID \}\}/);
    assert.match(workflow, /- name: Check the plan against the zone\n\s+run: \|\n\s+tofu show -json tfplan/);
    assert.equal((workflow.match(/^name: Infra$/gm) ?? []).length, 1);
  });

  test(`${name}: one infra README covers the identity stack and the app, with no placeholder left`, () => {
    const readme = read(dir, ".bootstrap/vault/infra/README.md");
    assert.doesNotMatch(readme, /\{\{/);
    assert.equal((readme.match(/^# Infrastructure$/gm) ?? []).length, 1);
    const headings = [...readme.matchAll(/^#{2,3} (.+)$/gm)].map(match => match[1]);
    assert.deepEqual(duplicates(headings), []);
    for (const heading of ["What the identity stack manages", "Adding a project's admin section", "Adding a widget", "Rotating a widget's secret", "Account guidance", "Cloudflare credentials", "Disaster recovery", "Teardown", "Deleting resources", "Worker secrets"]) {
      assert.ok(headings.includes(heading), heading);
    }
    assert.match(readme, /`rotate-turnstile-secret\.yml`/);
    assert.match(readme, /`deploy\.yml`/);
    assert.match(readme, /Access: Apps Read/);
    assert.match(readme, /Zone: DNS Read/);
    assert.match(readme, /`ACCESS_LOGIN_METHOD_ID`/);
    assert.match(readme, /is_ui_read_only/);
  });

  test(`${name}: no link is broken and nothing is unresolved`, () => {
    assert.deepEqual(brokenLinks(dir), []);
    for (const file of files(dir)) {
      if (/\.(png|ico|jpg|jpeg|gif|webp|woff2?|zip|pem|jar)$/i.test(file)) continue;
      assert.doesNotMatch(read(dir, file), /(?<!\$)\{\{\s*[a-z0-9_]+\s*\}\}/, file);
    }
  });
}

test("the identity stack's own app list and the app's example variables sit side by side", () => {
  const dir = renders["an owned zone with every option"];
  assert.deepEqual(JSON.parse(read(dir, "infra/terraform.tfvars.json")), { apps: {}, widgets: {} });
  assert.match(read(dir, "infra/terraform.tfvars.example"), /cloudflare_account_id/);
});

test("the stacks' shared fragments match the files the single stacks ship", () => {
  const templates = join(realModulesDir, "cloudflare-tofu-base", "templates");
  const fragment = name => readFileSync(join(templates, "fragments", name), "utf8");
  const zone = name => readFileSync(join(templates, "zone", name), "utf8");
  assert.equal(fragment("app-zone-variable.tf"), `\n${zone("variables.tf").slice(zone("variables.tf").indexOf('variable "app_zone_name"'))}`);
  assert.equal(fragment("app-dnssec-output.tf"), `\n${zone("outputs.tf")}`);
});

const tofu = spawnSync("tofu", ["version"], { encoding: "utf8" });
const skipTofu = tofu.status === 0 ? false : "tofu isn't installed";
const pluginCache = mkdtempSync(join(tmpdir(), "tofu-plugins-"));
after(() => rmSync(pluginCache, { recursive: true, force: true }));

for (const [name, dir] of Object.entries(renders)) {
  test(`${name}: tofu init and validate pass on the combined render`, { skip: skipTofu, timeout: 240000 }, () => {
    const scratch = mkdtempSync(join(tmpdir(), "tofu-"));
    try {
      cpSync(join(dir, "infra"), join(scratch, "infra"), { recursive: true });
      const run = (...args) => spawnSync("tofu", [`-chdir=${join(scratch, "infra")}`, ...args], { encoding: "utf8", env: { ...process.env, TF_IN_AUTOMATION: "1", TF_PLUGIN_CACHE_DIR: pluginCache } });
      const init = run("init", "-backend=false", "-input=false");
      assert.equal(init.status, 0, init.stdout + init.stderr);
      const validate = run("validate", "-no-color");
      assert.equal(validate.status, 0, validate.stdout + validate.stderr);
      assert.match(validate.stdout, /Success! The configuration is valid\./);
      const format = run("fmt", "-check", "-recursive");
      assert.equal(format.status, 0, `${format.stdout}${format.stderr}`);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
}

test("single-module renders carry nothing of the other module", () => {
  const identity = [...files(identityAlone)].join("\n");
  assert.doesNotMatch(identity, /dns|d1|wrangler|zone-preflight/);
  assert.ok(!existsSync(join(identityAlone, "scripts", "zone-preflight.mjs")));
  const app = opentofuAlone();
  assert.doesNotMatch(read(app, ".github/workflows/infra.yml"), /OWNER_EMAIL|ACCESS_LOGIN_METHOD_ID/);
  assert.doesNotMatch(read(app, ".bootstrap/cloudflare/tokens.json"), /Access:|Turnstile/);
  assert.ok(!existsSync(join(app, "infra", "identity.tf")));
});
