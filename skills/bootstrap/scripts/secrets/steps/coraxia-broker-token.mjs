import { ACCOUNT_SCOPE, buildPolicies, createVerified, oneYearFrom, resolvePermissions, revokeOld, withBootstrapToken } from "../cloudflare.mjs";
import { resolveAccountId } from "../ids.mjs";

const TITLE = "Coraxia broker token";
const TOKEN_NAME = "Coraxia broker";
const PERMISSION = "Account API Tokens Write";
const TOKEN_SECRET = "CLOUDFLARE_BROKER_TOKEN";
const EMAIL_SECRET = "OWNER_EMAIL";
const LOGIN_HINT = "run pnpm exec wrangler login, then re-run this step";

async function putWorkerSecret(ctx, deps, name, value) {
  const result = await deps.exec("pnpm", ["exec", "wrangler", "secret", "put", name, "--env", "production"], { input: value, cwd: ctx.dir });
  if (result.status !== 0) throw new Error(`wrangler couldn't set ${name} (exit ${result.status}): ${LOGIN_HINT}`);
  deps.log(`Set ${name} on the production Worker.`);
}

async function askOwnerEmail(deps) {
  const email = (await deps.prompt("Owner email (the address you sign in to Access with; typed hidden): ", { hidden: true })).trim();
  if (!email.includes("@")) throw new Error("That doesn't look like an email address");
  return email;
}

async function resolveGroup(client, accountId) {
  try {
    return (await resolvePermissions(client, accountId, [PERMISSION], [ACCOUNT_SCOPE]))[0];
  } catch (error) {
    const groups = await client.get(`/accounts/${accountId}/tokens/permission_groups`);
    const candidates = groups.filter(group => /api token/i.test(group.name)).map(group => `${group.name} (${group.id}; ${group.scopes.join(", ")})`);
    throw new Error(`${error.message}. Candidates: ${candidates.join("; ") || "none with API token in the name"}`, { cause: error });
  }
}

async function resend(ctx, deps, vault, itemId) {
  deps.log("The Coraxia broker token already exists in Pass: re-sending the stored values. Use --rotate to replace the token.");
  const value = await vault.field(itemId, "token");
  const tokenId = await vault.field(itemId, "token id");
  const email = await vault.field(itemId, "owner email").catch(() => "") || (await askOwnerEmail(deps));
  await putWorkerSecret(ctx, deps, TOKEN_SECRET, value);
  await putWorkerSecret(ctx, deps, EMAIL_SECRET, email);
  finish(deps, tokenId);
}

function finish(deps, tokenId) {
  deps.log(`The Coraxia broker token id is ${tokenId}. Add it to Guardian's known tokens as "Coraxia broker".`);
}

async function run(ctx, deps, options) {
  const { vault, rotate } = options;
  const previous = await vault.find(TITLE);
  if (previous && !rotate) return resend(ctx, deps, vault, previous);
  if (!previous && rotate) deps.log(`No earlier ${TITLE} in Pass: creating one`);
  const accountId = await resolveAccountId(ctx, deps, options);
  const oldId = previous ? await vault.field(previous, "token id") : undefined;
  const email = (previous && (await vault.field(previous, "owner email").catch(() => ""))) || (await askOwnerEmail(deps));
  const expires = oneYearFrom(deps.now());

  await withBootstrapToken(deps, accountId, async client => {
    const group = await resolveGroup(client, accountId);
    const [token] = await createVerified(client, deps, accountId, [{ label: TOKEN_NAME, name: TOKEN_NAME, policies: buildPolicies([group], { accountId }) }]);
    let itemId;
    try {
      itemId = await vault.create(
        TITLE,
        [
          { name: "token", value: token.value, hidden: true },
          { name: "token id", value: token.id, hidden: false },
          { name: "expires", value: expires, hidden: false },
          { name: "owner email", value: email, hidden: true },
        ],
        `The Cloudflare account API token Coraxia's broker mints from, set as the Worker secret ${TOKEN_SECRET}. Add its token id to Guardian's known tokens as "Coraxia broker".`,
      );
    } catch (error) {
      await client.del(`/accounts/${accountId}/tokens/${token.id}`).catch(() => deps.log(`Couldn't delete token ${token.id}: revoke it in the dashboard.`));
      throw error;
    }
    try {
      await putWorkerSecret(ctx, deps, TOKEN_SECRET, token.value);
      await putWorkerSecret(ctx, deps, EMAIL_SECRET, email);
    } catch (error) {
      if (!previous) throw error;
      await vault.trash(itemId).catch(() => deps.log(`Couldn't bin the new ${TITLE} in Pass: do that by hand.`));
      await client.del(`/accounts/${accountId}/tokens/${token.id}`).catch(() => deps.log(`Couldn't delete token ${token.id}: revoke it in the dashboard.`));
      throw new Error(`${error.message}. The old token is untouched and still in use.`, { cause: error });
    }
    if (previous) {
      await vault.trash(previous);
      await revokeOld(client, deps, accountId, { [TOKEN_NAME]: oldId });
    }
    finish(deps, token.id);
  });
}

export default { name: "coraxia-broker-token", secrets: () => [], run };
