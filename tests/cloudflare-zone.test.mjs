import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveModules } from "../skills/bootstrap/scripts/render.mjs";
import { run } from "../skills/bootstrap/scripts/coraxia-policy.mjs";
import { saveRun } from "../skills/bootstrap/scripts/state.mjs";
import { files, realModulesDir, renderReal } from "./helpers.mjs";
import { stubDeps } from "./helpers-secrets.mjs";

const zone = { zone_name: "example.test", apex_redirect: true };
const dest = renderReal(["cloudflare-zone"], zone);
const bare = renderReal(["cloudflare-zone"], { ...zone, apex_redirect: false });
const read = (dir, path) => readFileSync(join(dir, path), "utf8");
const tokensIn = dir => JSON.parse(read(dir, ".bootstrap/cloudflare/tokens.json"));
const infraFiles = dir => [...files(dir)].filter(file => /^infra\/[^/]+\.tf$/.test(file));
const allText = dir => [...files(dir)].filter(file => file !== ".gitignore").map(file => read(dir, file)).join("\n");

test("a render has the baseline, its workflows, token definitions and README, and no app files", () => {
  const rendered = [...files(dest)];
  for (const file of [
    "infra/main.tf", "infra/variables.tf", "infra/outputs.tf", "infra/dns.tf", "infra/security.tf", "infra/cache.tf", "infra/redirects.tf",
    ".bootstrap/vault/infra/README.md", ".bootstrap/cloudflare/tokens.json", ".github/workflows/infra.yml", ".github/workflows/bootstrap-state.yml",
    "scripts/bootstrap-state.mjs", "scripts/zone-preflight.mjs",
  ]) assert.ok(rendered.includes(file), file);
  for (const file of ["package.json", "wrangler.jsonc", "src/worker.js", "pnpm-workspace.yaml", "infra/dns-shared.tf", "infra/d1.tf", ".github/workflows/deploy.yml", ".github/workflows/preview.yml"]) {
    assert.ok(!rendered.includes(file), file);
  }
  assert.deepEqual(resolveModules(["cloudflare-zone"], realModulesDir).map(m => m.name), ["core", "cloudflare-tofu-base", "cloudflare-zone"]);
});

test("it can't be combined with the other Cloudflare stacks", () => {
  assert.throws(() => resolveModules(["cloudflare-zone", "cloudflare-opentofu"], realModulesDir), /Conflicting modules/);
  assert.throws(() => resolveModules(["cloudflare-zone", "cloudflare-identity"], realModulesDir), /Conflicting modules/);
});

test("it declares exactly the baseline: CAA, DNSSEC, three settings and the three rulesets, and no record, Worker or route", () => {
  const text = infraFiles(dest).map(file => read(dest, file)).join("\n");
  const resources = [...text.matchAll(/^resource "(\w+)" "(\w+)"/gm)].map(match => `${match[1]}.${match[2]}`).sort();
  assert.deepEqual(resources, [
    "cloudflare_dns_record.app_caa",
    "cloudflare_ruleset.app_cache_rules",
    "cloudflare_ruleset.app_redirects",
    "cloudflare_ruleset.security_headers",
    "cloudflare_zone_dnssec.app",
    "cloudflare_zone_setting.app_always_use_https",
    "cloudflare_zone_setting.app_hsts",
    "cloudflare_zone_setting.app_min_tls_version",
  ]);
  assert.match(read(dest, "infra/security.tf"), /resource "cloudflare_ruleset" "security_headers" \{[\s\S]*expression\s+= "true"/);
  assert.doesNotMatch(text, /cloudflare_workers|cloudflare_d1|cloudflare_dns_record" "app"|app_apex|app_www/);
});

test("without apex_redirect there is no redirect ruleset, and the README says so", () => {
  assert.ok(!existsSync(join(bare, "infra/redirects.tf")));
  assert.doesNotMatch(infraFiles(bare).map(file => read(bare, file)).join("\n"), /cloudflare_ruleset" "app_redirects|http_request_dynamic_redirect/);
  assert.match(read(bare, ".bootstrap/vault/infra/README.md"), /There is no redirect ruleset/);
  assert.doesNotMatch(read(dest, ".bootstrap/vault/infra/README.md"), /There is no redirect ruleset/);
  assert.match(read(dest, ".bootstrap/vault/infra/README.md"), /sends `www\.example\.test` to the\napex/);
});

test("the baseline's templates are the ones cloudflare-opentofu renders for a zone it owns, so the addresses match for an import", () => {
  const owner = renderReal(["cloudflare-opentofu"], { zone_name: "example.test", beta: false });
  for (const file of ["infra/main.tf", "infra/variables.tf", "infra/outputs.tf", "infra/security.tf", "infra/cache.tf", "infra/redirects.tf"]) {
    assert.equal(read(dest, file), read(owner, file), file);
  }
  const caa = text => text.slice(text.indexOf("locals {"));
  assert.equal(`${caa(read(dest, "infra/dns.tf"))}`.trimEnd(), caa(read(owner, "infra/dns.tf")).trimEnd());
});

test("the shared baseline templates have one copy, in cloudflare-tofu-base, and neither stack keeps its own", () => {
  const base = join(realModulesDir, "cloudflare-tofu-base", "templates", "zone");
  for (const file of ["main.tf", "variables.tf", "outputs.tf", "security.tf", "cache.tf", "redirects.tf"]) {
    assert.ok(existsSync(join(base, file)), file);
    assert.ok(!existsSync(join(realModulesDir, "cloudflare-opentofu", "templates", "infra", file)), `opentofu keeps ${file}`);
    assert.ok(!existsSync(join(realModulesDir, "cloudflare-zone", "templates", "infra", file)), `zone keeps ${file}`);
  }
});

test("the infra tokens are the zone permissions cloudflare-opentofu gives a stack that owns the zone, and nothing about Workers", () => {
  const owner = tokensIn(renderReal(["cloudflare-opentofu"], { zone_name: "example.test", beta: false }));
  for (const name of ["Infra plan", "Infra apply"]) {
    const mine = tokensIn(dest).find(token => token.token === name);
    assert.deepEqual(mine.permissions, owner.find(token => token.token === name).permissions, name);
    assert.equal(mine.zone, true);
    assert.equal(mine.workers, undefined);
  }
  assert.deepEqual(tokensIn(dest).map(token => token.token), ["Infra plan", "Infra apply"]);
  assert.doesNotMatch(JSON.stringify(tokensIn(dest)), /Workers (Scripts|Routes)|Individual Workers|D1|Access|Turnstile/);
});

test("the infra tokens can read what the plan check reads: rulesets, DNS records and DNSSEC", () => {
  const plan = tokensIn(dest).find(token => token.token === "Infra plan").permissions;
  for (const name of ["Zone WAF Read", "Transform Rules Read", "Cache Settings Read", "Dynamic URL Redirects Read", "DNS Read"]) assert.ok(plan.includes(name), name);
});

const normalise = names => names.map(name => name.replace(/\s*\(.*\)$/, "").replace(/\bEdit$/, "Write").replace(/^Single Redirect\b/, "Dynamic URL Redirects")).sort();

test("the README's credential table matches the token definitions", () => {
  const section = read(dest, ".bootstrap/vault/infra/README.md").split("### Cloudflare credentials")[1].split("###")[0];
  const rows = section.split("\n").filter(line => /^\| (Infra plan|Infra apply) \|/.test(line)).map(line => {
    const [, token, , permissions] = line.split("|").map(cell => cell.trim());
    return { token, permissions: normalise(permissions.replace(/(Account|Zone): /g, "").split(/[,.]\s*/).map(item => item.trim()).filter(Boolean)) };
  });
  assert.deepEqual(rows, tokensIn(dest).map(({ token, permissions }) => ({ token, permissions: normalise(permissions) })));
});

test("the README has the adoption recipe and the shared recovery and teardown steps, and no placeholder is left", () => {
  const readme = read(dest, ".bootstrap/vault/infra/README.md");
  assert.match(readme, /## Adopting an existing zone[\s\S]*import \{[\s\S]*removed \{[\s\S]*destroy = false[\s\S]*imports only/);
  assert.match(readme, /## Deleting resources[\s\S]*### R2 state credentials[\s\S]*### OpenTofu version/);
  assert.match(readme, /backend "s3"|bucket `sample-project-tfstate`/);
  assert.doesNotMatch(readme, /\{\{/);
  assert.match(read(dest, "infra/main.tf"), /backend "s3" \{\n\s+bucket\s+= "sample-project-tfstate"/);
});

test("the workflow gets its credential from Coraxia and checks the plan against the zone before applying", () => {
  const workflow = read(dest, ".github/workflows/infra.yml");
  assert.match(workflow, /oneloneraven\/coraxia\/\.github\/actions\/cloudflare-credential@[0-9a-f]{40} # v\d+\.\d+\.\d+/);
  const order = ["tofu plan ", "node ../scripts/zone-preflight.mjs", "tofu apply "].map(text => workflow.indexOf(text));
  assert.ok(order.every(index => index > 0) && order[0] < order[1] && order[1] < order[2], order.join());
  assert.doesNotMatch(workflow, /CLOUDFLARE_[A-Z_]*TOKEN/);
});

test("no Cloudflare credential or Worker detail leaks into any rendered file", () => {
  assert.doesNotMatch(allText(dest), /wrangler|Individual Workers Editor|workers\.dev|preview\.yml/);
});

test("the module registers its checks and docs: claude index lines, screening and a seven-section MODULE.md", () => {
  const [manifest] = resolveModules(["cloudflare-zone"], realModulesDir).slice(-1);
  assert.equal(manifest.claudeIndexLines.length, 2);
  assert.ok(manifest.screening.length > 0);
  const doc = readFileSync(join(realModulesDir, "cloudflare-zone", "MODULE.md"), "utf8");
  for (const heading of ["## 1. Depends on", "## 2. Interview questions", "## 3. Files", "## 4. GitHub configuration", "## 5. Manual steps", "## 6. Standards", "## 7. Smoke check"]) assert.ok(doc.includes(heading), heading);
});

test("coraxia-policy writes the zone stack's infra and plan entries, with a zone and no Worker", async () => {
  const dir = renderReal(["cloudflare-zone"], zone);
  saveRun(dir, { answers: { owner: "sample-owner", name: "Sample Project", slug: "sample-project", ...zone }, modules: ["core", "cloudflare-zone"] });
  const printed = [];
  const deps = Object.assign(stubDeps(), { print: line => printed.push(line) });
  assert.equal(await run([dir], deps), 0);
  const entries = JSON.parse(printed.join("\n"))["sample-owner/sample-project"];
  assert.deepEqual(Object.keys(entries).sort(), ["infra", "plan"]);
  assert.deepEqual(entries.infra.workflows.map(workflow => workflow.path), [".github/workflows/infra.yml", ".github/workflows/bootstrap-state.yml"]);
  assert.deepEqual(entries.plan.workflows.map(workflow => workflow.path), [".github/workflows/infra.yml"]);
  assert.doesNotMatch(JSON.stringify(entries), /com\.cloudflare\.edge\.worker|Individual Workers|worker-tag/);
  assert.ok(entries.infra.policies.some(policy => Object.keys(policy.resources).some(resource => resource.startsWith("com.cloudflare.api.account.zone."))));
  assert.ok(entries.plan.policies.some(policy => Object.keys(policy.resources).some(resource => resource.startsWith("com.cloudflare.api.account.zone."))));
});

test("coraxia-policy --resolve works for a stack with no Worker: it lists no scripts and scopes every group to the account or the zone", async () => {
  const dir = renderReal(["cloudflare-zone"], zone);
  saveRun(dir, { answers: { owner: "sample-owner", name: "Sample Project", slug: "sample-project", ...zone }, modules: ["core", "cloudflare-zone"] });
  const account = "a".repeat(32);
  const zoneId = "b".repeat(32);
  const zoneNames = /^(DNS|Zone |Cache Settings|Dynamic URL Redirects)/;
  const names = [...new Set(tokensIn(dir).flatMap(token => token.permissions))];
  const groups = names.map((name, index) => ({ id: `${index}`.padStart(32, "0"), name, scopes: [zoneNames.test(name) ? "com.cloudflare.api.account.zone" : "com.cloudflare.api.account"] }));
  const calls = [];
  const printed = [];
  const deps = Object.assign(stubDeps(), {
    print: line => printed.push(line),
    prompt: async () => "bootstrap-token",
    fetch: async (url, init) => {
      const path = new URL(url).pathname.replace("/client/v4", "");
      calls.push(`${init?.method ?? "GET"} ${path}`);
      const result = path.endsWith("/tokens/verify") ? { id: "self" } : path.endsWith("/permission_groups") ? groups : {};
      return { ok: true, status: 200, json: async () => ({ success: true, errors: [], result }) };
    },
  });
  assert.equal(await run([dir, "--resolve", "--account-id", account, "--zone-id", zoneId], deps), 0);
  assert.ok(!calls.some(call => call.includes("/workers/scripts")), calls.join("\n"));
  assert.ok(calls.some(call => call.startsWith("DELETE ")), "the one-off token is deleted");
  assert.doesNotMatch(printed.join("\n"), /PLACEHOLDER/);
});
