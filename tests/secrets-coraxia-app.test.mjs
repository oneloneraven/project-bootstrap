import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { loadContext } from "../skills/bootstrap/scripts/secrets/context.mjs";
import { Vault } from "../skills/bootstrap/scripts/secrets/vault.mjs";
import coraxiaApp, { toPkcs8 } from "../skills/bootstrap/scripts/secrets/steps/coraxia-app.mjs";
import { runCli } from "../skills/bootstrap/scripts/secrets.mjs";
import { assertItemReasons, folder, projectDir, stubDeps, vaultResponder } from "./helpers-secrets.mjs";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const ctx = () => loadContext(projectDir({ owner: "one-org", slug: "coraxia", name: "Coraxia" }));
const json = body => ({ ok: true, status: 200, json: async () => body });
const OPTIONS = { pollIntervalMs: 1, pollLimitMs: 50 };

function harness({ installed = true, selection = "all", wranglerFails = false, appStatus = 200, items = [], folders = [] } = {}) {
  const fetched = [];
  const pages = [];
  const opened = [];
  const vaultFake = vaultResponder({ items, folders });
  const deps = stubDeps((cmd, args, options) => {
    if (cmd === "pnpm") return wranglerFails ? { status: 1, stderr: "not logged in" } : {};
    if (cmd === "pass-cli" && args[0] === "item" && args[1] === "view") {
      const field = args[args.indexOf("--field") + 1];
      return { stdout: { "App id": "8", "client id": "Iv1.coraxia", "private key": privateKey, "App URL": "https://github.com/apps/one-org-coraxia" }[field] };
    }
    return vaultFake(cmd, args, options);
  });
  let driver;
  deps.fetch = async (url, init = {}) => {
    fetched.push({ url, init });
    if (url === "https://api.github.com/app") return { ok: appStatus === 200, status: appStatus, json: async () => ({}) };
    if (url.endsWith("/users/one-org")) return json({ type: "Organization" });
    if (url.endsWith("/conversions")) return json({ id: 8, client_id: "Iv1.coraxia", pem: privateKey, html_url: "https://github.com/apps/one-org-coraxia", slug: "one-org-coraxia" });
    if (url.endsWith("/app/installations")) return json(installed ? [{ id: 5, account: { login: "one-org" }, repository_selection: selection }] : []);
    throw new Error(`unexpected fetch ${url}`);
  };
  deps.openUrl = url => {
    opened.push(url);
    if (!url.startsWith("http://127.0.0.1")) return;
    driver = (async () => {
      const page = await (await fetch(url)).text();
      pages.push(page);
      const state = page.match(/state=([0-9a-f]+)"/)[1];
      await fetch(`${url}callback?code=the-code&state=${state}`);
    })();
  };
  return { deps, fetched, pages, opened, done: () => driver };
}

const runStep = (c, deps, extra = {}) => coraxiaApp.run(c, deps, { vault: new Vault(deps, { vault: "Dev", folder: coraxiaApp.folder(c) }), rotate: false, ...OPTIONS, ...extra });
const wranglerCalls = deps => deps.calls.filter(call => call.cmd === "pnpm");
const manifestOf = page => JSON.parse(page.match(/name="manifest" value="([^"]*)"/)[1].replace(/&#(\d+);/g, (_, code) => String.fromCharCode(code)));

test("the manifest asks for exactly Actions, Contents and Metadata read, with no events and an inactive webhook", async () => {
  const { deps, pages, done } = harness();
  await runStep(ctx(), deps);
  await done();
  assert.match(pages[0], /action="https:\/\/github\.com\/organizations\/one-org\/settings\/apps\/new\?state=[0-9a-f]+"/);
  const manifest = manifestOf(pages[0]);
  assert.deepEqual(manifest.default_permissions, { actions: "read", contents: "read", metadata: "read" });
  assert.equal(manifest.default_events, undefined);
  assert.equal(manifest.hook_attributes.active, false);
  assert.equal(manifest.name, "one-org-coraxia");
  assert.equal(manifest.url, "https://github.com/one-org/coraxia");
  assert.equal(manifest.public, false);
});

test("a PKCS#1 key converts to PKCS#8 in process", () => {
  assert.match(privateKey, /BEGIN RSA PRIVATE KEY/);
  const converted = toPkcs8(privateKey);
  assert.match(converted, /BEGIN PRIVATE KEY/);
  assert.equal(createPrivateKey(converted).export({ type: "pkcs1", format: "pem" }), privateKey);
});

test("wrangler gets the PKCS#8 key on stdin, in the target directory, and never in argv", async () => {
  const c = ctx();
  const { deps, done } = harness();
  await runStep(c, deps);
  await done();
  const [put] = wranglerCalls(deps);
  assert.deepEqual(put.args, ["exec", "wrangler", "secret", "put", "GITHUB_APP_PRIVATE_KEY", "--env", "production"]);
  assert.equal(put.input, toPkcs8(privateKey));
  assert.equal(put.cwd, c.dir);
  for (const call of deps.calls) assert.ok(!call.args.some(arg => arg.includes("PRIVATE KEY")), "no argument carries the PEM");
});

test("the key is stored in the owner's Pass folder first, and nothing logs it", async () => {
  const { deps, done } = harness();
  await runStep(ctx(), deps);
  await done();
  const order = deps.calls.map(call => `${call.cmd} ${call.args.slice(0, 2).join(" ")}`);
  assert.ok(order.indexOf("pass-cli item create") < order.indexOf("pnpm exec wrangler"));
  const folderCreate = deps.calls.find(call => call.args[0] === "folder" && call.args[1] === "create");
  assert.equal(folderCreate.args[folderCreate.args.indexOf("--name") + 1], "one-org");
  const item = JSON.parse(deps.calls.find(call => call.args[0] === "item" && call.args[1] === "create").input);
  assert.equal(item.title, "Coraxia App");
  assert.deepEqual(item.sections[0].fields.map(f => [f.field_name, f.field_type]), [["App id", "text"], ["client id", "text"], ["private key", "hidden"], ["App URL", "text"]]);
  assert.ok(!deps.calls.some(call => call.cmd === "gh" && call.args[0] === "secret"), "no GitHub secret is set");
  const logs = deps.logs.join("\n");
  assert.ok(!logs.includes("PRIVATE KEY") && !logs.includes(privateKey.split("\n")[1]));
  assertItemReasons(deps, { naming: ["Coraxia App", "one-org"] });
});

test("it prints the App client id for the agent, asks for All repositories and checks it", async () => {
  const { deps, opened, done } = harness();
  await runStep(ctx(), deps);
  await done();
  assert.deepEqual(opened.filter(url => !url.startsWith("http://127.0.0.1")), ["https://github.com/apps/one-org-coraxia/installations/new"]);
  assert.match(deps.logs.join("\n"), /App client id is Iv1\.coraxia\. Give it to the agent to set as GITHUB_APP_CLIENT_ID/);
});

test("it fails on a narrower installation, and when the App is never installed", async () => {
  const narrow = harness({ selection: "selected" });
  await assert.rejects(runStep(ctx(), narrow.deps), /must cover all repositories/);
  await narrow.done();
  assert.match(narrow.deps.logs.join("\n"), /Choose All repositories/);
  const none = harness({ installed: false });
  await assert.rejects(runStep(ctx(), none.deps, { pollLimitMs: 5 }), /wasn't installed/);
  await none.done();
});

test("a wrangler failure says to log in and re-run, and leaves the key safe in Pass", async () => {
  const { deps, done } = harness({ wranglerFails: true });
  await assert.rejects(runStep(ctx(), deps), error => {
    assert.match(error.message, /pnpm exec wrangler login, then re-run this step/);
    assert.ok(!error.message.includes("PRIVATE KEY"));
    return true;
  });
  await done();
  assert.ok(deps.calls.some(call => call.args[0] === "item" && call.args[1] === "create"));
});

const earlier = { items: [{ id: "i1", title: "Coraxia App", folder_id: "f1" }], folders: [folder("f1", "one-org")] };

test("a rerun doesn't create a second App: it re-sends the stored key and re-checks the install", async () => {
  const { deps, opened, fetched } = harness({ ...earlier, wranglerFails: false });
  await runStep(ctx(), deps);
  assert.ok(!deps.calls.some(call => call.args[0] === "item" && call.args[1] === "create"));
  assert.ok(!opened.some(url => url.startsWith("http://127.0.0.1")), "no manifest callback");
  assert.ok(!fetched.some(f => f.url.endsWith("/conversions")));
  const [put] = wranglerCalls(deps);
  assert.equal(put.input, toPkcs8(privateKey));
  assert.match(deps.logs.join("\n"), /not creating a second one/);
  assert.match(deps.logs.join("\n"), /App client id is Iv1\.coraxia/);
});

test("a rerun stops when the stored App has gone from GitHub", async () => {
  const { deps } = harness({ ...earlier, appStatus: 404 });
  await assert.rejects(runStep(ctx(), deps), /no longer exists on GitHub \(HTTP 404\)/);
  assert.deepEqual(wranglerCalls(deps), []);
});

test("--rotate explains instead of creating anything", async () => {
  const dir = projectDir({ owner: "one-org", slug: "coraxia" });
  const deps = stubDeps();
  assert.equal(await runCli(["coraxia-app", dir, "--rotate"], deps), 0);
  assert.deepEqual(deps.calls.map(call => call.cmd), ["gh", "pass-cli"]);
  assert.match(deps.logs.join("\n"), /coraxia-app can't rotate/);
});

test("it runs through the CLI, which isn't short-circuited by the empty secrets list", async () => {
  const dir = projectDir({ owner: "one-org", slug: "coraxia" });
  const { deps, done } = harness();
  assert.equal(await runCli(["coraxia-app", dir], deps), 0);
  await done();
  assert.equal(wranglerCalls(deps).length, 1);
});
