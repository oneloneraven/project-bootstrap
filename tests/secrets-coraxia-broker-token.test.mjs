import { test } from "node:test";
import assert from "node:assert/strict";
import { loadContext } from "../skills/bootstrap/scripts/secrets/context.mjs";
import { Vault } from "../skills/bootstrap/scripts/secrets/vault.mjs";
import step from "../skills/bootstrap/scripts/secrets/steps/coraxia-broker-token.mjs";
import { folder, projectDir, stubDeps, vaultResponder } from "./helpers-secrets.mjs";

const ACCOUNT = "a".repeat(32);
const EMAIL = "owner@example.test";
const NEW_VALUE = "cfut_new_broker_value";
const OPTIONS = { accountId: ACCOUNT, pollIntervalMs: 1 };
const ok = result => ({ ok: true, status: 200, json: async () => ({ success: true, errors: [], result }) });
const refused = status => ({ ok: false, status, json: async () => ({ success: false, errors: [{ message: "nope" }] }) });
const earlier = { items: [{ id: "i1", title: "Coraxia broker token", folder_id: "f1" }], folders: [folder("f1", "coraxia")] };

function harness({ items = [], folders = [], wranglerFails = false, status = "active", verifyStatus = 200, groups = ["Account API Tokens Write"], detailsFail = false, id = "newid", pasted = NEW_VALUE } = {}) {
  const ctx = loadContext(projectDir({ owner: "one-org", slug: "coraxia", name: "Coraxia" }));
  const events = [];
  const requests = [];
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
    return /broker token/.test(question) ? pasted : EMAIL;
  };
  deps.fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const path = url.replace("https://api.cloudflare.com/client/v4", "");
    requests.push({ method, path, auth: init.headers?.Authorization });
    if (path.endsWith("/tokens/verify")) return verifyStatus === 200 ? ok({ id, status }) : refused(verifyStatus);
    if (method === "GET" && path.endsWith(`/tokens/${id}`)) {
      if (detailsFail) return refused(403);
      return ok({ id, name: "Coraxia broker", expires_on: "2027-11-08T00:00:00Z", policies: [{ permission_groups: groups.map(name => ({ id: name, name })) }] });
    }
    if (method === "DELETE") {
      events.push(`cf:delete:${path.split("/").pop()}`);
      return ok({});
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const vault = new Vault(deps, { vault: "Dev", folder: "coraxia" });
  return { ctx, deps, events, requests, run: (extra = {}) => step.run(ctx, deps, { vault, rotate: false, ...OPTIONS, ...extra }) };
}

const wrangler = deps => deps.calls.filter(call => call.cmd === "pnpm");
const stored = deps => deps.calls.some(call => call.args[0] === "item" && call.args[1] === "create");

test("the pasted token is verified, never created, and nothing makes a token", async () => {
  const h = harness();
  await h.run();
  assert.ok(!h.requests.some(request => request.method === "POST"), "no token is created through the API");
  assert.ok(!h.requests.some(request => request.path.endsWith("permission_groups")));
  assert.ok(h.requests.every(request => request.auth === `Bearer ${NEW_VALUE}`));
  assert.match(h.deps.logs.join("\n"), /Verified the broker token Coraxia broker \(id newid\), expiring 2027-11-08T00:00:00Z/);
});

test("a token that doesn't verify is refused and nothing is stored", async () => {
  for (const options of [{ verifyStatus: 403 }, { status: "disabled" }, { status: "expired" }]) {
    const h = harness(options);
    await assert.rejects(h.run(), /didn't verify|not active/);
    assert.ok(!stored(h.deps), "nothing in Pass");
    assert.deepEqual(wrangler(h.deps), [], "nothing on the Worker");
  }
});

test("a token holding anything but token management is refused", async () => {
  for (const groups of [["Account API Tokens Write", "Workers Scripts Write"], ["Workers Scripts Write"], []]) {
    const h = harness({ groups });
    await assert.rejects(h.run(), /must hold only the Account API Tokens permission/);
    assert.ok(!stored(h.deps));
  }
});

test("when the token can't read itself back, it still stores it and says to check by eye", async () => {
  const h = harness({ detailsFail: true });
  await h.run();
  assert.match(h.deps.logs.join("\n"), /check in the dashboard that it holds only Account API Tokens: Edit/);
  assert.ok(stored(h.deps));
});

test("a pasted token ID is refused before any request", async () => {
  const h = harness({ pasted: "b".repeat(32) });
  await assert.rejects(h.run(), /looks like a token ID/);
  assert.deepEqual(h.requests, []);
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
    assert.ok(!call.args.some(arg => arg.includes(NEW_VALUE) || arg.includes(EMAIL)), "no argument carries a secret");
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
  for (const secret of [NEW_VALUE, EMAIL]) assert.ok(!logs.includes(secret), "a secret was logged");
  assert.match(logs, /token id is newid\. Add it to Guardian's known tokens as "Coraxia broker"/);
});

test("a rerun without --rotate re-sends the stored values and asks for nothing", async () => {
  const h = harness(earlier);
  await h.run();
  assert.deepEqual(h.requests, []);
  const [token, email] = wrangler(h.deps);
  assert.equal(token.input, "cfut_old_value");
  assert.equal(email.input, EMAIL);
  assert.ok(!stored(h.deps));
  assert.match(h.deps.logs.join("\n"), /--rotate to replace the token/);
});

test("--rotate verifies the new token, sets it, then deletes the old one with the new token, then bins the old Pass item", async () => {
  const h = harness(earlier);
  await h.run({ rotate: true });
  assert.deepEqual(h.events, ["pass:create", "wrangler:CLOUDFLARE_BROKER_TOKEN", "wrangler:OWNER_EMAIL", "cf:delete:oldid", "pass:trash"]);
  assert.equal(wrangler(h.deps)[0].input, NEW_VALUE);
  const deletion = h.requests.find(request => request.method === "DELETE");
  assert.equal(deletion.auth, `Bearer ${NEW_VALUE}`);
});

test("--rotate refuses the token that is already in Pass", async () => {
  const h = harness({ ...earlier, id: "oldid" });
  await assert.rejects(h.run({ rotate: true }), /already in Pass/);
  assert.ok(!stored(h.deps));
});

test("a failed wrangler during --rotate leaves the old token alone and bins the new Pass item", async () => {
  const h = harness({ ...earlier, wranglerFails: true });
  await assert.rejects(h.run({ rotate: true }), /pnpm exec wrangler login, then re-run this step.*old token is untouched/s);
  assert.ok(!h.events.includes("cf:delete:oldid"));
  assert.deepEqual(h.events.filter(event => event.startsWith("pass:")), ["pass:create", "pass:trash"]);
});

test("a failed wrangler on the first run keeps the token in Pass for the re-run", async () => {
  const h = harness({ wranglerFails: true });
  await assert.rejects(h.run(), /pnpm exec wrangler login, then re-run this step/);
  assert.ok(h.events.includes("pass:create"));
  assert.ok(!h.events.includes("pass:trash"));
});
