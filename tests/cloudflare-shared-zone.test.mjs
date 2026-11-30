import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { files, realModulesDir, renderReal } from "./helpers.mjs";
import { saveAnswers } from "../skills/bootstrap/scripts/state.mjs";

const shared = { zone_name: "example.test", zone_shared: true, app_subdomain: "watch-api", beta: false, admin: true, admin_subdomain: "watch", turnstile: false, d1: true };
const dir = renderReal(["cloudflare-opentofu"], shared);
const read = (root, path) => readFileSync(join(root, path), "utf8");
const jsonc = text => JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));
const patterns = config => Object.values(config.env).flatMap(env => (env.routes ?? []).map(route => route.pattern));
const ZONE_WIDE = /Zone Settings|Zone WAF|Cache Settings|Redirect|DNSSEC|Transform Rules/;

test("shared zone: no zone-wide resource is rendered", () => {
  for (const path of ["infra/security.tf", "infra/cache.tf", "infra/redirects.tf", "infra/dns.tf"]) assert.ok(!existsSync(join(dir, path)), path);
  for (const path of [...files(dir)].filter(file => /^infra\/[^/]+\.tf$/.test(file))) {
    assert.doesNotMatch(read(dir, path), /cloudflare_zone_setting|cloudflare_zone_dnssec|cloudflare_ruleset|"CAA"/, path);
  }
});

test("shared zone: the app and admin records are subdomains", () => {
  assert.match(read(dir, "infra/dns-shared.tf"), /resource "cloudflare_dns_record" "app" \{[^}]*name\s+= "watch-api\.\$\{var\.app_zone_name\}"/);
  assert.match(read(dir, "infra/dns-admin.tf"), /name\s+= "watch\.\$\{var\.app_zone_name\}"/);
});

test("shared zone: the Worker routes use the app host", () => {
  const routes = patterns(jsonc(read(dir, "wrangler.jsonc")));
  assert.deepEqual(routes, ["watch-api.example.test/*", "watch.example.test/*"]);
});

test("shared zone: the infra tokens hold DNS but no zone settings, WAF, cache, redirect or DNSSEC permissions", () => {
  const tokens = JSON.parse(read(dir, ".bootstrap/cloudflare/tokens.json"));
  const token = name => tokens.find(item => item.token === name).permissions;
  assert.ok(token("Infra plan").includes("DNS Read"));
  assert.ok(token("Infra apply").includes("DNS Write"));
  for (const item of tokens) assert.deepEqual(item.permissions.filter(permission => ZONE_WIDE.test(permission)), [], item.token);
  const readme = read(dir, ".bootstrap/vault/infra/README.md");
  for (const name of ["Infra plan", "Infra apply"]) {
    assert.doesNotMatch(readme.split("\n").find(line => line.startsWith(`| ${name} |`)), ZONE_WIDE, name);
  }
});

test("shared zone: the README leaves the zone's settings to the stack that owns it", () => {
  const readme = read(dir, ".bootstrap/vault/infra/README.md");
  assert.match(readme, /belong to the stack that manages it/);
  assert.doesNotMatch(readme, /DNSSEC|CAA|`www` redirect|dig \+short DS/);
});

test("shared zone with a beta: the beta host is a sibling of the app host", () => {
  const beta = renderReal(["cloudflare-opentofu"], { ...shared, beta: true });
  assert.deepEqual(patterns(jsonc(read(beta, "wrangler.jsonc"))), ["watch-api.example.test/*", "watch.example.test/*", "watch-api-beta.example.test/*"]);
  assert.match(read(beta, "infra/dns-beta.tf"), /name\s+= "watch-api-beta\.\$\{var\.app_zone_name\}"/);
});

test("unshared zone renders as before", () => {
  const unshared = renderReal(["cloudflare-opentofu"], { ...shared, zone_shared: false, beta: true });
  for (const path of ["infra/security.tf", "infra/cache.tf", "infra/redirects.tf", "infra/dns.tf", "infra/outputs.tf"]) assert.ok(existsSync(join(unshared, path)), path);
  assert.ok(!existsSync(join(unshared, "infra/dns-shared.tf")));
  assert.deepEqual(patterns(jsonc(read(unshared, "wrangler.jsonc"))), ["example.test/*", "watch.example.test/*", "beta.example.test/*"]);
  assert.match(read(unshared, "infra/dns-beta.tf"), /name\s+= "beta\.\$\{var\.app_zone_name\}"/);
  const tokens = JSON.parse(read(unshared, ".bootstrap/cloudflare/tokens.json"));
  assert.ok(tokens.find(item => item.token === "Infra apply").permissions.includes("Zone Settings Write"));
});

test("shared zone: the record has the flag", () => {
  const project = mkdtempSync(join(tmpdir(), "shared-zone-"));
  const base = JSON.parse(readFileSync(new URL("./fixtures/answers-core.json", import.meta.url), "utf8"));
  saveAnswers(project, { ...base, ...shared }, ["cloudflare-opentofu"], realModulesDir);
  assert.equal(JSON.parse(read(project, ".bootstrap/record.json")).flags.zone_shared, true);
});

const apex = { ...shared, serves_apex: true, app_subdomain: undefined, admin: false, d1: false };
const apexDir = renderReal(["cloudflare-opentofu"], apex);

test("serves_apex: the app's host is the apex and the zone's baseline stays out", () => {
  for (const path of ["infra/security.tf", "infra/cache.tf", "infra/redirects.tf", "infra/dns.tf", "infra/outputs.tf"]) assert.ok(!existsSync(join(apexDir, path)), path);
  for (const path of [...files(apexDir)].filter(file => /^infra\/[^/]+\.tf$/.test(file))) {
    assert.doesNotMatch(read(apexDir, path), /cloudflare_zone_setting|cloudflare_zone_dnssec|cloudflare_ruleset|"CAA"|app_subdomain/, path);
  }
  assert.deepEqual(patterns(jsonc(read(apexDir, "wrangler.jsonc"))), ["example.test/*"]);
});

test("serves_apex: the apex and www records are declared under the names the unshared zone uses", () => {
  const dns = read(apexDir, "infra/dns-shared.tf");
  assert.match(dns, /resource "cloudflare_dns_record" "app_apex" \{[^}]*name\s+= var\.app_zone_name\n/);
  assert.match(dns, /resource "cloudflare_dns_record" "app_www" \{[^}]*name\s+= "www\.\$\{var\.app_zone_name\}"[^}]*type\s+= "CNAME"/);
  const unshared = renderReal(["cloudflare-opentofu"], { ...apex, zone_shared: false });
  const own = read(unshared, "infra/dns.tf");
  for (const name of ["app_apex", "app_www"]) {
    const block = text => text.slice(text.indexOf(`resource "cloudflare_dns_record" "${name}"`)).split("\n}\n")[0];
    assert.equal(block(dns), block(own), name);
  }
});

test("serves_apex with a beta: the beta host is beta.<zone>, with its record", () => {
  const beta = renderReal(["cloudflare-opentofu"], { ...apex, beta: true });
  assert.deepEqual(patterns(jsonc(read(beta, "wrangler.jsonc"))), ["example.test/*", "beta.example.test/*"]);
  assert.match(read(beta, "infra/dns-beta.tf"), /name\s+= "beta\.\$\{var\.app_zone_name\}"/);
});

test("serves_apex: the infra tokens hold DNS only and the README says the redirect lives in the baseline stack", () => {
  const tokens = JSON.parse(read(apexDir, ".bootstrap/cloudflare/tokens.json"));
  for (const item of tokens) assert.deepEqual(item.permissions.filter(permission => ZONE_WIDE.test(permission)), [], item.token);
  const readme = read(apexDir, ".bootstrap/vault/infra/README.md");
  assert.match(readme, /`www` redirect/);
  assert.match(readme, /belong to the stack that manages it/);
  assert.doesNotMatch(readme, /dig \+short DS/);
});

test("serves_apex: admin and the answer file work beside it", () => {
  const withAdmin = renderReal(["cloudflare-opentofu"], { ...apex, admin: true, admin_subdomain: "admin" });
  assert.deepEqual(patterns(jsonc(read(withAdmin, "wrangler.jsonc"))), ["example.test/*", "admin.example.test/*"]);
});

for (const zone_shared of [true, false]) {
  test(`serves_apex false renders exactly as an answer file without it (zone_shared ${zone_shared})`, () => {
    const answers = { zone_name: "example.test", zone_shared, ...(zone_shared && { app_subdomain: "watch-api" }), beta: true, admin: true, admin_subdomain: "watch", turnstile: true, d1: true };
    const without = renderReal(["cloudflare-opentofu"], answers);
    const withFalse = renderReal(["cloudflare-opentofu"], { ...answers, serves_apex: false });
    assert.deepEqual([...files(withFalse)].sort(), [...files(without)].sort());
    for (const path of files(without)) assert.equal(read(withFalse, path), read(without, path), path);
  });
}

test("serves_apex true without zone_shared changes nothing: the app owns the zone either way", () => {
  const answers = { zone_name: "example.test", beta: true };
  const without = renderReal(["cloudflare-opentofu"], answers);
  const ignored = renderReal(["cloudflare-opentofu"], { ...answers, serves_apex: true });
  for (const path of files(without)) assert.equal(read(ignored, path), read(without, path), path);
});

const answersFor = extra => ({ ...JSON.parse(readFileSync(new URL("./fixtures/answers-core.json", import.meta.url), "utf8")), zone_name: "example.test", beta: false, admin: false, turnstile: false, d1: false, ...extra });
const save = extra => saveAnswers(mkdtempSync(join(tmpdir(), "serves-apex-")), answersFor(extra), ["cloudflare-opentofu"], realModulesDir);

test("the interview takes serves_apex only on a shared zone, defaults it to no and drops app_subdomain when yes", () => {
  assert.doesNotThrow(() => save({ zone_shared: true, serves_apex: true }));
  assert.doesNotThrow(() => save({ zone_shared: true, serves_apex: false, app_subdomain: "watch" }));
  assert.doesNotThrow(() => save({ zone_shared: true, app_subdomain: "watch" }));
  assert.doesNotThrow(() => save({ zone_shared: false }));
  assert.throws(() => save({ zone_shared: true }), /app_subdomain is required/);
  assert.throws(() => save({ zone_shared: true, serves_apex: false }), /app_subdomain is required/);
  assert.throws(() => save({ zone_shared: true, serves_apex: "yes" }), /serves_apex must be true or false/);
});

test("the adoption recipe the preflight points to is in the README of a stack that owns its zone's baseline, and only there", () => {
  const owned = read(renderReal(["cloudflare-opentofu"], { ...shared, zone_shared: false }), ".bootstrap/vault/infra/README.md");
  assert.match(owned, /## Adopting an existing zone[\s\S]*import \{[\s\S]*removed \{[\s\S]*destroy = false/);
  for (const tenant of [dir, apexDir]) assert.doesNotMatch(read(tenant, ".bootstrap/vault/infra/README.md"), /Adopting an existing zone/);
});
