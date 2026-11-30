// Stops a plan that would create zone baseline resources the zone already has.
// Usage: node scripts/zone-preflight.mjs <plan.json>, from `tofu show -json`. Needs CLOUDFLARE_API_TOKEN to read the zone.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CF_BASE = "https://api.cloudflare.com/client/v4";
const DNSSEC_TAKEN = new Set(["active", "pending"]);

const isCreate = change => change.actions.length === 1 && change.actions[0] === "create" && !change.importing;

function resourcesIn(module) {
  return [...(module?.resources ?? []), ...(module?.child_modules ?? []).flatMap(resourcesIn)];
}

function recordId(importId) {
  return String(importId).split("/").at(-1);
}

/**
 * The resources in a plan that it creates outright (not imports, updates or replacements) and the zone
 * baseline cares about, with the CAA record ids this stack already manages or is adopting.
 * @param {object} plan the JSON from `tofu show -json`
 */
export function baselineCreates(plan) {
  const changes = plan.resource_changes ?? [];
  const managedCaa = new Set([
    ...resourcesIn(plan.prior_state?.values?.root_module)
      .filter(resource => resource.type === "cloudflare_dns_record" && resource.values?.type === "CAA")
      .map(resource => resource.values.id),
    ...changes
      .filter(({ type, change }) => type === "cloudflare_dns_record" && change.importing)
      .map(({ change }) => recordId(change.importing.id)),
  ]);
  const creates = changes
    .filter(({ change }) => isCreate(change))
    .flatMap(({ address, type, change }) => {
      const { after } = change;
      if (type === "cloudflare_ruleset" && after.kind === "zone")
        return [{ address, kind: "ruleset", zoneId: after.zone_id, phase: after.phase }];
      if (type === "cloudflare_dns_record" && after.type === "CAA")
        return [{ address, kind: "caa", zoneId: after.zone_id }];
      if (type === "cloudflare_zone_dnssec") return [{ address, kind: "dnssec", zoneId: after.zone_id }];
      return [];
    });
  return { creates, managedCaa };
}

/**
 * What stops a plan from creating each baseline resource it would, given the zone's current state.
 * @param {object} plan
 * @param {{ rulesets: (zoneId: string) => Promise<{ kind: string, phase?: string }[]>, caaRecords: (zoneId: string) => Promise<{ id: string }[]>, dnssecStatus: (zoneId: string) => Promise<string> }} zone
 * @returns {Promise<{ address: string, reason: string }[]>}
 */
export async function findConflicts(plan, zone) {
  const { creates, managedCaa } = baselineCreates(plan);
  const conflicts = [];
  const cache = new Map();
  const once = (name, zoneId, read) => {
    const key = `${name}:${zoneId}`;
    if (!cache.has(key)) cache.set(key, read(zoneId));
    return cache.get(key);
  };
  for (const create of creates) {
    if (!create.zoneId)
      throw new Error(`The plan doesn't say which zone ${create.address} is in, so the zone can't be checked.`);
    if (create.kind === "ruleset") {
      const existing = (await once("rulesets", create.zoneId, zone.rulesets)).filter(
        ruleset => ruleset.kind === "zone" && ruleset.phase === create.phase,
      );
      if (existing.length)
        conflicts.push({
          address: create.address,
          reason: `the zone already has a zone ruleset for the ${create.phase} phase, and a zone allows only one`,
        });
    } else if (create.kind === "caa") {
      const foreign = (await once("caa", create.zoneId, zone.caaRecords)).filter(record => !managedCaa.has(record.id));
      if (foreign.length)
        conflicts.push({
          address: create.address,
          reason: `the zone already has ${foreign.length} CAA record${foreign.length === 1 ? "" : "s"} that this stack doesn't manage`,
        });
    } else if (DNSSEC_TAKEN.has(await once("dnssec", create.zoneId, zone.dnssecStatus))) {
      conflicts.push({ address: create.address, reason: "DNSSEC is already enabled on the zone" });
    }
  }
  return conflicts;
}

/** @param {{ address: string, reason: string }[]} conflicts */
export function describeConflicts(conflicts) {
  return [
    "This plan would create zone baseline resources that already exist on the zone, so the apply would fail or take them over from their owner:",
    ...conflicts.map(({ address, reason }) => `  ${address}: ${reason}`),
    'Adopt them instead: declare an `import` block for each here, and release them from the stack that owns them with `removed { lifecycle { destroy = false } }`. See "Adopting an existing zone" in the infra README (in the vault).',
  ].join("\n");
}

/** @param {string} token @param {typeof fetch} fetchJson */
export function cloudflareZone(token, fetchJson = fetch) {
  async function get(path) {
    const response = await fetchJson(`${CF_BASE}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.success === false) {
      const detail = (body.errors ?? []).map(error => error.message).join("; ");
      throw new Error(
        `Cloudflare refused GET ${path} (${response.status}${detail ? `: ${detail}` : ""}). The job's credential needs to read the zone's rulesets, DNS records and DNSSEC.`,
      );
    }
    return body;
  }
  return {
    async rulesets(zoneId) {
      const found = [];
      for (let cursor = ""; ; ) {
        const body = await get(`/zones/${zoneId}/rulesets?per_page=50${cursor}`);
        found.push(...body.result);
        const next = body.result_info?.cursors?.after;
        if (!next || body.result.length === 0) return found;
        cursor = `&cursor=${encodeURIComponent(next)}`;
      }
    },
    async caaRecords(zoneId) {
      const found = [];
      for (let page = 1; ; page += 1) {
        const body = await get(`/zones/${zoneId}/dns_records?type=CAA&per_page=100&page=${page}`);
        found.push(...body.result);
        if (page >= (body.result_info?.total_pages ?? 1)) return found;
      }
    },
    async dnssecStatus(zoneId) {
      return (await get(`/zones/${zoneId}/dnssec`)).result.status;
    },
  };
}

export async function run(argv, env, log, zone = cloudflareZone) {
  if (argv.length !== 1) {
    log("Usage: zone-preflight.mjs <plan.json>");
    return 2;
  }
  const plan = JSON.parse(readFileSync(argv[0], "utf8"));
  if (!baselineCreates(plan).creates.length) {
    log("The plan creates no zone baseline resources: nothing to check against the zone.");
    return 0;
  }
  if (!env.CLOUDFLARE_API_TOKEN) {
    log("CLOUDFLARE_API_TOKEN isn't set, so the zone can't be read.");
    return 1;
  }
  const conflicts = await findConflicts(plan, zone(env.CLOUDFLARE_API_TOKEN));
  if (conflicts.length) {
    log(`::error::${describeConflicts(conflicts).replace(/\n/g, "%0A")}`);
    return 1;
  }
  log("The plan's baseline resources don't clash with anything already on the zone.");
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await run(process.argv.slice(2), process.env, line => console.log(line));
  } catch (error) {
    console.log(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
