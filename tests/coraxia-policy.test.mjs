import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { run, environmentsFor, policyEntries } from "../skills/bootstrap/scripts/coraxia-policy.mjs";
import { STEP_NAMES } from "../skills/bootstrap/scripts/secrets.mjs";
import { saveRun } from "../skills/bootstrap/scripts/state.mjs";
import { renderReal } from "./helpers.mjs";
import { stubDeps } from "./helpers-secrets.mjs";

const ACCOUNT = "a".repeat(32);
const ZONE = "b".repeat(32);
const BOOTSTRAP = "boot-secret-token";
const ACCOUNT_SCOPE = "com.cloudflare.api.account";
const ZONE_SCOPE = "com.cloudflare.api.account.zone";
const WORKER_SCOPE = "com.cloudflare.edge.worker.script";
const cf = { zone_name: "example.test" };

function project(modules, answers) {
  const dir = renderReal(modules, answers);
  saveRun(dir, { answers: { owner: "sample-owner", name: "Sample Project", slug: "sample-project", ...answers }, modules: ["core", ...modules] });
  return dir;
}

function output(deps) {
  return deps.printed.join("\n");
}

function deps(overrides = {}) {
  const base = stubDeps();
  base.printed = [];
  base.print = line => base.printed.push(line);
  base.prompt = async () => {
    throw new Error("a prompt was asked for");
  };
  return Object.assign(base, overrides);
}

const policy = async (dir, ...flags) => {
  const d = deps();
  assert.equal(await run([dir, ...flags], d), 0);
  return { d, entries: JSON.parse(output(d))["sample-owner/sample-project"] };
};

const paths = entry => entry.workflows.map(workflow => `${workflow.path.split("/").pop()}@${workflow.ref}`);

test("a project without a beta gets production, infra, preview and plan entries from its workflows", async () => {
  const { entries } = await policy(project(["cloudflare-opentofu"], { ...cf, beta: false }));
  assert.deepEqual(Object.keys(entries).sort(), ["infra", "plan", "preview", "production"]);
  assert.deepEqual(paths(entries.production), ["deploy.yml@refs/tags/v*"]);
  assert.deepEqual(paths(entries.infra), ["infra.yml@refs/heads/main", "bootstrap-state.yml@refs/heads/main"]);
  assert.deepEqual(paths(entries.preview), ["preview.yml@refs/pull/*/merge", "preview.yml@refs/heads/main"]);
  assert.deepEqual(entries.preview.workflows.map(workflow => workflow.events), [undefined, ["pull_request"]]);
  assert.deepEqual(paths(entries.plan), ["infra.yml@refs/pull/*/merge"]);
});

test("with a beta, production is promote from main and beta is the deploy from release tags", async () => {
  const { entries, d } = await policy(project(["cloudflare-opentofu"], { ...cf, beta: true }));
  assert.deepEqual(paths(entries.production), ["promote.yml@refs/heads/main"]);
  assert.deepEqual(paths(entries.beta), ["deploy.yml@refs/tags/v*"]);
  assert.deepEqual(d.logs.filter(line => /beta/i.test(line)), []);
});

test("sync-worker-secrets joins production from main when the project has it", async () => {
  const { entries } = await policy(project(["cloudflare-opentofu"], { ...cf, beta: false, admin: true, admin_subdomain: "admin", turnstile: true }));
  assert.deepEqual(paths(entries.production), ["deploy.yml@refs/tags/v*", "sync-worker-secrets.yml@refs/heads/main"]);
});

test("the identity stack gets infra, with its rotation workflow, and plan", async () => {
  const { entries } = await policy(project(["cloudflare-identity"], {}));
  assert.deepEqual(Object.keys(entries).sort(), ["infra", "plan"]);
  assert.deepEqual(paths(entries.infra), ["infra.yml@refs/heads/main", "bootstrap-state.yml@refs/heads/main", "rotate-turnstile-secret.yml@refs/heads/main"]);
});

test("each entry lists the permissions the token definitions give it, and its policies have Cloudflare's shape", async () => {
  const dir = project(["cloudflare-opentofu"], { ...cf, beta: false, d1: true });
  const tokens = JSON.parse(readFileSync(join(dir, ".bootstrap", "cloudflare", "tokens.json"), "utf8"));
  const { entries } = await policy(dir);
  const byToken = { production: "Deploy", infra: "Infra apply", preview: "Preview", plan: "Infra plan" };
  for (const [environment, token] of Object.entries(byToken)) {
    assert.deepEqual(entries[environment].permissions, tokens.find(entry => entry.token === token).permissions, environment);
    assert.ok(entries[environment].permissions.every(name => typeof name === "string"));
    assert.ok(entries[environment].policies.length > 0);
    for (const item of entries[environment].policies) {
      assert.equal(item.effect, "allow");
      assert.ok(item.resources && typeof item.resources === "object");
      assert.ok(item.permission_groups.length > 0 && item.permission_groups.every(group => typeof group.id === "string" && group.id));
    }
    for (const file of entries[environment].workflows) assert.match(file.path, /^\.github\/workflows\/[A-Za-z0-9_.-]+\.yml$/);
  }
  assert.ok(entries.production.permissions.includes("D1 Write"));
});

test("without --resolve it asks for no token, prints placeholders, and names the repository by its own account", async () => {
  const d = deps();
  assert.equal(await run([project(["cloudflare-opentofu"], { ...cf, beta: false })], d), 0);
  const text = output(d);
  assert.match(text, /PLACEHOLDER: resolve Individual Workers Editor/);
  assert.match(text, /PLACEHOLDER-production-worker-tag/);
  assert.ok(d.logs.some(line => /placeholders/.test(line)));
  assert.doesNotMatch(text, /secrets\./);
});

test("it never writes anything: the project and the vault staging area are untouched", async () => {
  const dir = project(["cloudflare-opentofu"], { ...cf, beta: false });
  const snapshot = () =>
    readdirSync(dir, { recursive: true }).sort().map(file => `${file}:${statSync(join(dir, file)).isDirectory() ? "dir" : statSync(join(dir, file)).mtimeMs}`);
  const before = snapshot();
  await policy(dir);
  assert.deepEqual(snapshot(), before);
});

const ZONE_NAME = /^(Workers Routes|DNS|Zone |Cache Settings|Dynamic URL Redirects)/;
const groupsFor = dir =>
  [...new Set(JSON.parse(readFileSync(join(dir, ".bootstrap", "cloudflare", "tokens.json"), "utf8")).flatMap(token => token.permissions))].map((name, index) => ({
    id: `${index}`.padStart(32, "0"),
    name,
    scopes: [name === "Individual Workers Editor" ? WORKER_SCOPE : ZONE_NAME.test(name) ? ZONE_SCOPE : ACCOUNT_SCOPE],
  }));

function resolving({ scripts = [], groups } = {}) {
  const log = [];
  const uploads = [];
  const subdomains = {};
  const d = deps({
    prompt: async (question, options) => {
      assert.equal(options?.hidden, true);
      return BOOTSTRAP;
    },
    fetch: async (url, init) => {
      const path = new URL(url).pathname.replace("/client/v4", "");
      const method = init?.method ?? "GET";
      log.push(`${method} ${path}`);
      assert.equal(init.headers.Authorization, `Bearer ${BOOTSTRAP}`);
      const upload = method === "PUT" && path.match(/\/workers\/scripts\/([^/]+)$/);
      if (upload) {
        const metadata = JSON.parse(await init.body.get("metadata").text());
        const source = await init.body.get(metadata.main_module).text();
        uploads.push({ name: upload[1], metadata, source });
        return { ok: true, status: 200, json: async () => ({ success: true, errors: [], result: { id: upload[1], tag: `new-${upload[1]}`.padEnd(32, "0") } }) };
      }
      const subdomain = method === "POST" && path.match(/\/workers\/scripts\/([^/]+)\/subdomain$/);
      if (subdomain) subdomains[subdomain[1]] = JSON.parse(init.body);
      const result = path.endsWith("/tokens/verify") ? { id: "self" } : path.endsWith("/permission_groups") ? groups : path.endsWith("/workers/scripts") ? scripts : {};
      return { ok: true, status: 200, json: async () => ({ success: true, errors: [], result }) };
    },
  });
  return { d, log, uploads, subdomains };
}

test("with --resolve it reads permission groups and Worker tags, creates nothing when the Workers exist, and deletes the one-off token", async () => {
  const dir = project(["cloudflare-opentofu"], { ...cf, beta: false });
  const scripts = ["preview", "production"].map(env => ({ id: `sample-project-${env}`, tag: `tag-of-${env}`.padEnd(32, "0") }));
  const { d, log } = resolving({ scripts, groups: groupsFor(dir) });
  assert.equal(await run([dir, "--resolve", "--account-id", ACCOUNT, "--zone-id", ZONE], d), 0);
  assert.ok(log.every(call => /^(GET|DELETE) /.test(call) || /^POST .*\/workers\/scripts\/[^/]+\/subdomain$/.test(call)), log.join("\n"));
  assert.ok(log.includes("DELETE /accounts/" + ACCOUNT + "/tokens/self"));
  const entries = JSON.parse(output(d))["sample-owner/sample-project"];
  assert.doesNotMatch(output(d), /PLACEHOLDER/);
  assert.doesNotMatch(output(d), new RegExp(BOOTSTRAP));
  const deploy = entries.production.policies;
  const workerPolicy = deploy.find(item => Object.values(item.resources)[0] && typeof Object.values(item.resources)[0] === "object");
  assert.deepEqual(workerPolicy.resources, { [`${ACCOUNT_SCOPE}.${ACCOUNT}`]: { [`${WORKER_SCOPE}.tag-of-production`.padEnd(WORKER_SCOPE.length + 33, "0")]: "*" } });
  assert.ok(deploy.some(item => `${ZONE_SCOPE}.${ZONE}` in item.resources));
  assert.ok(deploy.some(item => `${ACCOUNT_SCOPE}.${ACCOUNT}` in item.resources && typeof item.resources[`${ACCOUNT_SCOPE}.${ACCOUNT}`] === "string"));
  assert.ok(entries.plan.policies.every(item => !(`${WORKER_SCOPE}` in item.resources)));
});

test("a Worker that doesn't exist yet is created as an inert stub, so its tag resolves", async () => {
  const dir = project(["cloudflare-opentofu"], { ...cf, beta: false });
  const scripts = [{ id: "sample-project-preview", tag: "tag-of-preview".padEnd(32, "0") }];
  const { d, log, uploads } = resolving({ scripts, groups: groupsFor(dir) });
  assert.equal(await run([dir, "--resolve", "--account-id", ACCOUNT, "--zone-id", ZONE], d), 0);
  assert.deepEqual(uploads.map(upload => upload.name), ["sample-project-production"]);
  const [stub] = uploads;
  assert.deepEqual(Object.keys(stub.metadata).sort(), ["compatibility_date", "main_module"]);
  assert.match(stub.source, /status: 404/);
  assert.doesNotMatch(output(d), /PLACEHOLDER/);
  assert.match(output(d), new RegExp(`${WORKER_SCOPE.replaceAll(".", "\\.")}\\.new-sample-project-production`));
  assert.ok(d.logs.some(line => /Created sample-project-production as an inert stub/.test(line)));
  assert.ok(log.includes("DELETE /accounts/" + ACCOUNT + "/tokens/self"));
});

test("the preview Worker gets workers.dev and preview URLs turned on, whether it was just created or already existed", async () => {
  for (const scripts of [[], [{ id: "sample-project-preview", tag: "tag-of-preview".padEnd(32, "0") }]]) {
    const dir = project(["cloudflare-opentofu"], { ...cf, beta: false });
    const { d, subdomains } = resolving({ scripts, groups: groupsFor(dir) });
    assert.equal(await run([dir, "--resolve", "--account-id", ACCOUNT, "--zone-id", ZONE], d), 0);
    assert.deepEqual(subdomains, { "sample-project-preview": { enabled: true, previews_enabled: true } });
    assert.ok(d.logs.some(line => /Turned on workers\.dev and preview URLs for sample-project-preview/.test(line)));
  }
});

test("a permission that resolves to no group stops the run before anything is printed", async () => {
  const dir = project(["cloudflare-opentofu"], { ...cf, beta: false });
  const { d } = resolving({ groups: groupsFor(dir).filter(group => group.name !== "DNS Write") });
  await assert.rejects(run([dir, "--resolve", "--account-id", ACCOUNT, "--zone-id", ZONE], d), /DNS Write/);
  assert.deepEqual(d.printed, []);
});

test("an id that isn't 32 hexadecimal characters is refused", async () => {
  const dir = project(["cloudflare-opentofu"], { ...cf, beta: false });
  await assert.rejects(run([dir, "--account-id", "bad"], deps()), /32 hexadecimal/);
});

test("setup no longer has a step that creates the Deploy, Infra apply, Preview or Infra plan token", () => {
  assert.ok(!STEP_NAMES.includes("cloudflare-tokens"));
  const steps = readdirSync(new URL("../skills/bootstrap/scripts/secrets/steps", import.meta.url));
  assert.ok(!steps.includes("cloudflare-tokens.mjs"));
  assert.deepEqual(STEP_NAMES.filter(name => name.startsWith("cloudflare")), ["cloudflare-r2"]);
});

test("environmentsFor maps each token definition to its Coraxia environments", () => {
  const ctx = { dir: project(["cloudflare-opentofu"], { ...cf, beta: true }), answers: { beta: true } };
  assert.deepEqual(environmentsFor(ctx, "Deploy").map(item => item.environment), ["production", "beta"]);
  assert.deepEqual(environmentsFor(ctx, "Infra apply").map(item => item.environment), ["infra"]);
  assert.deepEqual(environmentsFor(ctx, "Preview").map(item => item.environment), ["preview"]);
  assert.deepEqual(environmentsFor(ctx, "Infra plan").map(item => item.environment), ["plan"]);
  assert.deepEqual(environmentsFor(ctx, "Something else"), []);
  assert.equal(typeof policyEntries, "function");
});
