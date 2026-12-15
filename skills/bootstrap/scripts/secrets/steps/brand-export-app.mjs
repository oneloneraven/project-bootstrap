import { randomBytes } from "node:crypto";
import { appSettingsUrl, buildManifest, convertManifest, fetchApp, installationRepos, newAppUrl, ownerType, publicApp, waitForCallback } from "../github-app.mjs";
import { getVariable, setSecret, setVariable } from "../github.mjs";
import { storeAppThenSet } from "../order.mjs";

const SECRET = "BRAND_EXPORT_APP_PRIVATE_KEY";
const VARIABLE = "BRAND_EXPORT_APP_CLIENT_ID";
const TITLE = "brand export App";
const PERMISSIONS = { contents: "write", pull_requests: "write" };

const appName = ctx => `${ctx.owner}-brand-export`;

async function checkInstallation(ctx, deps, app, { pollIntervalMs, pollLimitMs }) {
  const { selection, names } = await installationRepos(deps, ctx.owner, app, {
    intervalMs: pollIntervalMs,
    limitMs: pollLimitMs,
    notInstalledHint: `install it on ${ctx.repo} and the websites it exports to, then re-run this step`,
  });
  if (selection !== "selected" || !names.includes(ctx.repo)) {
    deps.log(`The App can see ${selection === "all" ? "all repositories" : names.join(", ") || "no repositories"}. In its installation settings choose "Only select repositories" and pick ${ctx.repo} and the websites it exports to.`);
    throw new Error(`The brand export App's installation must be on selected repositories, including ${ctx.repo}`);
  }
  deps.log(`The brand export App is installed on ${names.join(", ")}. Check that's ${ctx.repo} and the websites it exports to, and nothing else.`);
}

function promptInstall(ctx, deps, htmlUrl) {
  deps.log(`Install the App with "Only select repositories": pick ${ctx.repo} and the websites it exports to.`);
  deps.openUrl(`${htmlUrl}/installations/new`);
}

async function resume(ctx, deps, vault, itemId, options) {
  deps.log("Resuming: the brand export App already exists in Pass");
  const clientId = await vault.field(itemId, "client id");
  const pem = await vault.field(itemId, "private key");
  const htmlUrl = await vault.field(itemId, "App URL").catch(() => "");
  const existing = await fetchApp(deps, { clientId, pem });
  if (!existing.ok) throw new Error(`The brand export App in Pass no longer exists on GitHub (HTTP ${existing.status}): move the Pass item to the bin, then re-run`);
  await setSecret(deps, ctx.repo, SECRET, pem);
  await setVariable(deps, ctx.repo, VARIABLE, clientId);
  if (htmlUrl) promptInstall(ctx, deps, htmlUrl);
  await checkInstallation(ctx, deps, { clientId, pem }, options);
}

// The secret and variable outlive a deleted App, so check the App they name is still the one on GitHub.
async function stale(ctx, deps) {
  const clientId = await getVariable(deps, ctx.repo, VARIABLE);
  if (!clientId) return null;
  const app = await publicApp(deps, appName(ctx)).catch(() => ({ status: 0 }));
  if (app.status === 404) return `The brand export App ${appName(ctx)} no longer exists on GitHub: creating a new one.`;
  if (app.clientId && app.clientId !== clientId) return `${VARIABLE} doesn't match the brand export App ${appName(ctx)} on GitHub: creating a new one.`;
  return null;
}

async function run(ctx, deps, { vault, rotate, pollIntervalMs, pollLimitMs }) {
  const options = { pollIntervalMs, pollLimitMs };
  if (rotate) {
    deps.log(`brand-export-app can't rotate: GitHub has no API to make a new App key. Generate one in the App's settings, store it in Pass and set ${SECRET} on ${ctx.repo}.`);
    return;
  }
  const earlier = await vault.find(TITLE);
  if (earlier) return resume(ctx, deps, vault, earlier, options);
  const type = await ownerType(deps, ctx.owner);
  const state = randomBytes(16).toString("hex");
  const { code } = await waitForCallback(deps, state, {
    manifestFor: redirectUrl => buildManifest({ name: `${ctx.owner}-brand-export`, url: `https://github.com/${ctx.repo}`, permissions: PERMISSIONS }, redirectUrl),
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
    note: `GitHub App ${app.htmlUrl}. The private key is the GitHub secret ${SECRET} on ${ctx.repo}; the client id is its repository variable ${VARIABLE}.`,
    secrets: [{ name: SECRET, value: app.pem }],
    variables: [{ name: VARIABLE, value: app.clientId }],
  });
  promptInstall(ctx, deps, app.htmlUrl);
  await checkInstallation(ctx, deps, app, options);
}

export default { name: "brand-export-app", secrets: () => [{ name: SECRET }], stale, run };
