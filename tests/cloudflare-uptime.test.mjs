import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { files, renderReal } from "./helpers.mjs";

const base = { zone_name: "example.test", beta: true, admin: false, turnstile: false };
const owned = renderReal(["cloudflare-opentofu"], { ...base, uptime: true });
const shared = renderReal(["cloudflare-opentofu"], { ...base, uptime: true, zone_shared: true, app_subdomain: "app" });
const without = renderReal(["cloudflare-opentofu"], { ...base, uptime: false });
const read = (dir, path) => readFileSync(join(dir, path), "utf8");

test("with uptime, one monitor checks the production host's health endpoint for ok:true", () => {
  const tf = read(owned, "infra/uptime.tf");
  assert.match(tf, /resource "betteruptime_monitor" "app" \{/);
  assert.match(tf, /url\s+= "https:\/\/example\.test\/api\/health"/);
  assert.match(tf, /monitor_type\s+= "keyword"/);
  assert.match(tf, /required_keyword\s+= "\\"ok\\":true"/);
  assert.equal([...tf.matchAll(/resource "betteruptime_monitor"/g)].length, 1);
  // Better Stack's free plan refuses these with a 422, which fails the apply.
  assert.doesNotMatch(tf, /ssl_expiration|push\s+=/);
  // Omitting it would turn email back on: the service sends it by default.
  assert.match(tf, /^ {2}email\s+= false$/m);
  assert.match(read(shared, "infra/uptime.tf"), /url\s+= "https:\/\/app\.example\.test\/api\/health"/);
});

test("with uptime, the token is a sensitive variable from a repository secret, never committed", () => {
  const tf = read(owned, "infra/uptime.tf");
  assert.match(tf, /variable "betterstack_api_token" \{[^}]*sensitive\s+= true/s);
  assert.match(tf, /api_token = var\.betterstack_api_token/);
  assert.match(read(owned, ".github/workflows/infra.yml"), /^ {6}TF_VAR_betterstack_api_token: \$\{\{ secrets\.BETTERSTACK_API_TOKEN \}\}$/m);
  assert.doesNotMatch(read(owned, "infra/terraform.tfvars.example"), /betterstack/i);
});

test("with uptime, the provider is required in the terraform block and the monitor id is an output", () => {
  assert.match(read(owned, "infra/main.tf"), /betteruptime = \{\n\s+source\s+= "BetterStackHQ\/better-uptime"/);
  assert.match(read(owned, "infra/uptime.tf"), /output "uptime_monitor_id"/);
});

test("without uptime, nothing about Better Stack is rendered", () => {
  assert.ok(![...files(without)].includes("infra/uptime.tf"));
  for (const path of ["infra/main.tf", ".github/workflows/infra.yml"]) assert.doesNotMatch(read(without, path), /betteruptime|betterstack/i, path);
});
