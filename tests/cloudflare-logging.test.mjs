import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderReal } from "./helpers.mjs";

const extra = { zone_name: "example.test", turnstile: false };
const plain = renderReal(["cloudflare-opentofu"], { ...extra, admin: false });
const withAdmin = renderReal(["cloudflare-opentofu"], { ...extra, admin: true, admin_subdomain: "admin" });
const read = (dir, path) => readFileSync(join(dir, path), "utf8");

test("every Worker gets the logging module, its tests and the error boundary", () => {
  for (const dir of [plain, withAdmin]) {
    assert.match(read(dir, "src/lib/log.js"), /const ALLOWED_FIELDS = new Set/);
    assert.match(read(dir, "test/lib/log.test.js"), /a field outside the allowlist is dropped/);
    assert.match(read(dir, "src/worker.js"), /export default \{ fetch: withErrorBoundary\(handle, routeOf\) \}/);
  }
});

test("the allowlist holds only the fields the privacy rules allow", () => {
  const list = read(plain, "src/lib/log.js").match(/new Set\(\[([^\]]+)\]\)/)[1];
  const fields = [...list.matchAll(/"([^"]+)"/g)].map(([, field]) => field).sort();
  assert.deepEqual(
    fields,
    ["country", "durationMs", "environment", "error", "event", "level", "method", "ray", "ref", "route", "status", "version"],
  );
});

test("the coding standards carry the logging rules and keep secrets out of URLs", () => {
  const standards = read(plain, "docs/coding-standards.md");
  assert.match(standards, /Logs go through `src\/lib\/log\.js`/);
  assert.match(standards, /docs\/privacy\.md#operational-telemetry/);
  assert.match(standards, /No secret in a URL/);
});

test("Workers Logs stay on, including the host's invocation logs", () => {
  const wrangler = read(plain, "wrangler.jsonc");
  assert.match(wrangler, /"observability": \{\s*"enabled": true\s*\}/);
  assert.doesNotMatch(wrangler, /invocation_logs/);
});

const jsonc = text => JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));

test("every wrangler environment binds the request metrics dataset", () => {
  for (const beta of [false, true]) {
    const dir = renderReal(["cloudflare-opentofu"], { ...extra, admin: false, beta });
    const config = jsonc(read(dir, "wrangler.jsonc"));
    const scopes = { top: config, ...config.env, previews: config.env.preview.previews };
    for (const [name, scope] of Object.entries(scopes)) {
      assert.deepEqual(scope.analytics_engine_datasets, [{ binding: "REQUESTS", dataset: "sample_project_requests" }], name);
    }
    assert.equal("beta" in config.env, beta);
  }
});

test("every Worker gets the metrics module and its tests", () => {
  for (const dir of [plain, withAdmin]) {
    assert.match(read(dir, "src/lib/metrics.js"), /indexes: \[environment\], blobs: \[route, method, environment, version\], doubles: \[status, durationMs\]/);
    assert.match(read(dir, "test/lib/metrics.test.js"), /exactly the agreed fields/);
    assert.match(read(dir, "src/lib/log.js"), /recordRequest\(env,/);
  }
});
