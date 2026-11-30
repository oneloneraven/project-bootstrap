import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { files, renderReal } from "./helpers.mjs";
import { baselineCreates, cloudflareZone, describeConflicts, findConflicts, run } from "../skills/bootstrap/modules/cloudflare-tofu-base/templates/scripts/zone-preflight.mjs";

const ZONE = "z".repeat(32);

const change = (address, type, after, actions = ["create"], extra = {}) => ({ address, type, change: { actions, after, ...extra } });
const ruleset = (name, phase) => change(`cloudflare_ruleset.${name}`, "cloudflare_ruleset", { zone_id: ZONE, kind: "zone", phase });
const caa = (name, id) => change(`cloudflare_dns_record.app_caa["${name}"]`, "cloudflare_dns_record", { zone_id: ZONE, type: "CAA", name: "example.test" }, ["create"], id ? { importing: { id } } : {});
const dnssec = () => change("cloudflare_zone_dnssec.app", "cloudflare_zone_dnssec", { zone_id: ZONE, status: "active" });
const state = (...records) => ({ values: { root_module: { resources: records.map(id => ({ type: "cloudflare_dns_record", values: { id, type: "CAA" } })) } } });
const plan = (changes, prior) => ({ resource_changes: changes, ...(prior && { prior_state: prior }) });

const zone = ({ rulesets = [], caaRecords = [], status = "disabled" } = {}) => {
  const calls = [];
  return {
    calls,
    rulesets: async () => (calls.push("rulesets"), rulesets),
    caaRecords: async () => (calls.push("caa"), caaRecords),
    dnssecStatus: async () => (calls.push("dnssec"), status),
  };
};

test("a plan with no baseline creates never reads the zone", async () => {
  const reader = zone();
  const updates = plan([change("cloudflare_ruleset.security_headers", "cloudflare_ruleset", { zone_id: ZONE, kind: "zone", phase: "http_response_headers_transform" }, ["update"]), change("cloudflare_dns_record.app", "cloudflare_dns_record", { zone_id: ZONE, type: "A" })]);
  assert.deepEqual(await findConflicts(updates, reader), []);
  assert.deepEqual(reader.calls, []);
});

test("creating a zone ruleset for a phase the zone already has is a conflict", async () => {
  const reader = zone({ rulesets: [{ kind: "zone", phase: "http_response_headers_transform" }, { kind: "managed", phase: "http_request_firewall_managed" }] });
  const conflicts = await findConflicts(plan([ruleset("security_headers", "http_response_headers_transform"), ruleset("app_cache_rules", "http_request_cache_settings")]), reader);
  assert.deepEqual(conflicts.map(item => item.address), ["cloudflare_ruleset.security_headers"]);
  assert.match(conflicts[0].reason, /http_response_headers_transform/);
});

test("a managed or root ruleset in the same phase is not a conflict", async () => {
  const reader = zone({ rulesets: [{ kind: "managed", phase: "http_request_cache_settings" }, { kind: "root", phase: "http_request_cache_settings" }] });
  assert.deepEqual(await findConflicts(plan([ruleset("app_cache_rules", "http_request_cache_settings")]), reader), []);
});

test("a ruleset that isn't zone kind is ignored", async () => {
  const reader = zone({ rulesets: [{ kind: "zone", phase: "http_request_dynamic_redirect" }] });
  const custom = change("cloudflare_ruleset.other", "cloudflare_ruleset", { zone_id: ZONE, kind: "custom", phase: "http_request_dynamic_redirect" });
  assert.deepEqual(await findConflicts(plan([custom]), reader), []);
});

test("an imported ruleset or a replaced one is not a create", async () => {
  const reader = zone({ rulesets: [{ kind: "zone", phase: "http_response_headers_transform" }] });
  const imported = change("cloudflare_ruleset.security_headers", "cloudflare_ruleset", { zone_id: ZONE, kind: "zone", phase: "http_response_headers_transform" }, ["no-op"], { importing: { id: "x" } });
  const replaced = change("cloudflare_ruleset.app_cache_rules", "cloudflare_ruleset", { zone_id: ZONE, kind: "zone", phase: "http_response_headers_transform" }, ["delete", "create"]);
  assert.deepEqual(await findConflicts(plan([imported, replaced]), reader), []);
  assert.deepEqual(reader.calls, []);
});

test("CAA records the zone has and this stack doesn't manage are a conflict, one per created record", async () => {
  const reader = zone({ caaRecords: [{ id: "r1" }, { id: "r2" }] });
  const conflicts = await findConflicts(plan([caa("issue-a"), caa("issue-b")]), reader);
  assert.equal(conflicts.length, 2);
  assert.match(conflicts[0].reason, /already has 2 CAA records/);
  assert.deepEqual(reader.calls, ["caa"]);
});

test("adding one CAA record next to the ones the stack already manages is not a conflict", async () => {
  const reader = zone({ caaRecords: [{ id: "r1" }, { id: "r2" }] });
  assert.deepEqual(await findConflicts(plan([caa("issue-new")], state("r1", "r2")), reader), []);
});

test("CAA records being imported count as managed", async () => {
  const reader = zone({ caaRecords: [{ id: "r1" }, { id: "r2" }] });
  const imports = [caa("issue-a", `${ZONE}/r1`), caa("issue-b", `${ZONE}/r2`)].map(item => ({ ...item, change: { ...item.change, actions: ["no-op"] } }));
  assert.deepEqual(await findConflicts(plan([...imports, caa("issue-c")]), reader), []);
});

test("a CAA create on a zone with no CAA records is fine", async () => {
  assert.deepEqual(await findConflicts(plan([caa("issue-a")]), zone()), []);
});

test("DNSSEC already active or pending is a conflict, disabled is not", async () => {
  for (const status of ["active", "pending"]) {
    const conflicts = await findConflicts(plan([dnssec()]), zone({ status }));
    assert.deepEqual(conflicts.map(item => item.address), ["cloudflare_zone_dnssec.app"], status);
  }
  assert.deepEqual(await findConflicts(plan([dnssec()]), zone({ status: "disabled" })), []);
});

test("every conflict is named and the message points to the adoption recipe", async () => {
  const reader = zone({ rulesets: [{ kind: "zone", phase: "http_request_cache_settings" }], caaRecords: [{ id: "r1" }], status: "active" });
  const conflicts = await findConflicts(plan([ruleset("app_cache_rules", "http_request_cache_settings"), caa("issue-a"), dnssec()]), reader);
  const message = describeConflicts(conflicts);
  for (const address of ["cloudflare_ruleset.app_cache_rules", 'cloudflare_dns_record.app_caa["issue-a"]', "cloudflare_zone_dnssec.app"]) assert.match(message, new RegExp(address.replace(/[[\]"]/g, "\\$&")));
  assert.match(message, /Adopting an existing zone/);
  assert.match(message, /removed/);
});

test("the zone is read once per kind however many resources are created", async () => {
  const reader = zone({ caaRecords: [{ id: "r1" }] });
  await findConflicts(plan([caa("a"), caa("b"), caa("c")]), reader);
  assert.deepEqual(reader.calls, ["caa"]);
});

test("a create with no zone id is an error, not a pass", async () => {
  const unknown = change("cloudflare_zone_dnssec.app", "cloudflare_zone_dnssec", { status: "active" });
  await assert.rejects(findConflicts(plan([unknown]), zone()), /doesn't say which zone/);
});

test("baselineCreates lists only what the baseline cares about", () => {
  const { creates } = baselineCreates(plan([ruleset("a", "p"), caa("x"), dnssec(), change("cloudflare_dns_record.app", "cloudflare_dns_record", { zone_id: ZONE, type: "A" }), change("cloudflare_zone_setting.hsts", "cloudflare_zone_setting", { zone_id: ZONE })]));
  assert.deepEqual(creates.map(item => item.kind), ["ruleset", "caa", "dnssec"]);
});

function fakeFetch(routes, seen = []) {
  return async (url, init) => {
    seen.push({ url, auth: init.headers.Authorization });
    const path = url.replace("https://api.cloudflare.com/client/v4", "");
    const route = Object.entries(routes).find(([prefix]) => path.startsWith(prefix));
    const { status = 200, body } = route ? route[1](path) : { status: 404, body: { success: false, errors: [{ message: "no route" }] } };
    return { ok: status < 400, status, json: async () => body };
  };
}

test("the Cloudflare reader asks read-only questions with the job's token and follows cursors and pages", async () => {
  const seen = [];
  const reader = cloudflareZone("tok", fakeFetch({
    [`/zones/${ZONE}/rulesets`]: path => (path.includes("cursor=c1") ? { body: { success: true, result: [{ kind: "zone", phase: "b" }], result_info: { cursors: {} } } } : { body: { success: true, result: [{ kind: "zone", phase: "a" }], result_info: { cursors: { after: "c1" } } } }),
    [`/zones/${ZONE}/dns_records`]: path => ({ body: { success: true, result: [{ id: path.includes("page=2") ? "r2" : "r1" }], result_info: { total_pages: 2 } } }),
    [`/zones/${ZONE}/dnssec`]: () => ({ body: { success: true, result: { status: "active" } } }),
  }, seen));
  assert.deepEqual((await reader.rulesets(ZONE)).map(item => item.phase), ["a", "b"]);
  assert.deepEqual((await reader.caaRecords(ZONE)).map(item => item.id), ["r1", "r2"]);
  assert.equal(await reader.dnssecStatus(ZONE), "active");
  assert.ok(seen.every(call => call.auth === "Bearer tok"));
  assert.ok(seen.some(call => call.url.includes("type=CAA")));
});

test("a refused read names the call and what the credential needs", async () => {
  const reader = cloudflareZone("tok", fakeFetch({ "/zones": () => ({ status: 403, body: { success: false, errors: [{ message: "Authentication error" }] } }) }));
  await assert.rejects(reader.dnssecStatus(ZONE), /GET \/zones\/z+\/dnssec \(403: Authentication error\)[\s\S]*needs to read/);
});

function planFile(changes, prior) {
  const file = join(mkdtempSync(join(tmpdir(), "preflight-")), "plan.json");
  writeFileSync(file, JSON.stringify(plan(changes, prior)));
  return file;
}

test("run passes without a token when nothing needs checking, and fails closed without one when something does", async () => {
  const lines = [];
  assert.equal(await run([planFile([])], {}, line => lines.push(line)), 0);
  assert.equal(await run([planFile([dnssec()])], {}, line => lines.push(line)), 1);
  assert.match(lines.at(-1), /CLOUDFLARE_API_TOKEN isn't set/);
});

test("run exits 1 with an annotation on a conflict and 0 on a clear zone", async () => {
  const lines = [];
  const file = planFile([ruleset("security_headers", "http_response_headers_transform")]);
  const clash = () => zone({ rulesets: [{ kind: "zone", phase: "http_response_headers_transform" }] });
  assert.equal(await run([file], { CLOUDFLARE_API_TOKEN: "t" }, line => lines.push(line), clash), 1);
  assert.match(lines.at(-1), /^::error::.*cloudflare_ruleset\.security_headers/);
  assert.equal(await run([file], { CLOUDFLARE_API_TOKEN: "t" }, line => lines.push(line), () => zone()), 0);
});

test("run needs exactly the plan file", async () => {
  assert.equal(await run([], {}, () => {}), 2);
});

const read = (dir, path) => readFileSync(join(dir, path), "utf8");
const scriptSource = readFileSync(new URL("../skills/bootstrap/modules/cloudflare-tofu-base/templates/scripts/zone-preflight.mjs", import.meta.url), "utf8");

for (const [label, extra] of [["an app that owns its zone", {}], ["a tenant on a shared zone", { zone_shared: true, app_subdomain: "watch" }], ["an apex tenant", { zone_shared: true, serves_apex: true }]]) {
  test(`${label}: the script ships unchanged and the plan job runs it after the plan, before any apply`, () => {
    const dir = renderReal(["cloudflare-opentofu"], { zone_name: "example.test", beta: false, ...extra });
    assert.equal(read(dir, "scripts/zone-preflight.mjs"), scriptSource);
    const workflow = read(dir, ".github/workflows/infra.yml");
    const steps = ["tofu plan ", "node ../scripts/zone-preflight.mjs", "tofu apply "].map(text => workflow.indexOf(text));
    assert.ok(steps.every(index => index > 0) && steps[0] < steps[1] && steps[1] < steps[2], steps.join());
    assert.match(workflow, /tofu show -json tfplan > "\$RUNNER_TEMP\/plan\.json"/);
    assert.doesNotMatch(workflow, /\{\{fragment/);
  });
}

test("the identity stack has no zone, so it gets neither the script nor the step", () => {
  const dir = renderReal(["cloudflare-identity"]);
  assert.ok(![...files(dir)].includes("scripts/zone-preflight.mjs"));
  assert.doesNotMatch(read(dir, ".github/workflows/infra.yml"), /zone-preflight/);
});

test("the script reads nothing it isn't given and sends nothing but GETs", () => {
  assert.doesNotMatch(scriptSource, /method\s*:\s*["'](POST|PUT|PATCH|DELETE)/i);
  assert.doesNotMatch(scriptSource, /(?<!\$)\{\{\s*[a-z0-9_]+\s*\}\}/);
});
