
import { test } from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { loadContext } from "../skills/bootstrap/scripts/secrets/context.mjs";
import { saveRun } from "../skills/bootstrap/scripts/state.mjs";
import { pluginVersion } from "../skills/bootstrap/scripts/plugin-version.mjs";
import { Vault } from "../skills/bootstrap/scripts/secrets/vault.mjs";
import { createHash } from "node:crypto";
import { buildPolicies, bucketResource, cfClient, policiesMatch, resolvePermissions, s3Credentials, scriptResource, withBootstrapToken } from "../skills/bootstrap/scripts/secrets/cloudflare.mjs";
import cloudflareR2 from "../skills/bootstrap/scripts/secrets/steps/cloudflare-r2.mjs";
import { renderReal } from "./helpers.mjs";
import { assertItemReasons, stubDeps, vaultResponder } from "./helpers-secrets.mjs";

const ACCOUNT = "a".repeat(32);
const ZONE = "b".repeat(32);
const BOOTSTRAP = "boot-secret-token";
const ACCOUNT_SCOPE = "com.cloudflare.api.account";
const ZONE_SCOPE = "com.cloudflare.api.account.zone";
const R2_SCOPE = "com.cloudflare.edge.r2.bucket";
const WORKER_SCOPE = "com.cloudflare.edge.worker.script";
const EDITOR_ID = "7e79ec33834341f28dd431ab73884400";
const ADMIN_ID = "98d78cd2433d4c3687191bc0244ef948";
const tagOf = name => createHash("md5").update(name).digest("hex");

const NAMES = {
  [ACCOUNT_SCOPE]: ["Workers Scripts Write", "Workers Scripts Read", "Account Settings Read", "Workers R2 Storage Read", "Workers R2 Storage Write", "Transform Rules Read", "Transform Rules Write", "Access: Organizations, Identity Providers, and Groups Read", "Access: Organizations, Identity Providers, and Groups Write", "Access: Apps Read", "Access: Apps Write", "Access: Policies Read", "Access: Policies Write", "Access: Service Tokens Read", "Access: Service Tokens Write", "Turnstile Sites Read", "Turnstile Sites Write"],
  [ZONE_SCOPE]: ["Workers Routes Write", "DNS Read", "DNS Write", "Zone Settings Read", "Zone Settings Write", "Zone WAF Read", "Zone WAF Write", "Cache Settings Read", "Cache Settings Write", "Dynamic URL Redirects Read", "Dynamic URL Redirects Write"],
};
const GROUPS = [
  ...Object.entries(NAMES).flatMap(([scope, names]) => names.map(name => ({ id: `pg-${name.replaceAll(" ", "-")}`, name, scopes: [scope] }))),
  { id: "pg-r2-write", name: "Workers R2 Storage Bucket Item Write", scopes: [R2_SCOPE] },
  { id: "pg-r2-read", name: "Workers R2 Storage Bucket Item Read", scopes: [R2_SCOPE] },
  { id: "decoy", name: "DNS Read", scopes: ["com.cloudflare.api.user"] },
  { id: EDITOR_ID, name: "Individual Workers Editor", scopes: [WORKER_SCOPE] },
  { id: "pg-individual-admin", name: "Individual Workers Admin", scopes: [WORKER_SCOPE] },
  { id: ADMIN_ID, name: "Workers Admin", scopes: [ACCOUNT_SCOPE] },
];

const ok = result => ({ ok: true, status: 200, json: async () => ({ success: true, errors: [], result }) });
const failed = (status, message) => ({ ok: false, status, json: async () => ({ success: false, errors: [{ message }] }) });

function rendered(beta = false) {
  const dir = renderReal(["cloudflare-opentofu"], { zone_name: "example.test", beta });
  saveRun(dir, { answers: { owner: "sample-owner", name: "Sample Project", slug: "sample-project", zone_name: "example.test", beta }, modules: ["core"] });
  return dir;
}

function fakeCloudflare({ tamper, failCreateAt, groups = GROUPS, scripts: existing = [], failPutAt } = {}) {
  const log = [];
  const helper = [];
  const stored = new Map();
  const scripts = new Map(existing.map(name => [name, tagOf(name)]));
  let count = 0;
  let puts = 0;
  const describe = body => {
    if (body === undefined) return undefined;
    if (typeof body === "string") return JSON.parse(body);
    return { metadata: JSON.parse(body.get("metadata")), parts: [...body.keys()], source: undefined };
  };
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const path = url.replace("https://api.cloudflare.com/client/v4", "");
    const entry = { method, path, auth: init.headers?.Authorization, body: describe(init.body) };
    const byHelper = entry.auth === "Bearer cfut_helper";
    const aboutHelper = (method === "POST" && /Workers helper/.test(entry.body?.name ?? "")) || path.endsWith("/tokens/helper");
    (byHelper || aboutHelper ? helper : log).push(entry);
    if (path === `/accounts/${ACCOUNT}/tokens/verify`) return ok({ id: "self", status: "active" });
    if (path === `/accounts/${ACCOUNT}/tokens/permission_groups`) return ok(groups);
    if (path === `/accounts/${ACCOUNT}/workers/scripts` && method === "GET") return ok([...scripts].map(([id, tag]) => ({ id, tag })));
    const script = path.match(new RegExp(`^/accounts/${ACCOUNT}/workers/scripts/([^/]+)$`));
    if (script && method === "PUT") {
      puts += 1;
      if (puts === failPutAt) return failed(500, "upload refused");
      entry.source = await init.body.get("worker.js").text();
      scripts.set(script[1], tagOf(script[1]));
      return ok({ id: script[1] });
    }
    if (method === "POST" && path === `/accounts/${ACCOUNT}/tokens`) {
      const body = JSON.parse(init.body);
      const isHelper = /Workers helper/.test(body.name);
      if (!isHelper) count += 1;
      if (!isHelper && count === failCreateAt) return failed(400, "create refused");
      const id = isHelper ? "helper" : `tok${count}`;
      const byId = Object.fromEntries(groups.map(g => [g.id, g]));
      const policies = body.policies.map(p => ({ ...p, permission_groups: p.permission_groups.map(g => ({ id: g.id, name: byId[g.id].name })) }));
      stored.set(id, { id, name: body.name, policies, expires_on: body.expires_on });
      return ok({ id, value: isHelper ? "cfut_helper" : `cfut_value${count}`, name: body.name, policies });
    }
    const match = path.match(new RegExp(`^/accounts/${ACCOUNT}/tokens/([^/]+)$`));
    if (match && method === "GET") {
      const token = structuredClone(stored.get(match[1]));
      if (tamper) tamper(token);
      return ok(token);
    }
    if (match && method === "DELETE") return ok({ id: match[1] });
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { fetch, log, helper, stored, scripts };
}

function harness({ beta = false, cf = fakeCloudflare(), items, skippedEnvs, passAnswers, fail, step = cloudflareR2, dir: given } = {}) {
  const dir = given ?? rendered(beta);
  if (skippedEnvs) {
    saveRun(dir, { answers: { owner: "sample-owner", name: "Sample Project", slug: "sample-project", zone_name: "example.test", beta }, modules: ["core"] });
  }
  const ctx = loadContext(dir);
  if (skippedEnvs) ctx.skippedEnvs = skippedEnvs;
  const pass = vaultResponder({ items });
  const deps = stubDeps((cmd, args, options) => {
    if (fail?.(cmd, args, options)) return { status: 1, stderr: "refused" };
    if (cmd === "pass-cli" && args[0] === "item" && args[1] === "view") return { stdout: `${passAnswers?.[args.find(arg => arg.startsWith("--item-id=")).slice("--item-id=".length)] ?? "oldtok"}\n` };
    return pass(cmd, args, options);
  });
  deps.fetch = cf.fetch;
  deps.prompt = async question => {
    if (/account id/i.test(question)) return ACCOUNT;
    if (/zone id/i.test(question)) return ZONE;
    if (/bootstrap token/i.test(question)) return BOOTSTRAP;
    throw new Error(`unexpected prompt ${question}`);
  };
  const vault = new Vault(deps, { vault: "Dev", folder: ctx.slug });
  return { ctx, deps, cf, run: (extra = {}) => step.run(ctx, deps, { vault, rotate: false, ...extra }) };
}

const label = call => `${call.cmd} ${call.args.slice(0, 2).join(" ")}`;

test("buildPolicies scopes zone permissions to the zone only", () => {
  const policies = buildPolicies(
    [{ id: "w", scope: ACCOUNT_SCOPE }, { id: "r", scope: ACCOUNT_SCOPE }, { id: "d", scope: ZONE_SCOPE }],
    { accountId: ACCOUNT, zoneId: ZONE },
  );
  assert.deepEqual(policies, [
    { effect: "allow", resources: { [`${ACCOUNT_SCOPE}.${ACCOUNT}`]: "*" }, permission_groups: [{ id: "w" }, { id: "r" }] },
    { effect: "allow", resources: { [`${ZONE_SCOPE}.${ZONE}`]: "*" }, permission_groups: [{ id: "d" }] },
  ]);
  assert.equal(buildPolicies([{ id: "w", scope: ACCOUNT_SCOPE }], { accountId: ACCOUNT, zoneId: ZONE }).length, 1);
});

test("permissions resolve by name and scope, and an ambiguous or missing name is an error", async () => {
  const client = { get: async () => GROUPS };
  const resolved = await resolvePermissions(client, ACCOUNT, ["DNS Read", "Transform Rules Write"]);
  assert.deepEqual(resolved, [{ id: "pg-DNS-Read", scope: ZONE_SCOPE }, { id: "pg-Transform-Rules-Write", scope: ACCOUNT_SCOPE }]);
  await assert.rejects(resolvePermissions(client, ACCOUNT, ["Nope"]), /"Nope".*0/);
  const twice = { get: async () => [...GROUPS, { id: "dup", name: "DNS Read", scopes: [ZONE_SCOPE] }] };
  await assert.rejects(resolvePermissions(twice, ACCOUNT, ["DNS Read"]), /"DNS Read".*2/);
});

test("cfClient throws the API's messages and never the token", async () => {
  const deps = stubDeps();
  deps.fetch = async () => failed(403, "Authentication error");
  await assert.rejects(cfClient(deps, "secret-token").get("/x"), error => /Authentication error/.test(error.message) && !error.message.includes("secret-token"));
});

test("withBootstrapToken deletes the token itself, even when the work fails", async () => {
  const cf = fakeCloudflare();
  const deps = stubDeps();
  deps.fetch = cf.fetch;
  deps.prompt = async () => BOOTSTRAP;
  await assert.rejects(withBootstrapToken(deps, ACCOUNT, async () => { throw new Error("work failed"); }), /work failed/);
  assert.deepEqual(cf.log.map(c => `${c.method} ${c.path}`), [`GET /accounts/${ACCOUNT}/tokens/verify`, `DELETE /accounts/${ACCOUNT}/tokens/self`]);
  assert.ok(cf.log.every(c => c.auth === `Bearer ${BOOTSTRAP}`));
  assert.match(deps.logs.join("\n"), /bootstrap token.*deleted/i);
});

test("withBootstrapToken refuses a token that isn't valid yet, before any other call", async () => {
  const deps = stubDeps();
  const calls = [];
  deps.fetch = async (url, init = {}) => {
    calls.push(`${init.method ?? "GET"} ${url.replace("https://api.cloudflare.com/client/v4", "")}`);
    return ok({ id: "self", status: "active", not_before: "2026-11-09T00:00:00Z" });
  };
  deps.prompt = async () => BOOTSTRAP;
  let ran = false;
  await assert.rejects(
    withBootstrapToken(deps, ACCOUNT, async () => { ran = true; }),
    error => /isn't valid until 2026-11-09T00:00:00Z/.test(error.message) && /from today/.test(error.message),
  );
  assert.equal(ran, false);
  assert.deepEqual(calls, [`GET /accounts/${ACCOUNT}/tokens/verify`]);
});

test("withBootstrapToken accepts a token valid from today", async () => {
  const deps = stubDeps();
  deps.fetch = async () => ok({ id: "self", status: "active", not_before: "2026-11-08T00:00:00Z" });
  deps.prompt = async () => BOOTSTRAP;
  let ran = false;
  await withBootstrapToken(deps, ACCOUNT, async () => { ran = true; });
  assert.equal(ran, true);
});

test("withBootstrapToken tells the user to revoke it by hand when the deletion fails", async () => {
  const deps = stubDeps();
  deps.fetch = async (url, init = {}) => (init.method === "DELETE" ? failed(500, "nope") : ok({ id: "self", status: "active" }));
  deps.prompt = async () => BOOTSTRAP;
  await withBootstrapToken(deps, ACCOUNT, async () => {});
  assert.match(deps.logs.join("\n"), /revoke it in the dashboard/);
});

test("the bootstrap token prompt asks for the secret value, not the token ID", async () => {
  const cf = fakeCloudflare();
  const deps = stubDeps();
  deps.fetch = cf.fetch;
  const questions = [];
  deps.prompt = async question => {
    questions.push(question);
    return BOOTSTRAP;
  };
  await withBootstrapToken(deps, ACCOUNT, async () => {});
  assert.match(questions[0], /Copy button, not the token ID/);
});

test("a pasted token ID is refused before any API call", async () => {
  for (const pasted of ["c".repeat(32), "C".repeat(32)]) {
    const deps = stubDeps();
    deps.prompt = async () => pasted;
    let work = false;
    await assert.rejects(withBootstrapToken(deps, ACCOUNT, async () => { work = true; }), /looks like a token ID/);
    assert.equal(work, false);
  }
});

const deletedTokens = cf => cf.log.filter(c => c.method === "DELETE").map(c => c.path.split("/").at(-1));
const createsItem = title => (cmd, args, options) => cmd === "pass-cli" && args[0] === "item" && args[1] === "create" && JSON.parse(options.input).title === title;

test("s3Credentials derives the key id and the SHA-256 secret", () => {
  assert.deepEqual(s3Credentials({ id: "abc", value: "secret" }), {
    accessKeyId: "abc",
    secretAccessKey: "2bb80d537b1da3e38bd30361aa855686bde0eacd7162fef6a25fe97bf527a25b",
  });
});

test("bucketResource names the default jurisdiction", () => {
  assert.equal(bucketResource(ACCOUNT, "sample-project-tfstate"), `com.cloudflare.edge.r2.bucket.${ACCOUNT}_default_sample-project-tfstate`);
});

test("resolvePermissions can be limited to the R2 bucket scope", async () => {
  const client = { get: async () => GROUPS };
  assert.deepEqual(await resolvePermissions(client, ACCOUNT, ["Workers R2 Storage Bucket Item Read"], [R2_SCOPE]), [{ id: "pg-r2-read", scope: R2_SCOPE }]);
  await assert.rejects(resolvePermissions(client, ACCOUNT, ["Workers R2 Storage Bucket Item Read"]), /matched 0/);
});

const r2 = options => harness({ step: cloudflareR2, ...options });

test("cloudflare-r2 makes two tokens scoped to the state bucket and reads them back", async () => {
  const { cf, deps, run } = r2();
  await run();
  const posts = cf.log.filter(c => c.method === "POST");
  assert.deepEqual(posts.map(p => p.body.name), ["sample-project R2 state read-write", "sample-project R2 state read-only"]);
  const resource = `${R2_SCOPE}.${ACCOUNT}_default_sample-project-tfstate`;
  assert.deepEqual(posts[0].body.policies, [{ effect: "allow", resources: { [resource]: "*" }, permission_groups: [{ id: "pg-r2-write" }] }]);
  assert.deepEqual(posts[1].body.policies, [{ effect: "allow", resources: { [resource]: "*" }, permission_groups: [{ id: "pg-r2-read" }] }]);
  assert.equal(posts[0].body.expires_on, "2027-11-08T12:00:00Z");
  assert.equal(cf.log.filter(c => c.method === "GET" && /tokens\/tok\d$/.test(c.path)).length, 2);
  assert.ok(cf.log.some(c => c.path.endsWith("/tokens/self") && c.method === "DELETE"));
  assert.ok(cf.log.every(c => !/zones/.test(c.path)));
  assertItemReasons(deps, { naming: ["R2 state read-write", "R2 state read-only"] });
});

test("read-write goes to infra and read-only to repository level", async () => {
  const { deps, run } = r2();
  await run();
  const secrets = deps.calls.filter(c => c.cmd === "gh").map(c => [c.args[2], c.args.includes("--env") ? c.args[c.args.indexOf("--env") + 1] : null]);
  assert.deepEqual(secrets, [
    ["TF_STATE_ACCESS_KEY_ID", "infra"],
    ["TF_STATE_SECRET_ACCESS_KEY", "infra"],
    ["TF_STATE_READ_ACCESS_KEY_ID", null],
    ["TF_STATE_READ_SECRET_ACCESS_KEY", null],
  ]);
  const inputs = Object.fromEntries(deps.calls.filter(c => c.cmd === "gh").map(c => [c.args[2], c.input]));
  assert.equal(inputs.TF_STATE_ACCESS_KEY_ID, "tok1");
  assert.equal(inputs.TF_STATE_SECRET_ACCESS_KEY, createHash("sha256").update("cfut_value1").digest("hex"));
  assert.equal(inputs.TF_STATE_READ_ACCESS_KEY_ID, "tok2");
  assert.equal(inputs.TF_STATE_READ_SECRET_ACCESS_KEY, createHash("sha256").update("cfut_value2").digest("hex"));
});

test("both R2 pairs go to repository level when infra is skipped", async () => {
  const { deps, run } = r2({ skippedEnvs: ["infra"] });
  await run();
  assert.ok(deps.calls.filter(c => c.cmd === "gh").every(c => !c.args.includes("--env")));
});

test("the R2 step lists its four secrets", () => {
  assert.deepEqual(cloudflareR2.secrets(loadContext(rendered())), [
    { name: "TF_STATE_ACCESS_KEY_ID", env: "infra" },
    { name: "TF_STATE_SECRET_ACCESS_KEY", env: "infra" },
    { name: "TF_STATE_READ_ACCESS_KEY_ID" },
    { name: "TF_STATE_READ_SECRET_ACCESS_KEY" },
  ]);
  assert.equal(cloudflareR2.name, "cloudflare-r2");
});

test("the R2 Pass items hold the S3 pair, not the raw token", async () => {
  const { deps, run } = r2();
  await run();
  const items = deps.calls.filter(c => c.args[0] === "item" && c.args[1] === "create").map(c => JSON.parse(c.input));
  assert.deepEqual(items.map(i => i.title), ["R2 state read-write", "R2 state read-only"]);
  assert.deepEqual(items[0].sections[0].fields, [
    { field_name: "access key id", field_type: "text", value: "tok1" },
    { field_name: "secret access key", field_type: "hidden", value: createHash("sha256").update("cfut_value1").digest("hex") },
    { field_name: "token id", field_type: "text", value: "tok1" },
    { field_name: "expires", field_type: "text", value: "2027-11-08T12:00:00Z" },
  ]);
  assert.ok(!JSON.stringify(items).includes("cfut_value"));
});

test("no R2 secret appears in exec args, logs or errors", async () => {
  const { deps, run } = r2();
  await run();
  const secrets = ["cfut_value1", "cfut_value2", BOOTSTRAP, ...[1, 2].map(n => createHash("sha256").update(`cfut_value${n}`).digest("hex"))];
  for (const call of deps.calls) for (const secret of secrets) assert.ok(!call.args.some(arg => arg.includes(secret)), `${call.cmd} args`);
  for (const secret of secrets) assert.ok(!deps.logs.join("\n").includes(secret));
});

test("an R2 Pass failure at the second token revokes it and keeps the first", async () => {
  const cf = fakeCloudflare();
  const { run } = r2({ cf, fail: createsItem("R2 state read-only") });
  await assert.rejects(run(), /pass-cli item create failed/);
  assert.deepEqual(deletedTokens(cf).sort(), ["self", "tok2"]);
});

test("an item left by an earlier run stops a plain R2 re-run before any token is made", async () => {
  const { cf, run } = r2({ items: [{ id: "old1", title: "R2 state read-only", folder_id: "f1" }] });
  await assert.rejects(run(), /earlier run left R2 state read-only.*--rotate/);
  assert.equal(cf.log.length, 0);
});

test("R2 rotation revokes the old tokens after the secrets are set", async () => {
  const items = ["R2 state read-write", "R2 state read-only"].map((title, i) => ({ id: `old${i}`, title, folder_id: "f1" }));
  const { deps, cf, run } = r2({ items, passAnswers: { old0: "oldtok0", old1: "oldtok1" } });
  await run({ rotate: true });
  const deletes = cf.log.map((c, index) => ({ ...c, index })).filter(c => c.method === "DELETE" && /oldtok\d/.test(c.path));
  assert.deepEqual(deletes.map(c => c.path.split("/").at(-1)), ["oldtok0", "oldtok1"]);
  assert.ok(deps.calls.map(label).lastIndexOf("gh secret set") > -1);
  assert.ok(cf.log.findIndex(c => c.path.endsWith("tokens/self") && c.method === "DELETE") > deletes.at(-1).index);
});

const oldItems = titles => titles.map((title, i) => ({ id: `old${i}`, title, folder_id: "f1" }));
const oldTokens = { old0: "oldtok0", old1: "oldtok1", old2: "oldtok2", old3: "oldtok3" };

test("a failed R2 rotation at the second pair keeps the second old token", async () => {
  const cf = fakeCloudflare();
  const items = oldItems(["R2 state read-write", "R2 state read-only"]);
  const { run } = r2({ cf, items, passAnswers: oldTokens, fail: createsItem("R2 state read-only") });
  await assert.rejects(run({ rotate: true }), /pass-cli item create failed/);
  assert.deepEqual(deletedTokens(cf).sort(), ["oldtok0", "self", "tok2"]);
});

function withoutTokens(version) {
  const dir = rendered(false);
  rmSync(join(dir, ".bootstrap", "cloudflare", "tokens.json"));
  const path = join(dir, ".bootstrap", "state.json");
  const state = JSON.parse(readFileSync(path, "utf8"));
  if (version) state.pluginVersion = version;
  else delete state.pluginVersion;
  writeFileSync(path, JSON.stringify(state));
  return dir;
}

const IDENTITY_TOKENS = [
  { token: "Infra plan", secret: "CLOUDFLARE_INFRA_PLAN_TOKEN", env: null, permissions: ["Workers R2 Storage Read", "Access: Organizations, Identity Providers, and Groups Read", "Access: Apps Read", "Access: Policies Read", "Access: Service Tokens Read", "Turnstile Sites Read"] },
  { token: "Infra apply", secret: "CLOUDFLARE_INFRA_APPLY_TOKEN", env: ["infra"], permissions: ["Workers R2 Storage Write", "Access: Organizations, Identity Providers, and Groups Write", "Access: Apps Write", "Access: Policies Write", "Access: Service Tokens Write", "Turnstile Sites Write"] },
];

const tokensIn = dir => JSON.parse(readFileSync(join(dir, ".bootstrap", "cloudflare", "tokens.json"), "utf8"));

function stackDir(tokens, modules, { tokensFile = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "secrets-"));
  saveRun(dir, { answers: { owner: "sample-owner", name: "Sample Project", slug: "sample-project" }, modules }, "0123456789ab");
  if (tokensFile) {
    mkdirSync(join(dir, ".bootstrap", "cloudflare"), { recursive: true });
    writeFileSync(join(dir, ".bootstrap", "cloudflare", "tokens.json"), JSON.stringify(tokens));
  }
  return dir;
}

test("the stack's token definitions mark exactly the zone-scoped tokens", () => {
  for (const beta of [true, false]) {
    const tokens = tokensIn(rendered(beta));
    assert.deepEqual(tokens.filter(entry => entry.zone).map(entry => entry.token), ["Deploy", "Infra plan", "Infra apply"]);
  }
});

const scriptsOf = dir => (dir ? ["preview", "production", "beta"] : []).map(env => `sample-project-${env}`);

test("a per-Worker policy has the shape Cloudflare returns for a dashboard-made Editor token", () => {
  const tag = tagOf("sample-project-preview");
  const policies = buildPolicies([{ id: EDITOR_ID, scope: WORKER_SCOPE }], { accountId: ACCOUNT, scriptTags: [tag] });
  assert.deepEqual(policies, [
    {
      effect: "allow",
      permission_groups: [{ id: EDITOR_ID }],
      resources: { [`com.cloudflare.api.account.${ACCOUNT}`]: { [`com.cloudflare.edge.worker.script.${tag}`]: "*" } },
    },
  ]);
  assert.equal(scriptResource(tag), `com.cloudflare.edge.worker.script.${tag}`);
});

test("one policy lists every Worker's tag under the account key, beside the account and zone policies", () => {
  const tags = ["t1", "t2"];
  const policies = buildPolicies(
    [{ id: EDITOR_ID, scope: WORKER_SCOPE }, { id: "s", scope: ACCOUNT_SCOPE }, { id: "r", scope: ZONE_SCOPE }],
    { accountId: ACCOUNT, zoneId: ZONE, scriptTags: tags },
  );
  assert.equal(policies.length, 3);
  const worker = policies.find(policy => policy.permission_groups[0].id === EDITOR_ID);
  assert.deepEqual(worker.resources, { [`${ACCOUNT_SCOPE}.${ACCOUNT}`]: { [`${WORKER_SCOPE}.t1`]: "*", [`${WORKER_SCOPE}.t2`]: "*" } });
  assert.throws(() => buildPolicies([{ id: EDITOR_ID, scope: WORKER_SCOPE }], { accountId: ACCOUNT }), /Worker/);
});

test("policiesMatch round-trips the nested form whatever order Cloudflare returns it in", () => {
  const requested = buildPolicies([{ id: EDITOR_ID, scope: WORKER_SCOPE }, { id: "s", scope: ACCOUNT_SCOPE }], { accountId: ACCOUNT, scriptTags: ["t1", "t2"] });
  const returned = [
    { effect: "allow", permission_groups: [{ id: "s", name: "Account Settings Read" }], resources: { [`${ACCOUNT_SCOPE}.${ACCOUNT}`]: "*" } },
    { effect: "allow", permission_groups: [{ id: EDITOR_ID, name: "Individual Workers Editor" }], resources: { [`${ACCOUNT_SCOPE}.${ACCOUNT}`]: { [`${WORKER_SCOPE}.t2`]: "*", [`${WORKER_SCOPE}.t1`]: "*" } } },
  ];
  assert.equal(policiesMatch(requested, returned), true);
  const wrongTag = structuredClone(returned);
  wrongTag[1].resources[`${ACCOUNT_SCOPE}.${ACCOUNT}`][`${WORKER_SCOPE}.t3`] = "*";
  assert.equal(policiesMatch(requested, wrongTag), false);
});

test("per-Worker scope resolves for the Editor group and the Worker scope", async () => {
  const resolved = await resolvePermissions({ get: async () => GROUPS }, ACCOUNT, ["Individual Workers Editor", "Workers Admin"]);
  assert.deepEqual(resolved, [{ id: EDITOR_ID, scope: WORKER_SCOPE }, { id: ADMIN_ID, scope: ACCOUNT_SCOPE }]);
});

function workerRun(options = {}) {
  const dir = options.dir ?? rendered(options.beta ?? false);
  const cf = fakeCloudflare(options);
  const made = harness({ ...options, dir, cf });
  return { ...made, cf, dir };
}

test("the rendered token definitions scope preview and deploy to their own Workers and keep no Workers Scripts Write", () => {
  for (const beta of [true, false]) {
    const tokens = tokensIn(rendered(beta));
    const by = name => tokens.find(entry => entry.token === name);
    assert.deepEqual(by("Preview").workers, ["preview"]);
    assert.deepEqual(by("Deploy").workers, beta ? ["production", "beta"] : ["production"]);
    assert.ok(!("workers" in by("Infra plan")) && !("workers" in by("Infra apply")));
    assert.deepEqual(by("Preview").permissions, ["Individual Workers Editor", "Account Settings Read"]);
    assert.deepEqual(by("Deploy").permissions, ["Individual Workers Editor", "Account Settings Read", "Workers Scripts Read", "Workers Routes Write"]);
    assert.equal(by("Deploy").zone, true);
    for (const entry of tokens) assert.ok(!entry.permissions.includes("Workers Scripts Write"), entry.token);
  }
});

test("the identity stack's token definitions carry no Workers", () => {
  for (const entry of IDENTITY_TOKENS) assert.ok(!("workers" in entry));
});
