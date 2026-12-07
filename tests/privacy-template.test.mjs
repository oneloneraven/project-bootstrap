import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderReal } from "./helpers.mjs";

const dest = renderReal([]);
const read = path => readFileSync(join(dest, path), "utf8");

test("the privacy rules set what operational telemetry may contain", () => {
  const section = read("docs/privacy.md").split("## Operational telemetry")[1];
  assert.ok(section, "docs/privacy.md has an Operational telemetry section");
  for (const field of ["ray id", "method", "route template", "status", "duration", "version", "environment", "country", "error class and stack"]) {
    assert.match(section, new RegExp(field), `allows ${field}`);
  }
  for (const never of ["bodies", "credentials", "cookies", "email addresses", "IP addresses", "query strings", "user ids"]) {
    assert.match(section, new RegExp(never), `forbids ${never}`);
  }
  assert.match(section, /Legitimate interests/);
});

const telemetryRow = dir =>
  readFileSync(join(dir, "docs/data-protection.md"), "utf8").split("\n").find(line => line.startsWith("| Operational logs"));

test("a Worker project's record of processing starts with operational logs and request metrics", () => {
  const row = telemetryRow(renderReal(["cloudflare-opentofu"], { zone_name: "example.test", admin: false, turnstile: false }));
  assert.ok(row, "docs/data-protection.md has an Operational logs row");
  assert.match(row, /Legitimate interests/);
  assert.match(row, /7 days/);
});

test("a project without a Worker gets no operational logs row", () => {
  assert.equal(telemetryRow(dest), undefined);
});

test("the privacy rules cover what the code writes and leave the host's request logs to hosting", () => {
  const section = read("docs/privacy.md").split("## Operational telemetry")[1];
  assert.match(section, /own code may write/);
  assert.match(section, /host's request logs/);
  assert.match(section, /a URL never carries a secret/);
});
