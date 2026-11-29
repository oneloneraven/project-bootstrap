import { test } from "node:test";
import assert from "node:assert/strict";
import { loadContext } from "../skills/bootstrap/scripts/secrets/context.mjs";
import { Vault } from "../skills/bootstrap/scripts/secrets/vault.mjs";
import step from "../skills/bootstrap/scripts/secrets/steps/coraxia-broker-token.mjs";
import { folder, projectDir, stubDeps, vaultResponder } from "./helpers-secrets.mjs";

const ACCOUNT = "a".repeat(32);
const ACCOUNT_SCOPE = "com.cloudflare.api.account";
const BOOTSTRAP = "boot-secret-token";
const EMAIL = "owner@example.test";
const NEW_VALUE = "cfut_new_broker_value";
const GROUPS = [
  { id: "pg-write", name: "Account API Tokens Write", scopes: [ACCOUNT_SCOPE] },
  { id: "pg-read", name: "Account API Tokens Read", scopes: [ACCOUNT_SCOPE] },
  { id: "pg-user", name: "API Tokens Write", scopes: ["com.cloudflare.api.user"] },
];
const ok = result => ({ ok: true, status: 200, json: async () => ({ success: true, errors: [], result }) });
const OPTIONS = { accountId: ACCOUNT, pollIntervalMs: 1 };
const earlier = { items: [{ id: "i1", title: "Coraxia broker token", folder_id: "f1" }], folders: [folder("f1", "coraxia")] };

function harness({ groups = GROUPS, items = [], folders = [], wranglerFails = false } = {}) {
  const dir = projectDir({ owner: "one-org", slug: "coraxia", name: "Coraxia" });
  const ctx = loadContext(dir);
  const events = [];
  const created = [];
  const vaultFake = vaultResponder({ items, folders });
  const deps = stubDeps((cmd, args, options) => {
    if (cmd === "pnpm") {
      events.push(`wrangler:${args[4]}`);
      return wranglerFails ? { status: 1, stderr: "not logged in" } : {};
    }
    if (cmd === "pass-cli" && args[0] === "item" && args[1] === "view") {
      const field = args[args.indexOf("--field") + 1];
      return { stdout: { token: "cfut_old_value", "token id": "oldid", "owner email": EMAIL }[field] ?? "" };
    }
    if (cmd === "pass-cli" && args[0] === "item" && args[1] === "create") events.push("pass:create");
    if (cmd === "pass-cli" && args[0] === "item" && args[1] === "trash") events.push("pass:trash");
    return vaultFake(cmd, args, options);
  });
  deps.prompt = async (question, { hidden } = {}) => {
    assert.ok(hidden, `${question} is hidden`);
    return /bootstrap token/.test(question) ? BOOTSTRAP : EMAIL;
  };
  deps.fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const path = url.replace("https://api.cloudflare.com/client/v4", "");
    if (path.endsWith("/tokens/verify")) return ok({ id: "self" });
    if (path.endsWith("/permission_groups")) return ok(groups);
    if (method === "POST") {
      const body = JSON.parse(init.body);
      created.push(body);
      events.push("cf:create");
      return ok({ id: "newid", value: NEW_VALUE });
    }
    if (method === "GET") {
      const body = created.at(-1);
      return ok({ policies: body.policies.map(policy => ({ ...policy, permission_groups: policy.permission_groups.map(g => ({ id: g.id })) })) });
    }
    if (method === "DELETE") {
      events.push(`cf:delete:${path.split("/").pop()}`);
      return ok({});
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const vault = new Vault(deps, { vault: "Dev", folder: "coraxia" });
  return { ctx, deps, created, events, run: (extra = {}) => step.run(ctx, deps, { vault, rotate: false, ...OPTIONS, ...extra }) };
}

const wrangler = deps => deps.calls.filter(call => call.cmd === "pnpm");

test("the token has exactly one permission group, the account-level Account API Tokens Write", async () => {
  const h = harness();
  await h.run();
  const [body] = h.created;
  assert.equal(body.name, "Coraxia broker");
  const groups = body.policies.flatMap(policy => policy.permission_groups);
  assert.deepEqual(groups, [{ id: "pg-write" }]);
});

test("the token is scoped to the account only", async () => {
  const h = harness();
  await h.run();
  const [body] = h.created;
  assert.equal(body.policies.length, 1);
  assert.deepEqual(body.policies[0].resources, { [`${ACCOUNT_SCOPE}.${ACCOUNT}`]: "*" });
});

test("the token expires about a year out", async () => {
  const h = harness();
  await h.run();
  assert.equal(h.created[0].expires_on, "2027-11-08T12:00:00Z");
});

test("an ambiguous permission name fails and lists the candidates", async () => {
  const h = harness({ groups: [...GROUPS, { id: "pg-dup", name: "Account API Tokens Write", scopes: [ACCOUNT_SCOPE] }] });
  await assert.rejects(h.run(), error => {
    assert.match(error.message, /matched 2 permission groups/);
    assert.match(error.message, /Candidates: .*pg-write.*pg-dup/);
    return true;
  });
  assert.deepEqual(h.created, []);
  const none = harness({ groups: GROUPS.slice(1) });
  await assert.rejects(none.run(), /matched 0 permission groups.*Candidates: Account API Tokens Read/s);
});

test("the token and the owner email go to the Worker on stdin only, from the project directory, after Pass", async () => {
  const h = harness();
  await h.run();
  const [token, email] = wrangler(h.deps);
  assert.deepEqual(token.args, ["exec", "wrangler", "secret", "put", "CLOUDFLARE_BROKER_TOKEN", "--env", "production"]);
  assert.deepEqual(email.args, ["exec", "wrangler", "secret", "put", "OWNER_EMAIL", "--env", "production"]);
  assert.equal(token.input, NEW_VALUE);
  assert.equal(email.input, EMAIL);
  assert.equal(token.cwd, h.ctx.dir);
  for (const call of h.deps.calls.filter(c => c.cmd !== "pass-cli")) {
    assert.ok(!call.args.some(arg => arg.includes(NEW_VALUE) || arg.includes(EMAIL) || arg.includes(BOOTSTRAP)), "no argument carries a secret");
  }
  const create = h.deps.calls.find(call => call.args[0] === "item" && call.args[1] === "create");
  const item = JSON.parse(create.input);
  assert.deepEqual(item.sections[0].fields.map(f => [f.field_name, f.field_type]), [["token", "hidden"], ["token id", "text"], ["expires", "text"], ["owner email", "hidden"]]);
  assert.ok(h.events.indexOf("pass:create") < h.events.indexOf("wrangler:CLOUDFLARE_BROKER_TOKEN"));
});

test("nothing logs a secret, and the token id is printed for Guardian", async () => {
  const h = harness();
  await h.run();
  const logs = h.deps.logs.join("\n");
  for (const secret of [NEW_VALUE, EMAIL, BOOTSTRAP]) assert.ok(!logs.includes(secret), "a secret was logged");
  assert.match(logs, /token id is newid\. Add it to Guardian's known tokens as "Coraxia broker"/);
  assert.match(logs, /bootstrap token is deleted/);
});

test("a rerun without --rotate re-sends the stored values and creates nothing", async () => {
  const h = harness(earlier);
  await h.run();
  assert.deepEqual(h.created, []);
  const [token, email] = wrangler(h.deps);
  assert.equal(token.input, "cfut_old_value");
  assert.equal(email.input, EMAIL);
  assert.ok(!h.deps.calls.some(call => call.args[0] === "item" && call.args[1] === "create"));
  assert.match(h.deps.logs.join("\n"), /--rotate to replace the token/);
});

test("--rotate creates the new token, sets it, then deletes the old one, in that order", async () => {
  const h = harness(earlier);
  await h.run({ rotate: true });
  assert.deepEqual(h.events.filter(event => !event.startsWith("cf:delete:self")), [
    "cf:create",
    "pass:create",
    "wrangler:CLOUDFLARE_BROKER_TOKEN",
    "wrangler:OWNER_EMAIL",
    "pass:trash",
    "cf:delete:oldid",
  ]);
  assert.equal(wrangler(h.deps)[0].input, NEW_VALUE);
});

test("a failed wrangler during --rotate leaves the old token alone and rolls the new one back", async () => {
  const h = harness({ ...earlier, wranglerFails: true });
  await assert.rejects(h.run({ rotate: true }), /pnpm exec wrangler login, then re-run this step.*old token is untouched/s);
  assert.ok(!h.events.includes("cf:delete:oldid"));
  assert.ok(h.events.includes("cf:delete:newid"));
});

test("a failed wrangler on the first run keeps the token in Pass for the re-run", async () => {
  const h = harness({ wranglerFails: true });
  await assert.rejects(h.run(), /pnpm exec wrangler login, then re-run this step/);
  assert.ok(!h.events.some(event => event.startsWith("cf:delete:newid")));
  assert.ok(h.events.includes("pass:create"));
});
