import { test } from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, createVerify, generateKeyPairSync } from "node:crypto";
import { loadContext } from "../skills/bootstrap/scripts/secrets/context.mjs";
import { Vault } from "../skills/bootstrap/scripts/secrets/vault.mjs";
import releaseApp, { appJwt, buildManifest, newAppUrl, ownerType, waitForCallback } from "../skills/bootstrap/scripts/secrets/steps/release-app.mjs";
import { runCli } from "../skills/bootstrap/scripts/secrets.mjs";
import { assertItemReasons, folder, projectDir, stubDeps, vaultResponder } from "./helpers-secrets.mjs";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const ctx = () => loadContext(projectDir());
const json = body => ({ ok: true, status: 200, json: async () => body });

test("buildManifest asks for contents and workflows write only", () => {
  const manifest = buildManifest({ name: "sample-project-release", url: "https://github.com/sample-owner/sample-project", permissions: { contents: "write", workflows: "write" } }, "http://127.0.0.1:1/callback");
  assert.deepEqual(manifest.default_permissions, { contents: "write", workflows: "write" });
  assert.equal(manifest.public, false);
  assert.equal(manifest.hook_attributes.active, false);
  assert.equal(manifest.hook_attributes.url, "https://github.com/sample-owner/sample-project");
  assert.equal(manifest.name, "sample-project-release");
  assert.equal(manifest.redirect_url, "http://127.0.0.1:1/callback");
});

test("appJwt verifies with the public key", () => {
  const now = new Date("2026-11-08T12:00:00Z");
  const [header, payload, signature] = appJwt("Iv1.abc", privateKey, now).split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url")), { alg: "RS256", typ: "JWT" });
  const claims = JSON.parse(Buffer.from(payload, "base64url"));
  const seconds = now.getTime() / 1000;
  assert.deepEqual(claims, { iat: seconds - 60, exp: seconds + 540, iss: "Iv1.abc" });
  assert.ok(createVerify("RSA-SHA256").update(`${header}.${payload}`).verify(createPublicKey(publicKey), Buffer.from(signature, "base64url")));
});

test("callback rejects a wrong state, then resolves on the right one", async () => {
  let origin;
  const waiting = waitForCallback(stubDeps(), "right", {
    manifestFor: redirectUrl => ({ redirect_url: redirectUrl }),
    onListening: ({ url }) => (origin = url),
  });
  while (!origin) await new Promise(resolve => setImmediate(resolve));
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.equal((await fetch(`${origin}callback?code=c&state=wrong`)).status, 400);
  assert.equal((await fetch(`${origin}callback?code=c`)).status, 400);
  const page = await (await fetch(origin)).text();
  assert.match(page, /name="manifest" value="\{&#34;redirect_url&#34;:&#34;http:\/\/127\.0\.0\.1:\d+\/callback&#34;\}"/);
  assert.match(page, /action="https:\/\/github\.com\/settings\/apps\/new\?state=right"/);
  const ok = await fetch(`${origin}callback?code=abc&state=right`);
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /You can close this tab/);
  assert.deepEqual(await waiting, { code: "abc", url: `${origin}callback` });
});

test("callback times out with a clear error", async () => {
  await assert.rejects(waitForCallback(stubDeps(), "s", { manifestFor: () => ({}), timeoutMs: 20 }), /Timed out/);
});

function stepHarness({ repos = ["sample-owner/sample-project"], installed = true, ownerKind = "User", items = [], folders = [], appUrl = "https://github.com/apps/sample-project-release", appExists = true } = {}) {
  const pem = privateKey;
  const vaultFake = vaultResponder({ items, folders });
  const respond = (cmd, args, options) => {
    if (cmd === "pass-cli" && args[0] === "item" && args[1] === "view") {
      const field = args[args.indexOf("--field") + 1];
      if (field === "App URL" && !appUrl) return { status: 1, stderr: "no such field" };
      return { stdout: { "client id": "Iv1.old", "private key": privateKey, "App URL": appUrl }[field] };
    }
    return vaultFake(cmd, args, options);
  };
  const fetched = [];
  const pages = [];
  const deps = stubDeps(respond);
  let driver;
  deps.fetch = async (url, init = {}) => {
    fetched.push({ url, init });
    if (url.endsWith("/users/sample-owner")) return json({ type: ownerKind });
    if (url.endsWith("/conversions")) return json({ id: 7, client_id: "Iv1.abc", pem, html_url: "https://github.com/apps/sample-project-release", slug: "sample-project-release", client_secret: "cs", webhook_secret: "ws" });
    if (url.endsWith("/app")) return appExists ? json({ slug: "sample-project-release" }) : { ok: false, status: 404, json: async () => ({}) };
    if (url.endsWith("/app/installations")) return json(installed ? [{ id: 99, account: { login: "sample-owner" } }] : []);
    if (url.endsWith("/access_tokens")) return json({ token: "inst-token" });
    if (url.endsWith("/installation/repositories")) return json({ repositories: repos.map(full_name => ({ full_name })) });
    throw new Error(`unexpected fetch ${url}`);
  };
  deps.openUrl = url => {
    if (!url.startsWith("http://127.0.0.1")) return;
    driver = (async () => {
      const page = await (await fetch(url)).text();
      pages.push(page);
      const state = page.match(/state=([0-9a-f]+)"/)[1];
      await fetch(`${url}callback?code=the-code&state=${state}`);
    })();
  };
  return { deps, pem, fetched, pages, done: () => driver };
}

test("release-app stores the PEM before setting the secret, and never passes it as an argument", async () => {
  const c = ctx();
  const { deps, pem, fetched, done } = stepHarness();
  const vault = new Vault(deps, { vault: "Dev", folder: c.slug });
  await releaseApp.run(c, deps, { vault, rotate: false, pollIntervalMs: 1, pollLimitMs: 50 });
  await done();
  const order = deps.calls.map(call => `${call.cmd} ${call.args.slice(0, 2).join(" ")}`);
  assert.ok(order.indexOf("pass-cli item create") < order.indexOf("gh secret set"));
  assert.ok(order.includes("gh variable set"));
  for (const call of deps.calls) assert.ok(!call.args.some(arg => arg.includes("PRIVATE KEY")), "no argument carries the PEM");
  const create = deps.calls.find(call => call.args[1] === "create" && call.args[0] === "item");
  const fields = JSON.parse(create.input).sections[0].fields;
  assert.deepEqual(fields.map(f => [f.field_name, f.field_type]), [["App id", "text"], ["client id", "text"], ["private key", "hidden"], ["App URL", "text"]]);
  assert.equal(deps.calls.find(call => call.args[0] === "secret").input, pem);
  assert.equal(deps.calls.find(call => call.args[0] === "variable").input, "Iv1.abc");
  const conversion = fetched.find(f => f.url.endsWith("/conversions"));
  assert.equal(conversion.url, "https://api.github.com/app-manifests/the-code/conversions");
  assert.equal(conversion.init.method, "POST");
  assert.equal(conversion.init.headers.Authorization, undefined);
  assert.ok(!deps.logs.join("\n").includes("PRIVATE KEY") && !deps.logs.join("\n").includes("inst-token"));
  assertItemReasons(deps, { naming: ["release App", "sample-project"] });
});

test("release-app fails when the installation covers other repositories", async () => {
  const c = ctx();
  const { deps, done } = stepHarness({ repos: ["sample-owner/sample-project", "sample-owner/other"] });
  const vault = new Vault(deps, { vault: "Dev", folder: c.slug });
  await assert.rejects(releaseApp.run(c, deps, { vault, rotate: false, pollIntervalMs: 1, pollLimitMs: 50 }), /exactly sample-owner\/sample-project/);
  await done();
  assert.match(deps.logs.join("\n"), /Only select repositories/);
});

test("release-app fails when the App is never installed", async () => {
  const c = ctx();
  const { deps, done } = stepHarness({ installed: false });
  const vault = new Vault(deps, { vault: "Dev", folder: c.slug });
  await assert.rejects(releaseApp.run(c, deps, { vault, rotate: false, pollIntervalMs: 1, pollLimitMs: 5 }), /wasn't installed/);
  await done();
});

test("release-app has no --rotate", async () => {
  const dir = projectDir();
  const deps = stubDeps();
  assert.equal(await runCli(["release-app", dir, "--rotate"], deps), 0);
  assert.deepEqual(deps.calls.map(call => call.cmd), ["gh", "pass-cli"]);
  assert.match(deps.logs.join("\n"), /release-app can't rotate.*core:1 "By hand"/);
});

test("release-app short-circuits when the secret exists", async () => {
  const dir = projectDir();
  const deps = stubDeps(cmd => (cmd === "gh" ? { stdout: JSON.stringify([{ name: "RELEASE_APP_PRIVATE_KEY" }]) } : {}));
  assert.equal(await runCli(["release-app", dir], deps), 0);
  assert.match(deps.logs.join("\n"), /already exist/);
});

test("newAppUrl posts to the user's settings for a user owner", () => {
  assert.equal(newAppUrl("User", "sample-owner", "s t"), "https://github.com/settings/apps/new?state=s%20t");
});

test("newAppUrl posts to the organisation's settings for an org owner", () => {
  assert.equal(newAppUrl("Organization", "one-org", "abc"), "https://github.com/organizations/one-org/settings/apps/new?state=abc");
});

test("ownerType reads the owner's type from the users API", async () => {
  const calls = [];
  const deps = { ...stubDeps(), fetch: async url => (calls.push(url), json({ type: "Organization" })) };
  assert.equal(await ownerType(deps, "one-org"), "Organization");
  assert.deepEqual(calls, ["https://api.github.com/users/one-org"]);
});

test("ownerType refuses an owner GitHub doesn't know", async () => {
  const deps = { ...stubDeps(), fetch: async () => ({ ok: false, status: 404 }) };
  await assert.rejects(ownerType(deps, "nobody"), /Couldn't look up the GitHub owner nobody \(HTTP 404\)/);
});

test("the manifest page posts to the URL it's given", async () => {
  const waiting = waitForCallback(stubDeps(), "st", {
    manifestFor: () => ({ name: "x" }),
    actionUrl: "https://github.com/organizations/one-org/settings/apps/new?state=st",
    onListening: async ({ url }) => {
      const page = await (await fetch(url)).text();
      assert.match(page, /action="https:\/\/github\.com\/organizations\/one-org\/settings\/apps\/new\?state=st"/);
      await fetch(`${url}callback?state=st&code=c`);
    },
  });
  assert.equal((await waiting).code, "c");
});

test("release-app creates the App under the organisation when the owner is one", async () => {
  const c = ctx();
  const { deps, pages, done } = stepHarness({ ownerKind: "Organization" });
  const vault = new Vault(deps, { vault: "Dev", folder: c.slug });
  await releaseApp.run(c, deps, { vault, rotate: false, pollIntervalMs: 1, pollLimitMs: 50 });
  await done();
  assert.match(pages[0], /action="https:\/\/github\.com\/organizations\/sample-owner\/settings\/apps\/new\?state=[0-9a-f]+"/);
});

test("release-app tells you how to recover when Pass fails after the App was created", async () => {
  const c = ctx();
  const { deps, done } = stepHarness();
  const base = deps.exec;
  deps.exec = async (cmd, args, options) => (cmd === "pass-cli" && args[0] === "item" && args[1] === "create" ? { status: 1, stderr: "pass is down" } : base(cmd, args, options));
  const vault = new Vault(deps, { vault: "Dev", folder: c.slug });
  await assert.rejects(releaseApp.run(c, deps, { vault, rotate: false, pollIntervalMs: 1, pollLimitMs: 50 }), error => {
    assert.match(error.message, /The App sample-project-release exists on GitHub but its key wasn't stored \(.*pass is down.*\)\. Delete it at https:\/\/github\.com\/settings\/apps\/sample-project-release\/advanced, then re-run this step\./);
    assert.ok(error.cause);
    return true;
  });
  await done();
  assert.ok(!deps.calls.some(call => call.args[0] === "secret"));
  for (const call of deps.calls) assert.ok(!call.args.some(arg => arg.includes("PRIVATE KEY")), "no argument carries the PEM");
  assert.ok(!deps.logs.join("\n").includes("PRIVATE KEY"));
});

const earlierRelease = { items: [{ id: "i1", title: "release App", folder_id: "f1" }], folders: [folder("f1", "sample-project")] };

test("release-app resumes from an earlier Pass item instead of creating a second App", async () => {
  const c = ctx();
  const { deps, fetched } = stepHarness(earlierRelease);
  const opened = [];
  const base = deps.openUrl;
  deps.openUrl = url => (opened.push(url), base(url));
  const vault = new Vault(deps, { vault: "Dev", folder: c.slug });
  await releaseApp.run(c, deps, { vault, rotate: false, pollIntervalMs: 1, pollLimitMs: 50 });
  assert.match(deps.logs.join("\n"), /Resuming: the release App already exists in Pass/);
  assert.ok(!opened.some(url => url.startsWith("http://127.0.0.1")), "no manifest callback");
  assert.ok(!fetched.some(f => f.url.endsWith("/conversions")));
  assert.ok(!deps.calls.some(call => call.args[0] === "item" && call.args[1] === "create"));
  const secret = deps.calls.find(call => call.args[0] === "secret");
  assert.deepEqual(secret.args, ["secret", "set", "RELEASE_APP_PRIVATE_KEY", "--repo", "sample-owner/sample-project"]);
  assert.equal(secret.input, privateKey.trim());
  const variable = deps.calls.find(call => call.args[0] === "variable");
  assert.equal(variable.input, "Iv1.old");
  assertItemReasons(deps, { naming: ["Read the client id of the release App", "Read the private key of the release App"] });
  assert.ok(opened.includes("https://github.com/apps/sample-project-release/installations/new"));
  assert.match(deps.logs.join("\n"), /installed on sample-owner\/sample-project only/);
  for (const call of deps.calls) assert.ok(!call.args.some(arg => arg.includes("PRIVATE KEY")));
});

test("release-app resume without an App URL sets the values and says how to check the installation", async () => {
  const c = ctx();
  const { deps, fetched } = stepHarness({ ...earlierRelease, appUrl: "" });
  const vault = new Vault(deps, { vault: "Dev", folder: c.slug });
  await releaseApp.run(c, deps, { vault, rotate: false, pollIntervalMs: 1, pollLimitMs: 50 });
  assert.ok(deps.calls.some(call => call.args[0] === "secret" && call.args[1] === "set"));
  assert.ok(!fetched.some(f => f.url.endsWith("/app/installations")));
  assert.match(deps.logs.join("\n"), /no App URL.*Only select repositories/);
});

test("release-app resume stops when the App in Pass no longer exists on GitHub", async () => {
  const c = ctx();
  const { deps } = stepHarness({ ...earlierRelease, appExists: false });
  const vault = new Vault(deps, { vault: "Dev", folder: c.slug });
  await assert.rejects(releaseApp.run(c, deps, { vault, rotate: false, pollIntervalMs: 1, pollLimitMs: 50 }), /The release App in Pass no longer exists on GitHub \(HTTP 404\)/);
  assert.ok(!deps.calls.some(call => call.args[0] === "secret" || call.args[0] === "variable"));
});

const staleDeps = ({ clientId = "Iv1.current", status = 200, body = { client_id: "Iv1.current" } } = {}) => {
  const deps = stubDeps((cmd, args) => (cmd === "gh" && args[0] === "variable" && args[1] === "get" ? (clientId ? { stdout: `${clientId}\n` } : { status: 1, stderr: "variable not found" }) : {}));
  const urls = [];
  deps.fetch = async url => {
    urls.push(url);
    return { ok: status === 200, status, json: async () => body };
  };
  return { deps, urls };
};

test("release-app is stale when its App no longer exists on GitHub", async () => {
  const { deps, urls } = staleDeps({ status: 404, body: {} });
  assert.match(await releaseApp.stale(ctx(), deps), /sample-project-release no longer exists on GitHub/);
  assert.deepEqual(urls, ["https://api.github.com/apps/sample-project-release"]);
});

test("release-app is stale when the variable names another App", async () => {
  const { deps } = staleDeps({ clientId: "Iv1.old" });
  assert.match(await releaseApp.stale(ctx(), deps), /RELEASE_APP_CLIENT_ID doesn't match/);
});

test("release-app isn't stale when its App exists and matches, or when GitHub can't say", async () => {
  assert.equal(await releaseApp.stale(ctx(), staleDeps().deps), null);
  assert.equal(await releaseApp.stale(ctx(), staleDeps({ status: 500, body: {} }).deps), null);
  assert.equal(await releaseApp.stale(ctx(), staleDeps({ clientId: "" }).deps), null);
  const offline = staleDeps().deps;
  offline.fetch = async () => {
    throw new Error("network down");
  };
  assert.equal(await releaseApp.stale(ctx(), offline), null);
});
