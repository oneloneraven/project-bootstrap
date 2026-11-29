import { cfClient, isHexId } from "../cloudflare.mjs";
import { resolveAccountId } from "../ids.mjs";

const TITLE = "Coraxia broker token";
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

async function askBrokerToken(deps) {
  const token = (await deps.prompt("Paste the Coraxia broker token you made in the dashboard (the long value from the Copy button, not the token ID): ", { hidden: true })).trim();
  if (!token) throw new Error("No broker token pasted");
  if (isHexId(token.toLowerCase())) throw new Error("That looks like a token ID, not the token: paste the long value from the Copy button");
  return token;
}

async function inspect(deps, accountId, token) {
  const client = cfClient(deps, token);
  const self = await client.get(`/accounts/${accountId}/tokens/verify`).catch(error => {
    throw new Error(`${error.message}: the broker token didn't verify, so nothing was stored`, { cause: error });
  });
  if (self.status !== "active") throw new Error(`The broker token is ${self.status ?? "not active"}, not active: nothing was stored`);
  const details = await client.get(`/accounts/${accountId}/tokens/${self.id}`).catch(() => undefined);
  if (details) {
    const groups = (details.policies ?? []).flatMap(policy => (policy.permission_groups ?? []).map(group => group.name));
    if (groups.length !== 1 || !/api tokens/i.test(groups[0])) {
      throw new Error(`The broker token must hold only the Account API Tokens permission, but holds: ${groups.join(", ") || "nothing"}. Nothing was stored`);
    }
    deps.log(`Its one permission is ${groups[0]}.`);
  } else {
    deps.log("Couldn't read the token's permissions back: check in the dashboard that it holds only Account API Tokens: Edit.");
  }
  const expires = details?.expires_on ?? self.expires_on ?? "no expiry";
  deps.log(`Verified the broker token ${details?.name ?? "(name unknown)"} (id ${self.id}), expiring ${expires}. Check these are what you meant.`);
  return { client, id: self.id, expires };
}

function finish(deps, tokenId) {
  deps.log(`The Coraxia broker token id is ${tokenId}. Add it to Guardian's known tokens as "Coraxia broker".`);
}

async function resend(ctx, deps, vault, itemId) {
  deps.log("The Coraxia broker token already exists in Pass: re-sending the stored values. Use --rotate to replace the token.");
  const value = await vault.field(itemId, "token");
  const tokenId = await vault.field(itemId, "token id");
  const email = (await vault.field(itemId, "owner email").catch(() => "")) || (await askOwnerEmail(deps));
  await putWorkerSecret(ctx, deps, TOKEN_SECRET, value);
  await putWorkerSecret(ctx, deps, EMAIL_SECRET, email);
  finish(deps, tokenId);
}

async function run(ctx, deps, options) {
  const { vault, rotate } = options;
  const previous = await vault.find(TITLE);
  if (previous && !rotate) return resend(ctx, deps, vault, previous);
  if (!previous && rotate) deps.log(`No earlier ${TITLE} in Pass: creating one`);
  const accountId = await resolveAccountId(ctx, deps, options);
  const oldId = previous ? await vault.field(previous, "token id") : undefined;
  const email = (previous && (await vault.field(previous, "owner email").catch(() => ""))) || (await askOwnerEmail(deps));
  const token = await askBrokerToken(deps);
  const { client, id, expires } = await inspect(deps, accountId, token);
  if (id === oldId) throw new Error("That is the token already in Pass: make a new one in the dashboard to rotate");

  const itemId = await vault.create(
    TITLE,
    [
      { name: "token", value: token, hidden: true },
      { name: "token id", value: id, hidden: false },
      { name: "expires", value: expires, hidden: false },
      { name: "owner email", value: email, hidden: true },
    ],
    `The Cloudflare account API token Coraxia's broker mints from, made in the dashboard and set as the Worker secret ${TOKEN_SECRET}. Add its token id to Guardian's known tokens as "Coraxia broker".`,
  );
  try {
    await putWorkerSecret(ctx, deps, TOKEN_SECRET, token);
    await putWorkerSecret(ctx, deps, EMAIL_SECRET, email);
  } catch (error) {
    if (!previous) throw error;
    await vault.trash(itemId).catch(() => deps.log(`Couldn't bin the new ${TITLE} in Pass: do that by hand.`));
    throw new Error(`${error.message}. The old token is untouched and still in use; delete the new one (${id}) in the dashboard.`, { cause: error });
  }
  if (previous) {
    try {
      await client.del(`/accounts/${accountId}/tokens/${oldId}`);
      deps.log("Deleted the old Coraxia broker token.");
    } catch (error) {
      deps.log(`Couldn't delete the old Coraxia broker token ${oldId} (${error.message}): delete it in the dashboard.`);
    }
    await vault.trash(previous);
  }
  finish(deps, id);
}

export default { name: "coraxia-broker-token", secrets: () => [], run };
