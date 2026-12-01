import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pluginVersion } from "./plugin-version.mjs";
import { validateAnswers } from "./answers.mjs";
import { allowedMergePolicies, maxSlugLength, mergePolicies, rejectReleaselessConflicts, resolveModules } from "./modules.mjs";
import { MODULES_DIR, writeRecord } from "./record.mjs";

const EMPTY = { steps: {}, answers: null, modules: [], ids: {}, skipped: {} };
const folder = dir => join(dir, ".bootstrap");
const file = dir => join(folder(dir), "state.json");

export function loadState(dir) {
  if (!existsSync(file(dir))) return structuredClone(EMPTY);
  try {
    return { ...structuredClone(EMPTY), ...JSON.parse(readFileSync(file(dir), "utf8")) };
  } catch {
    throw new Error("Corrupt .bootstrap/state.json");
  }
}

function writeAtomic(path, content) {
  const temp = `${path}.tmp`;
  writeFileSync(temp, content);
  renameSync(temp, path);
}

function save(dir, state) {
  mkdirSync(folder(dir), { recursive: true });
  writeAtomic(file(dir), `${JSON.stringify(state, null, 2)}\n`);
}

function saveWithRecord(dir, state, modulesDir = MODULES_DIR) {
  writeRecord(dir, state, modulesDir);
  save(dir, state);
}

export function saveRun(dir, { answers, modules }, version = pluginVersion(), modulesDir = MODULES_DIR) {
  saveWithRecord(dir, { ...loadState(dir), answers, modules, pluginVersion: version }, modulesDir);
}

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const APPLICATION_ID = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const RESERVED_SEGMENTS = new Set(
  "abstract as assert boolean break byte case catch char class const continue default do double else enum extends false final finally float for fun goto if implements import in instanceof int interface is long native new null object package private protected public return short static strictfp super switch synchronized this throw throws transient true try typealias typeof val var void volatile when while".split(" "),
);

function isApplicationId(value) {
  return APPLICATION_ID.test(value) && value.split(".").every(segment => !RESERVED_SEGMENTS.has(segment));
}

const DNS_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

const GITHUB_PLANS = ["free", "pro", "team", "enterprise"];

const OWNER_TYPES = ["User", "Organization"];

function checkQuestions(input, manifests) {
  if (!["public", "private"].includes(input.visibility)) throw new Error("visibility must be public or private");
  if (input.visibility === "private" && !GITHUB_PLANS.includes(input.github_plan)) {
    throw new Error(`github_plan must be one of ${GITHUB_PLANS.join(", ")} for a private repository`);
  }
  if (!OWNER_TYPES.includes(input.owner_type)) throw new Error(`owner_type must be one of ${OWNER_TYPES.join(", ")}`);
  rejectReleaselessConflicts(manifests, input);
  for (const { key, type, when, unless, default: fallback } of manifests.flatMap(m => m.questions ?? [])) {
    if (when && !input[when]) continue;
    if (unless && input[unless]) continue;
    const value = input[key];
    if (value === undefined && fallback !== undefined) continue;
    if (type === "boolean") {
      if (typeof value !== "boolean") throw new Error(`${key} must be true or false`);
    } else if (typeof value !== "string" || !value.trim()) {
      throw new Error(`${key} is required`);
    } else if (type === "hostname" && !HOSTNAME.test(value)) {
      throw new Error(`${key} must be a domain name such as example.com`);
    } else if (type === "dns_label" && !DNS_LABEL.test(value)) {
      throw new Error(`${key} must be a single DNS label such as admin`);
    } else if (type === "application_id" && !isApplicationId(value)) {
      throw new Error(`${key} must be a lower-case reverse domain such as org.example.app, with no Java or Kotlin keyword as a segment`);
    }
  }
  const policies = allowedMergePolicies(manifests, input);
  if (!policies.includes(input.merge_policy ?? "")) {
    const refused = input.releases === false && Object.hasOwn(mergePolicies(manifests), input.merge_policy ?? "");
    if (refused) throw new Error(`merge_policy ${input.merge_policy} asks before a release, and releases is false: choose one of ${policies.join(", ")}`);
    throw new Error(`merge_policy must be one of ${policies.join(", ")}`);
  }
}

export function saveAnswers(dir, input, modules, modulesDir) {
  const manifests = resolveModules(modules, modulesDir);
  checkQuestions(input, manifests);
  const limit = maxSlugLength(manifests);
  const { answers, slug } = validateAnswers(input, { maxSlugLength: limit });
  saveRun(dir, { answers, modules }, pluginVersion(), modulesDir);
  writeAtomic(join(folder(dir), "answers.json"), `${JSON.stringify(input, null, 2)}\n`);
  return { slug };
}

export function markDone(dir, stepId) {
  const state = loadState(dir);
  const { [stepId]: _cleared, ...skipped } = state.skipped;
  saveWithRecord(dir, { ...state, steps: { ...state.steps, [stepId]: "done" }, skipped });
}

export function markSkipped(dir, stepId, reason) {
  if (typeof reason !== "string" || !reason.trim()) throw new Error("A skipped step needs a reason");
  const state = loadState(dir);
  if (state.steps[stepId] === "done") throw new Error(`Step ${stepId} is already done`);
  saveWithRecord(dir, {
    ...state,
    steps: { ...state.steps, [stepId]: "skipped" },
    skipped: { ...state.skipped, [stepId]: reason.trim() },
  });
}

export function recordId(dir, key, value) {
  const state = loadState(dir);
  save(dir, { ...state, ids: { ...state.ids, [key]: value } });
}

export function getId(dir, key) {
  return loadState(dir).ids[key];
}

export function nextStep(dir, orderedStepIds) {
  const { steps } = loadState(dir);
  return orderedStepIds.find(id => !["done", "skipped"].includes(steps[id])) ?? null;
}

const USAGE = `Usage:
  state.mjs show <dir>
  state.mjs save-answers <dir> <answers.json> <modules,comma,separated>
  state.mjs done <dir> <step-id>
  state.mjs skip <dir> <step-id> <reason...>   (the reason is published in .bootstrap/record.json)
  state.mjs next <dir> <step-id,step-id,...>
  state.mjs record <dir> <key> <value>
  state.mjs get <dir> <key>`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, dir, ...rest] = process.argv.slice(2);
  const need = count => {
    if (!dir || rest.length < count) {
      console.error(USAGE);
      process.exit(2);
    }
  };
  const modulesDir = fileURLToPath(new URL("../modules", import.meta.url));
  if (command === "save-answers") {
    need(1);
    const input = JSON.parse(readFileSync(rest[0], "utf8"));
    console.log(saveAnswers(dir, input, (rest[1] ?? "").split(",").filter(Boolean), modulesDir).slug);
  } else if (command === "done") {
    need(1);
    markDone(dir, rest[0]);
  } else if (command === "skip") {
    need(2);
    const reason = rest.slice(1).join(" ").trim();
    if (!reason) {
      console.error(USAGE);
      process.exit(2);
    }
    try {
      markSkipped(dir, rest[0], reason);
    } catch (error) {
      console.error(error.message);
      process.exit(1);
    }
  } else if (command === "next") {
    need(1);
    console.log(nextStep(dir, rest[0].split(",")) ?? "complete");
  } else if (command === "record") {
    need(2);
    recordId(dir, rest[0], rest[1]);
  } else if (command === "get") {
    need(1);
    console.log(getId(dir, rest[0]) ?? "");
  } else if (command === "show") {
    need(0);
    console.log(JSON.stringify(loadState(dir), null, 2));
  } else {
    console.error(USAGE);
    process.exit(2);
  }
}
