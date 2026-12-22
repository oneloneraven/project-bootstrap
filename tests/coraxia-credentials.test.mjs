import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CORAXIA_ACTION_SHA, CORAXIA_ACTION_VERSION } from "../skills/bootstrap/scripts/coraxia.mjs";
import { files, renderReal } from "./helpers.mjs";

const cf = { zone_name: "example.test" };
const admin = { admin: true, admin_subdomain: "admin", turnstile: true };
const renders = {
  "beta": renderReal(["cloudflare-opentofu"], { ...cf, beta: true }),
  "no beta": renderReal(["cloudflare-opentofu"], { ...cf, beta: false }),
  "beta and d1": renderReal(["cloudflare-opentofu"], { ...cf, beta: true, d1: true }),
  "no beta and d1": renderReal(["cloudflare-opentofu"], { ...cf, beta: false, d1: true }),
  "beta, d1, admin and turnstile": renderReal(["cloudflare-opentofu"], { ...cf, beta: true, d1: true, ...admin }),
  "identity": renderReal(["cloudflare-identity"], {}),
  "zone": renderReal(["cloudflare-zone"], { ...cf, apex_redirect: true }),
};

const COVERED = ["deploy.yml", "promote.yml", "preview.yml", "infra.yml", "sync-worker-secrets.yml", "bootstrap-state.yml", "rotate-turnstile-secret.yml"];
const ACTION = `oneloneraven/coraxia/.github/actions/cloudflare-credential@${CORAXIA_ACTION_SHA} # ${CORAXIA_ACTION_VERSION}`;
const TOKEN_SECRETS = /secrets\.CLOUDFLARE_(DEPLOY|INFRA_APPLY|PREVIEW|INFRA_PLAN)_TOKEN/;

function parse(dir, file) {
  const script = "import sys, yaml, json; print(json.dumps(yaml.safe_load(open(sys.argv[1]))))";
  const result = spawnSync("python3", ["-I", "-c", script, join(dir, ".github", "workflows", file)], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const covered = dir => COVERED.filter(file => [...files(dir)].includes(`.github/workflows/${file}`));

test("the action's commit lives in one constant, and every covered workflow renders it", () => {
  assert.match(CORAXIA_ACTION_SHA, /^[0-9a-f]{40}$/);
  const root = fileURLToPath(new URL("../skills", import.meta.url));
  const holders = [];
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (readFileSync(path, "utf8").includes(CORAXIA_ACTION_SHA)) holders.push(path.slice(root.length + 1));
    }
  };
  walk(root);
  assert.deepEqual(holders, ["bootstrap/scripts/coraxia.mjs"]);
  for (const [name, dir] of Object.entries(renders)) {
    for (const file of covered(dir)) assert.ok(readFileSync(join(dir, ".github", "workflows", file), "utf8").includes(ACTION), `${name} ${file}`);
  }
});

test("every covered workflow's every deploying job gets id-token write and the credential action as its first step", () => {
  for (const [name, dir] of Object.entries(renders)) {
    assert.ok(covered(dir).length >= (name === "zone" ? 2 : 3), name);
    for (const file of covered(dir)) {
      const workflow = parse(dir, file);
      for (const [jobName, job] of Object.entries(workflow.jobs)) {
        if (file.endsWith("infra.yml") && jobName === "provider") continue;
        if (file === "promote.yml" && jobName === "mark-released") continue;
        const where = `${name} ${file} ${jobName}`;
        assert.equal(job.permissions?.["id-token"], "write", where);
        assert.equal(job.permissions?.contents, "read", where);
        assert.equal(job.steps[0].uses, ACTION.replace(` # ${CORAXIA_ACTION_VERSION}`, ""), where);
        assert.equal(job.steps.filter(step => String(step.uses ?? "").includes("cloudflare-credential")).length, 1, where);
        assert.notEqual(workflow.permissions?.["id-token"], "write", `${where}: only the job asks for it`);
      }
    }
  }
});

test("no rendered file reads a Cloudflare token secret, and the only secrets left in a workflow are the state keys and the owner's", () => {
  for (const [name, dir] of Object.entries(renders)) {
    for (const file of files(dir)) {
      const text = readFileSync(join(dir, file), "utf8");
      assert.doesNotMatch(text, TOKEN_SECRETS, `${name} ${file}`);
    }
    const names = new Set();
    for (const file of files(dir).filter(f => f.startsWith(".github/workflows/"))) {
      for (const [, secret] of readFileSync(join(dir, file), "utf8").matchAll(/secrets\.(\w+)/g)) names.add(secret);
    }
    const allowed = new Set(["GITHUB_TOKEN", "TF_STATE_READ_ACCESS_KEY_ID", "TF_STATE_READ_SECRET_ACCESS_KEY", "TF_STATE_ACCESS_KEY_ID", "TF_STATE_SECRET_ACCESS_KEY", "OWNER_EMAIL", "TURNSTILE_SECRET_KEY", "RELEASE_APP_PRIVATE_KEY", "BOARD_APP_PRIVATE_KEY"]);
    for (const secret of names) assert.ok(allowed.has(secret) || !/CLOUDFLARE/.test(secret), `${name}: ${secret}`);
  }
});

test("preview and plan jobs skip pull requests from forks instead of failing", () => {
  const fork = "github.event.pull_request.head.repo.full_name == github.repository";
  for (const [name, dir] of Object.entries(renders)) {
    if (covered(dir).includes("preview.yml")) {
      const { jobs } = parse(dir, "preview.yml");
      for (const job of ["preview", "cleanup"]) assert.ok(jobs[job].if.includes(fork), `${name} preview ${job}`);
    }
    const infra = parse(dir, "infra.yml").jobs.tofu;
    assert.ok(infra.if.includes(fork), `${name} infra`);
    assert.ok(infra.if.includes("github.event_name != 'pull_request'"), `${name} infra applies still run`);
  }
});

test("infra.yml plans and applies in one job with one credential step, and validates Dependabot's bumps in a job with no credential", () => {
  for (const [name, dir] of Object.entries(renders)) {
    const workflow = parse(dir, "infra.yml");
    assert.deepEqual(Object.keys(workflow.jobs), ["tofu", "provider"], name);
    const provider = workflow.jobs.provider;
    assert.deepEqual(provider.permissions, { contents: "read" }, name);
    assert.equal(provider.environment, undefined, name);
    assert.equal(provider.env, undefined, name);
    assert.doesNotMatch(JSON.stringify(provider), /secrets\.|cloudflare-credential/, name);
    const job = workflow.jobs.tofu;
    assert.equal(job.environment, "${{ github.event_name != 'pull_request' && 'infra' || '' }}", name);
    assert.equal(job.steps.filter(step => String(step.uses ?? "").includes("cloudflare-credential")).length, 1, name);
    assert.equal(job.env.CLOUDFLARE_API_TOKEN, undefined, name);
    assert.match(job.env.AWS_ACCESS_KEY_ID, /TF_STATE_READ_ACCESS_KEY_ID/, name);
  }
});

test("no later step passes a token to a tool itself: the credential reaches them through the environment", () => {
  for (const [name, dir] of Object.entries(renders)) {
    for (const file of covered(dir)) {
      for (const [jobName, job] of Object.entries(parse(dir, file).jobs)) {
        for (const step of job.steps.slice(1)) {
          assert.equal(step.env?.CLOUDFLARE_API_TOKEN, undefined, `${name} ${file} ${jobName}`);
          assert.doesNotMatch(JSON.stringify(step.with ?? {}), /api-token/, `${name} ${file} ${jobName}`);
        }
      }
    }
  }
});

test("deploy and promote wait on production, preview and plan need no environment, and beta deploys need no approval step", () => {
  const beta = renders.beta;
  assert.equal(parse(beta, "deploy.yml").jobs.deploy.environment, "beta");
  assert.equal(parse(beta, "promote.yml").jobs.promote.environment, "production");
  assert.equal(parse(renders["no beta"], "deploy.yml").jobs.deploy.environment, "production");
  assert.equal(parse(beta, "preview.yml").jobs.preview.environment, undefined);
});

test("the covered workflows are the ones the plan names, in every variant", () => {
  assert.deepEqual(covered(renders["no beta"]), ["deploy.yml", "preview.yml", "infra.yml", "bootstrap-state.yml"]);
  assert.deepEqual(covered(renders.beta), ["deploy.yml", "promote.yml", "preview.yml", "infra.yml", "bootstrap-state.yml"]);
  assert.deepEqual(covered(renders["beta, d1, admin and turnstile"]), ["deploy.yml", "promote.yml", "preview.yml", "infra.yml", "sync-worker-secrets.yml", "bootstrap-state.yml"]);
  assert.deepEqual(covered(renders.identity), ["infra.yml", "bootstrap-state.yml", "rotate-turnstile-secret.yml"]);
});

test("D1 steps use the credential the first step exports", () => {
  for (const name of ["beta and d1", "no beta and d1"]) {
    const dir = renders[name];
    for (const file of ["deploy.yml", "preview.yml"]) {
      const text = readFileSync(join(dir, ".github", "workflows", file), "utf8");
      assert.match(text, /wrangler d1/, `${name} ${file}`);
      assert.doesNotMatch(text, /CLOUDFLARE_API_TOKEN/, `${name} ${file}`);
    }
  }
});
