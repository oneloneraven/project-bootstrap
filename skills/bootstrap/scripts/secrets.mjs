import { existsSync, realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { loadContext } from "./secrets/context.mjs";
import { realDeps } from "./secrets/deps.mjs";
import { secretsExist } from "./secrets/github.mjs";
import { checkFlagId, defaultConfigDir, resolveConfigDir } from "./secrets/ids.mjs";
import { storeThenSet } from "./secrets/order.mjs";
import { Vault } from "./secrets/vault.mjs";

export { storeThenSet };

export const STEP_NAMES = ["release-app", "board-app", "board-app-repo", "board-token", "coraxia-app", "coraxia-broker-token", "engage-promote-app", "brand-export-app", "android-keystore", "cloudflare-r2"];

const USAGE = `Usage: secrets.mjs <step> <project dir> [--vault <name>] [--rotate] [--account-id <id>] [--zone-id <id>]
Steps: ${STEP_NAMES.join(", ")}`;

async function checkTool(deps, tool, args, notInstalled, notSignedIn) {
  const { status } = await deps.exec(tool, args);
  if (status === 127) throw new Error(`${tool} is not installed: ${notInstalled}`);
  if (status !== 0) throw new Error(`${tool} is not signed in: ${notSignedIn}`);
}

const PASS_SIGN_IN = "run pass-cli login";
const AGENT_SIGN_IN =
  "PROTON_PASS_SESSION_DIR points at an automation session that isn't signed in. Sign it in again with its token, as docs/runbooks/run-secrets-on-an-automation-session.md in the plugin describes";

export async function preflight(deps, step, env = process.env) {
  await checkTool(deps, "gh", ["auth", "status"], "install it from https://cli.github.com", "run gh auth login");
  await checkTool(deps, "pass-cli", ["info"], "install the Proton Pass CLI", env.PROTON_PASS_SESSION_DIR ? AGENT_SIGN_IN : PASS_SIGN_IN);
  for (const tool of step.tools ?? []) {
    const { status } = await deps.exec(tool, ["-help"]);
    if (status === 127) throw new Error(`${tool} is not installed: install it, then re-run`);
  }
}

async function loadStep(name, steps) {
  if (steps) return steps[name];
  if (!STEP_NAMES.includes(name)) return undefined;
  const url = new URL(`./secrets/steps/${name}.mjs`, import.meta.url);
  if (!existsSync(fileURLToPath(url))) throw new Error(`Step ${name} isn't available in this version of the plugin`);
  return (await import(url)).default;
}

export async function runCli(argv, deps, { steps, configDir = defaultConfigDir() } = {}) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { vault: { type: "string", default: "Dev" }, rotate: { type: "boolean", default: false }, "account-id": { type: "string" }, "zone-id": { type: "string" } } });
  } catch {
    deps.log(USAGE);
    return 2;
  }
  let flags;
  try {
    flags = { accountId: checkFlagId("--account-id", parsed.values["account-id"]), zoneId: checkFlagId("--zone-id", parsed.values["zone-id"]) };
  } catch (error) {
    deps.log(error.message);
    return 2;
  }
  const [name, dir] = parsed.positionals;
  let step;
  try {
    step = name && dir && parsed.positionals.length === 2 ? await loadStep(name, steps) : undefined;
  } catch (error) {
    deps.log(error.message);
    return 1;
  }
  if (!step) {
    deps.log(USAGE);
    return 2;
  }
  try {
    const ctx = loadContext(dir);
    await preflight(deps, step);
    const existing = step.secrets(ctx);
    if (!parsed.values.rotate && existing.length && (await secretsExist(deps, ctx, existing))) {
      const stale = await step.stale?.(ctx, deps);
      if (!stale) {
        deps.log(`The ${name} secrets already exist. Nothing to do: re-run with --rotate to replace them.`);
        return 0;
      }
      deps.log(stale);
    }
    const vault = new Vault(deps, { vault: parsed.values.vault, folder: step.folder?.(ctx) ?? ctx.slug });
    await step.run(ctx, deps, { vault, rotate: parsed.values.rotate, accountId: flags.accountId, zoneId: flags.zoneId, configDir });
    return 0;
  } catch (error) {
    deps.log(error.message);
    return 1;
  }
}

function launchedDirectly() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (launchedDirectly()) {
  process.exitCode = await runCli(process.argv.slice(2), realDeps, { configDir: resolveConfigDir() });
}
