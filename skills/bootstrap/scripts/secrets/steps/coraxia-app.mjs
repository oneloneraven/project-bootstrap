import { createPrivateKey, randomBytes } from "node:crypto";
import { appSettingsUrl, awaitInstallation, buildManifest, convertManifest, fetchApp, newAppUrl, ownerType, waitForCallback } from "../github-app.mjs";
import { storeAppThenSet } from "../order.mjs";

const TITLE = "Coraxia App";
const WORKER_SECRET = "GITHUB_APP_PRIVATE_KEY";
const PERMISSIONS = { actions: "read", contents: "read", metadata: "read" };
const LOGIN_HINT = "run pnpm exec wrangler login, then re-run this step";

export function toPkcs8(pem) {
  return createPrivateKey(pem).export({ type: "pkcs8", format: "pem" });
}

async function putWorkerSecret(ctx, deps, pem) {
  const result = await deps.exec("pnpm", ["exec", "wrangler", "secret", "put", WORKER_SECRET, "--env", "production"], { input: toPkcs8(pem), cwd: ctx.dir });
  if (result.status !== 0) {
    throw new Error(`wrangler couldn't set ${WORKER_SECRET} (exit ${result.status}): ${LOGIN_HINT}. The App and its key are safe in Pass.`);
  }
  deps.log(`Set ${WORKER_SECRET} on the production Worker.`);
}

async function checkInstallation(ctx, deps, app, { pollIntervalMs, pollLimitMs }) {
  const installation = await awaitInstallation(deps, ctx.owner, app, {
    intervalMs: pollIntervalMs,
    limitMs: pollLimitMs,
    notInstalledHint: `install it on ${ctx.owner} with "All repositories", then re-run this step`,
  });
  if (installation.repository_selection !== "all") {
    deps.log(`The App is installed on selected repositories only. Choose All repositories in its installation settings.`);
    throw new Error(`The Coraxia App's installation must cover all repositories of ${ctx.owner}`);
  }
  deps.log(`The Coraxia App is installed on all of ${ctx.owner}'s repositories.`);
}

function finish(deps, id) {
  deps.log(`The Coraxia App id is ${id}. Give it to the agent to set as GITHUB_APP_ID.`);
}

async function resume(ctx, deps, vault, itemId, options) {
  deps.log("The Coraxia App already exists in Pass: not creating a second one. Re-sending its key to the Worker and re-checking the installation.");
  const pem = await vault.field(itemId, "private key");
  const clientId = await vault.field(itemId, "client id");
  const id = await vault.field(itemId, "App id");
  const htmlUrl = await vault.field(itemId, "App URL").catch(() => "");
  const existing = await fetchApp(deps, { clientId, pem });
  if (!existing.ok) throw new Error(`The Coraxia App in Pass no longer exists on GitHub (HTTP ${existing.status}): move the Pass item to the bin, then re-run`);
  await putWorkerSecret(ctx, deps, pem);
  if (htmlUrl) {
    deps.log(`Install the App on ${ctx.owner} if it isn't yet: choose "All repositories".`);
    deps.openUrl(`${htmlUrl}/installations/new`);
  }
  await checkInstallation(ctx, deps, { clientId, pem }, options);
  finish(deps, id);
}

async function run(ctx, deps, { vault, rotate, pollIntervalMs, pollLimitMs }) {
  const options = { pollIntervalMs, pollLimitMs };
  if (rotate) {
    deps.log(`coraxia-app can't rotate: GitHub has no API to make a new App key. Generate one in the App's settings, then store it in Pass and run: pnpm exec wrangler secret put ${WORKER_SECRET} --env production, with the key converted to PKCS#8 (openssl pkcs8 -topk8 -nocrypt -in key.pem).`);
    return;
  }
  const earlier = await vault.find(TITLE);
  if (earlier) return resume(ctx, deps, vault, earlier, options);
  const type = await ownerType(deps, ctx.owner);
  const state = randomBytes(16).toString("hex");
  const { code } = await waitForCallback(deps, state, {
    manifestFor: redirectUrl => buildManifest({ name: `${ctx.owner}-coraxia`, url: `https://github.com/${ctx.owner}/coraxia`, permissions: PERMISSIONS }, redirectUrl),
    actionUrl: newAppUrl(type, ctx.owner, state),
    onListening: ({ url }) => {
      deps.log(`Opening your browser: click "Create GitHub App" when GitHub asks.`);
      deps.openUrl(url);
    },
  });
  const app = await convertManifest(deps, code);
  await storeAppThenSet(deps, vault, ctx, app, appSettingsUrl(type, ctx.owner, app.slug), {
    title: TITLE,
    fields: [
      { name: "App id", value: String(app.id), hidden: false },
      { name: "client id", value: app.clientId, hidden: false },
      { name: "private key", value: app.pem, hidden: true },
      { name: "App URL", value: app.htmlUrl, hidden: false },
    ],
    note: `GitHub App ${app.htmlUrl}. The private key is the Worker secret ${WORKER_SECRET}, in PKCS#8 form.`,
    secrets: [],
  });
  await putWorkerSecret(ctx, deps, app.pem);
  deps.log(`Install the App on ${ctx.owner}: choose "All repositories".`);
  deps.openUrl(`${app.htmlUrl}/installations/new`);
  await checkInstallation(ctx, deps, app, options);
  finish(deps, app.id);
}

export default { name: "coraxia-app", secrets: () => [], folder: ctx => ctx.owner, run };
