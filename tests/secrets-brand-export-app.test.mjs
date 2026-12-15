import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { loadContext } from "../skills/bootstrap/scripts/secrets/context.mjs";
import { Vault } from "../skills/bootstrap/scripts/secrets/vault.mjs";
import brandExportApp from "../skills/bootstrap/scripts/secrets/steps/brand-export-app.mjs";
import { runCli } from "../skills/bootstrap/scripts/secrets.mjs";
import { assertItemReasons, folder, projectDir, stubDeps, vaultResponder } from "./helpers-secrets.mjs";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const BRAND = "one-org/one-org-brand";
const SITES = ["one-org/deaftly-website", "one-org/one-org-website"];
const ctx = () => loadContext(projectDir({ owner: "one-org", slug: "one-org-brand", name: "Brand" }));
const json = body => ({ ok: true, status: 200, json: async () => body });
const OPTIONS = { pollIntervalMs: 1, pollLimitMs: 50 };

function harness({ repos = [BRAND, ...SITES], selection = "selected", installed = true, items = [], folders = [], appStatus = 200 } = {}) {
  const pages = [];
  const opened = [];
  const vaultFake = vaultResponder({ items, folders });
  const deps = stubDeps((cmd, args, options) => {
    if (cmd === "pass-cli" && args[0] === "item" && args[1] === "view") {
      const field = args[args.indexOf("--field") + 1];
      return { stdout: { "client id": "Iv1.brand", "private key": privateKey, "App URL": "https://github.com/apps/one-org-brand-export" }[field] };
    }
    return vaultFake(cmd, args, options);
  });
  let driver;
  deps.fetch = async url => {
    if (url === "https://api.github.com/app") return { ok: appStatus === 200, status: appStatus, json: async () => ({}) };
    if (url.endsWith("/users/one-org")) return json({ type: "Organization" });
    if (url.endsWith("/conversions")) return json({ id: 9, client_id: "Iv1.brand", pem: privateKey, html_url: "https://github.com/apps/one-org-brand-export", slug: "one-org-brand-export" });
    if (url.endsWith("/app/installations")) return json(installed ? [{ id: 5, account: { login: "one-org" }, repository_selection: selection }] : []);
    if (url.endsWith("/access_tokens")) return json({ token: "inst-token" });
    if (url.endsWith("/installation/repositories")) return json({ repositories: repos.map(full_name => ({ full_name })) });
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
  return { deps, pages, opened, done: () => driver };
}

const runStep = (c, deps) => brandExportApp.run(c, deps, { vault: new Vault(deps, { vault: "Dev", folder: c.slug }), rotate: false, ...OPTIONS });
const manifestOf = page => JSON.parse(page.match(/name="manifest" value="([^"]*)"/)[1].replace(/&#(\d+);/g, (_, code) => String.fromCharCode(code)));

test("the manifest names the owner's brand export App and asks for contents and pull requests write only", async () => {
  const { deps, pages, done } = harness();
  await runStep(ctx(), deps);
  await done();
  const manifest = manifestOf(pages[0]);
  assert.equal(manifest.name, "one-org-brand-export");
  assert.deepEqual(manifest.default_permissions, { contents: "write", pull_requests: "write" });
  assert.equal(manifest.hook_attributes.active, false);
  assert.equal(manifest.public, false);
});

test("it stores the key in Pass first, then sets the secret and client id on the brand repository, never passing the key as an argument", async () => {
  const { deps, done } = harness();
  await runStep(ctx(), deps);
  await done();
  const order = deps.calls.map(call => `${call.cmd} ${call.args.slice(0, 2).join(" ")}`);
  assert.ok(order.indexOf("pass-cli item create") < order.indexOf("gh secret set"));
  const secret = deps.calls.find(call => call.args[0] === "secret");
  assert.ok(secret.args.includes("BRAND_EXPORT_APP_PRIVATE_KEY") && secret.args.includes(BRAND));
  assert.equal(secret.input, privateKey);
  const variable = deps.calls.find(call => call.args[0] === "variable");
  assert.ok(variable.args.includes("BRAND_EXPORT_APP_CLIENT_ID") && variable.args.includes(BRAND));
  assert.equal(variable.input, "Iv1.brand");
  for (const call of deps.calls) assert.ok(!call.args.some(arg => arg.includes("PRIVATE KEY")), "no argument carries the key");
  assert.ok(!deps.logs.join("\n").includes("PRIVATE KEY") && !deps.logs.join("\n").includes("inst-token"));
  assertItemReasons(deps, { naming: ["brand export App", "one-org-brand"] });
});

test("it accepts an installation on the brand repository and its websites, and lists them to check", async () => {
  const { deps, opened, done } = harness();
  await runStep(ctx(), deps);
  await done();
  assert.deepEqual(opened.filter(url => !url.startsWith("http://127.0.0.1")), ["https://github.com/apps/one-org-brand-export/installations/new"]);
  assert.match(deps.logs.join("\n"), /installed on one-org\/one-org-brand, one-org\/deaftly-website, one-org\/one-org-website/);
});

test("it refuses an installation on all repositories, or one that leaves out the brand repository", async () => {
  for (const options of [{ selection: "all" }, { repos: SITES }]) {
    const { deps, done } = harness(options);
    await assert.rejects(runStep(ctx(), deps), /must be on selected repositories, including one-org\/one-org-brand/);
    await done();
    assert.match(deps.logs.join("\n"), /Only select repositories/);
  }
});

test("it fails when the App is never installed", async () => {
  const { deps, done } = harness({ installed: false });
  await assert.rejects(brandExportApp.run(ctx(), deps, { vault: new Vault(deps, { vault: "Dev", folder: "one-org-brand" }), rotate: false, pollIntervalMs: 1, pollLimitMs: 5 }), /wasn't installed/);
  await done();
});

test("a rerun doesn't create a second App: it re-sets the stored key and re-checks the install", async () => {
  const { deps, pages } = harness({ items: [{ id: "i1", title: "brand export App", folder_id: "f1" }], folders: [folder("f1", "one-org-brand")] });
  await runStep(ctx(), deps);
  assert.equal(pages.length, 0);
  assert.ok(!deps.calls.some(call => call.args[0] === "item" && call.args[1] === "create"));
  assert.equal(deps.calls.find(call => call.args[0] === "secret").input.trim(), privateKey.trim());
  assert.match(deps.logs.join("\n"), /Resuming/);
});

test("brand-export-app has no --rotate", async () => {
  const deps = stubDeps();
  assert.equal(await runCli(["brand-export-app", projectDir(), "--rotate"], deps), 0);
  assert.match(deps.logs.join("\n"), /brand-export-app can't rotate/);
});
