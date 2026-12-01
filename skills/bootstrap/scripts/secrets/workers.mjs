import { readFileSync } from "node:fs";
import { join } from "node:path";

function wranglerConfig(dir) {
  const file = join(dir, "wrangler.jsonc");
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return {};
  }
  try {
    return JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));
  } catch (error) {
    throw new Error(`Can't read the Worker names from ${file} (${error.message}): only whole-line comments are supported, so move any trailing comment onto its own line and remove trailing commas`);
  }
}

export function scriptNames(ctx, envs) {
  const config = wranglerConfig(ctx.dir);
  const base = config.name ?? ctx.slug;
  return Object.fromEntries(envs.map(env => [env, config.env?.[env]?.name ?? `${base}-${env}`]));
}

// The environments whose wrangler config serves workers.dev and preview URLs; Cloudflare keeps both off until asked.
export function previewUrlEnvs(ctx, envs) {
  const config = wranglerConfig(ctx.dir);
  return envs.filter(env => config.env?.[env]?.workers_dev === true && config.env?.[env]?.preview_urls === true);
}
