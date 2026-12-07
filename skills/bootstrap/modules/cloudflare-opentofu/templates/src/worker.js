import { withErrorBoundary } from "./lib/log.js";

/** @typedef {{ ASSETS: { fetch: (request: Request) => Promise<Response> }, APP_ENV: string, RELEASE_VERSION?: string }} Env */

/** @param {URL} url */
const routeOf = ({ pathname }) => (pathname === "/api/health" ? "/api/health" : "assets");

/**
 * @param {Request} request
 * @param {Env} env
 * @returns {Promise<Response>}
 */
async function handle(request, env) {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/health") {
    return Response.json(
      { ok: true, environment: env.APP_ENV, version: env.RELEASE_VERSION ?? "unreleased" },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
  return env.ASSETS.fetch(request);
}

export default { fetch: withErrorBoundary(handle, routeOf) };
