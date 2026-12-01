#!/usr/bin/env node
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import { buildPolicies, resolvePermissions, withBootstrapToken, WORKER_SCOPE } from "./secrets/cloudflare.mjs";
import { loadContext, readRenderedJson } from "./secrets/context.mjs";
import { realDeps } from "./secrets/deps.mjs";
import { checkFlagId, resolveAccountId, resolveConfigDir, resolveZoneId } from "./secrets/ids.mjs";
import { previewUrlEnvs, scriptNames } from "./secrets/workers.mjs";

const PULL_REQUEST = "refs/pull/*/merge";
const MAIN = "refs/heads/main";
const TAGS = "refs/tags/v*";
const STACK_MODULES = ["cloudflare-opentofu", "cloudflare-identity", "cloudflare-zone"];
const ZONE_PERMISSIONS = /^(Workers Routes|DNS|Zone |Cache Settings|Dynamic URL Redirects)/;

const stackModule = ctx => STACK_MODULES.find(name => ctx.modules.includes(name)) ?? STACK_MODULES[0];
const readTokens = ctx => readRenderedJson(ctx, ".bootstrap/cloudflare/tokens.json", stackModule(ctx));

/**
 * The environments each token definition stands for, and the workflows and refs each environment lets in.
 * A workflow is listed only when the repository has it.
 */
export function environmentsFor(ctx, tokenName) {
  const beta = Boolean(ctx.answers.beta);
  const has = file => existsSync(join(ctx.dir, ".github", "workflows", file));
  const entry = (...rules) => rules.filter(([file]) => has(file)).map(([file, ref, events]) => ({ path: `.github/workflows/${file}`, ref, ...(events && { events }) }));
  if (tokenName === "Deploy") {
    const production = beta
      ? entry(["promote.yml", MAIN], ["sync-worker-secrets.yml", MAIN])
      : entry(["deploy.yml", TAGS], ["promote.yml", MAIN], ["sync-worker-secrets.yml", MAIN]);
    return [
      { environment: "production", workflows: production },
      ...(beta ? [{ environment: "beta", workflows: entry(["deploy.yml", TAGS]) }] : []),
    ];
  }
  if (tokenName === "Infra apply") {
    return [{ environment: "infra", workflows: entry(["infra.yml", MAIN], ["bootstrap-state.yml", MAIN], ["rotate-turnstile-secret.yml", MAIN]) }];
  }
  if (tokenName === "Preview") return [{ environment: "preview", workflows: entry(["preview.yml", PULL_REQUEST], ["preview.yml", MAIN, ["pull_request"]]) }];
  if (tokenName === "Infra plan") return [{ environment: "plan", workflows: entry(["infra.yml", PULL_REQUEST]) }];
  return [];
}

function placeholderPolicies(names, { accountId, zoneId, workers }) {
  const account = `com.cloudflare.api.account.${accountId}`;
  const placeholders = list => list.map(name => ({ id: `PLACEHOLDER: resolve ${name}` }));
  const worker = names.filter(name => name === "Individual Workers Editor");
  const zone = names.filter(name => name !== "Individual Workers Editor" && ZONE_PERMISSIONS.test(name));
  const rest = names.filter(name => !worker.includes(name) && !zone.includes(name));
  return [
    rest.length && { effect: "allow", resources: { [account]: "*" }, permission_groups: placeholders(rest) },
    zone.length && { effect: "allow", resources: { [`com.cloudflare.api.account.zone.${zoneId}`]: "*" }, permission_groups: placeholders(zone) },
    worker.length && {
      effect: "allow",
      resources: { [account]: Object.fromEntries(workers.map(tag => [`${WORKER_SCOPE}.${tag}`, "*"])) },
      permission_groups: placeholders(worker),
    },
  ].filter(Boolean);
}

/**
 * The policy entries for a repository, in the shape of the vault's policies file.
 * @param {{ repo: string, dir: string, answers: Record<string, unknown> }} ctx
 * @param {object[]} tokens the repository's token definitions
 * @param {{ accountId: string, zoneId: string, groups?: Map<string, { id: string, scope: string }>, tags?: Record<string, string> }} resolved
 */
export function policyEntries(ctx, tokens, { accountId, zoneId, groups, tags = {} }) {
  const entries = {};
  for (const token of tokens) {
    const tagFor = env => tags[env] ?? `PLACEHOLDER-${env}-worker-tag`;
    const workers = (token.workers ?? []).map(tagFor);
    const policies = groups
      ? buildPolicies(token.permissions.map(name => groups.get(name)), { accountId, zoneId, scriptTags: workers })
      : placeholderPolicies(token.permissions, { accountId, zoneId, workers });
    for (const { environment, workflows } of environmentsFor(ctx, token.token)) {
      if (workflows.length === 0) continue;
      entries[environment] = { workflows, permissions: token.permissions, policies };
    }
  }
  return { [ctx.repo]: entries };
}

// A policy can only name a Worker by its tag, and a Worker has no tag until it exists, so the first deploy needs one.
function stubWorker() {
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify({ main_module: "worker.js", compatibility_date: "2026-10-01" })], { type: "application/json" }));
  form.append("worker.js", new Blob(["export default { async fetch() { return new Response(null, { status: 404 }); } };\n"], { type: "application/javascript+module" }), "worker.js");
  return form;
}

async function resolveLive(ctx, tokens, deps, options) {
  const accountId = await resolveAccountId(ctx, deps, options);
  const zoneId = tokens.some(token => token.zone) ? await resolveZoneId(ctx, deps, options) : "PLACEHOLDER-zone-id";
  const envs = [...new Set(tokens.flatMap(token => token.workers ?? []))];
  const names = scriptNames(ctx, envs);
  return withBootstrapToken(deps, accountId, async client => {
    const scripts = envs.length ? await client.get(`/accounts/${accountId}/workers/scripts`) : [];
    const tags = Object.fromEntries(envs.flatMap(env => (scripts.find(script => script.id === names[env])?.tag ? [[env, scripts.find(script => script.id === names[env]).tag]] : [])));
    for (const env of envs.filter(name => !tags[name])) {
      tags[env] = (await client.putForm(`/accounts/${accountId}/workers/scripts/${encodeURIComponent(names[env])}`, stubWorker())).tag;
      deps.log(`Created ${names[env]} as an inert stub (no routes or bindings; it answers 404) so its tag resolves. Its first deploy replaces it and keeps the tag.`);
    }
    for (const env of previewUrlEnvs(ctx, envs)) {
      await client.post(`/accounts/${accountId}/workers/scripts/${encodeURIComponent(names[env])}/subdomain`, { enabled: true, previews_enabled: true });
      deps.log(`Turned on workers.dev and preview URLs for ${names[env]}, so pull request previews get a URL.`);
    }
    const wanted = [...new Set(tokens.flatMap(token => token.permissions))];
    const resolved = await resolvePermissions(client, accountId, wanted);
    return { accountId, zoneId, groups: new Map(wanted.map((name, index) => [name, resolved[index]])), tags };
  });
}

/**
 * Prints the repository's Coraxia policy entries for the maintainer to add to the vault's policies file. It never
 * writes the vault. Without --resolve the permission-group ids and Worker tags are placeholders, and no token is asked for.
 */
export async function run(argv, deps = realDeps, { configDir } = {}) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { resolve: { type: "boolean", default: false }, "account-id": { type: "string" }, "zone-id": { type: "string" } },
  });
  if (positionals.length !== 1) {
    deps.log("Usage: coraxia-policy.mjs <project dir> [--resolve] [--account-id <id>] [--zone-id <id>]");
    return 2;
  }
  const ctx = loadContext(positionals[0]);
  const tokens = readTokens(ctx);
  const options = { accountId: checkFlagId("--account-id", values["account-id"]), zoneId: checkFlagId("--zone-id", values["zone-id"]), configDir };
  const resolved = values.resolve
    ? await resolveLive(ctx, tokens, deps, options)
    : { accountId: options.accountId ?? "PLACEHOLDER-account-id", zoneId: options.zoneId ?? "PLACEHOLDER-zone-id" };
  const entries = policyEntries(ctx, tokens, resolved);
  deps.print(JSON.stringify(entries, null, 2));
  deps.log(
    values.resolve
      ? "Add this to the vault's policies file, check it with Coraxia's scripts/policies.mjs, then store it with wrangler secret put."
      : "Permission-group ids and Worker tags are placeholders: run this again with --resolve, or resolve them in the vault, before storing the policies.",
  );
  return 0;
}

function launchedDirectly() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (launchedDirectly()) {
  const deps = { ...realDeps, log: line => console.error(line), print: line => console.log(line) };
  try {
    process.exitCode = await run(process.argv.slice(2), deps, { configDir: resolveConfigDir() });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
