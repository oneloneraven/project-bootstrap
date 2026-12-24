import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { brokenLinks, files, renderReal } from "./helpers.mjs";

const dest = renderReal(["web-app"]);
const jsDest = renderReal(["js-toolchain"]);
const read = path => readFileSync(join(dest, path), "utf8");
const { needsBrowsers } = await import(pathToFileURL(join(dest, ".github/scripts/browser-scope.mjs")).href);

function jobs(text) {
  const body = text.slice(text.indexOf("\njobs:\n") + 7);
  return Object.fromEntries(
    body
      .split(/^(?=  [a-z0-9-]+:$)/m)
      .filter(block => block.trim())
      .map(block => [block.match(/^  ([a-z0-9-]+):$/m)[1], block.trimEnd()]),
  );
}

test("web-app merges browser tooling into js-toolchain's package.json", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.scripts.test, "vitest run");
  assert.equal(pkg.scripts["test:e2e"], "wdio run wdio.conf.js");
  for (const dep of ["vite", "webdriverio", "axe-core", "vitest"]) assert.ok(pkg.devDependencies[dep], dep);
  assert.ok(!Object.keys(pkg.devDependencies).some(d => d.includes("playwright")));
});

test("the e2e suite runs in Chromium and Firefox", () => {
  const config = read("wdio.conf.js");
  assert.match(config, /browserName: "chrome"/);
  assert.match(config, /browserName: "firefox"/);
  assert.doesNotMatch(read(".github/workflows/test.yml"), /playwright/);
});

test("the accessibility spec checks WCAG 2.2 AA at phone width in both themes", () => {
  const spec = read("e2e/accessibility.spec.js");
  assert.match(spec, /wcag22aa/);
  assert.match(spec, /width: 375/);
  assert.match(spec, /colorScheme/);
});

test("tsconfig gains the DOM library", () => {
  assert.deepEqual(JSON.parse(read("tsconfig.json")).compilerOptions.lib, ["ES2024", "DOM"]);
});

test("the ruleset requires e2e as well as the js checks", () => {
  const ruleset = JSON.parse(read(".bootstrap/github/ruleset.json"));
  const checks = ruleset.rules.find(r => r.type === "required_status_checks").parameters.required_status_checks;
  assert.deepEqual(checks.map(c => c.context), ["check-label", "check-public-pages", "lint", "typecheck", "test", "e2e", "e2e-safari"]);
});

test("unneeded driver install scripts are declined with a reason", () => {
  const ws = read("pnpm-workspace.yaml");
  assert.match(ws, /\n  "edgedriver": false/);
  assert.match(ws, /\n  "geckodriver": false/);
});

test("the release artefact build script and web standards exist", () => {
  assert.ok([...files(dest)].includes(".github/workflows/release-artefacts.yml"));
  assert.match(read("docs/coding-standards.md"), /### Web app/);
});

test("links resolve", () => {
  assert.deepEqual(brokenLinks(dest), []);
});

const privateDest = renderReal(["web-app"], { visibility: "private" });

test("public repos run Safari on macOS as a required check", () => {
  const safari = jobs(read(".github/workflows/test.yml"))["e2e-safari-run"];
  assert.match(safari, /runs-on: macos-26/);
  assert.match(safari, /sudo safaridriver --enable/);
  assert.match(safari, /E2E_BROWSERS: safari/);
  const checks = JSON.parse(read(".bootstrap/github/ruleset.json")).rules.find(r => r.type === "required_status_checks")
    .parameters.required_status_checks;
  assert.ok(checks.some(c => c.context === "e2e-safari"));
});

test("Safari can be switched off, and only then does its required check pass without a run", () => {
  const text = read(".github/workflows/test.yml");
  assert.match(jobs(text)["e2e-safari-run"], /if: needs\.scope\.outputs\.run == 'true' && vars\.SAFARI_TESTS_ENABLED == 'true'\n/);
  assert.match(jobs(text)["e2e-safari"], /ENABLED: \$\{\{ vars\.SAFARI_TESTS_ENABLED == 'true' \}\}/);
  const run = env => runGate(gate(text, "e2e-safari"), env);
  const off = run({ ENABLED: "false", RUN: "skipped" });
  assert.equal(off.status, 0);
  assert.match(off.stdout, /::warning::Safari was not tested/);
  assert.equal(run({ ENABLED: "true", RUN: "skipped" }).status, 1);
  assert.equal(run({ ENABLED: "false", LINT: "failure", RUN: "skipped" }).status, 1);
  assert.doesNotMatch(jobs(text)["e2e-run"] + jobs(text).e2e, /SAFARI/);
});

test("private repos don't run Safari", () => {
  const privateTest = readFileSync(join(privateDest, ".github/workflows/test.yml"), "utf8");
  assert.deepEqual(Object.keys(jobs(privateTest)), ["lint", "typecheck", "test", "scope", "e2e-run", "e2e"]);
  assert.ok(![...files(privateDest)].includes(".github/workflows/e2e-safari.yml"));
  const checks = JSON.parse(readFileSync(join(privateDest, ".bootstrap/github/ruleset.json"), "utf8")).rules.find(
    r => r.type === "required_status_checks",
  ).parameters.required_status_checks;
  assert.ok(!checks.some(c => c.context === "e2e-safari"));
});

test("the e2e config picks browsers from E2E_BROWSERS, defaulting to Chromium and Firefox", () => {
  const config = read("wdio.conf.js");
  assert.match(config, /process\.env\.E2E_BROWSERS \?\? "chrome,firefox"/);
  assert.match(config, /safari: \{ browserName: "safari" \}/);
});

test("web-app's test.yml keeps js-toolchain's lint, typecheck and test jobs identical", () => {
  const shared = jobs(readFileSync(join(jsDest, ".github/workflows/test.yml"), "utf8"));
  assert.deepEqual(Object.keys(shared), ["lint", "typecheck", "test"]);
  for (const text of [read(".github/workflows/test.yml"), readFileSync(join(privateDest, ".github/workflows/test.yml"), "utf8")]) {
    const combined = jobs(text);
    for (const [id, job] of Object.entries(shared)) assert.equal(combined[id], job, id);
  }
});

test("the e2e jobs wait for lint and typecheck, and the required checks fail with a reason when gated", () => {
  const combined = jobs(read(".github/workflows/test.yml"));
  for (const run of ["e2e-run", "e2e-safari-run"]) assert.match(combined[run], /needs: \[scope, lint, typecheck\]\n {4}if: needs\.scope\.outputs\.run == 'true'/, run);
  assert.doesNotMatch(combined["e2e-run"], /needs:.*\btest\b/);
  for (const [check, run] of [["e2e", "e2e-run"], ["e2e-safari", "e2e-safari-run"]]) {
    assert.match(combined[check], /if: \$\{\{ !cancelled\(\) \}\}/, check);
    assert.match(combined[check], new RegExp(`needs: \\[scope, lint, typecheck, ${run}\\]`), check);
    assert.match(combined[check], /::error::.*did not run because a quick check failed/, check);
    assert.match(combined[check], /exit 1/, check);
  }
});

const gate = (text, check) => jobs(text)[check].split("        run: |\n")[1].replace(/^ {10}/gm, "");
const runGate = (script, env) => spawnSync("bash", ["-e", "-c", script], { env: { ...process.env, LINT: "success", TYPECHECK: "success", SCOPE: "success", NEEDED: "true", ENABLED: "true", RUN: "success", ...env }, encoding: "utf8" });

test("the required browser checks pass only when the browsers passed or scope says they aren't needed", () => {
  const text = read(".github/workflows/test.yml");
  for (const check of ["e2e", "e2e-safari"]) {
    const script = gate(text, check);
    const status = env => runGate(script, env).status;
    assert.equal(status({}), 0, check);
    assert.equal(status({ NEEDED: "false", RUN: "skipped" }), 0, check);
    assert.equal(status({ RUN: "failure" }), 1, check);
    assert.equal(status({ RUN: "skipped" }), 1, check);
    assert.equal(status({ NEEDED: "", RUN: "skipped" }), 1, check);
    assert.equal(status({ SCOPE: "failure", NEEDED: "", RUN: "skipped" }), 1, check);
    assert.equal(status({ LINT: "failure", NEEDED: "false", RUN: "skipped" }), 1, check);
  }
});

test("browser tests are skipped only for files the app isn't built from", () => {
  for (const files of [["docs/workflow.md"], ["README.md", "infra/main.tf"], [".github/workflows/require-release-label.yml", "docs/workflow.md"], [".claude/launch.json", ".bootstrap/record.json"]]) {
    assert.equal(needsBrowsers(files), false, files.join(", "));
  }
  for (const file of ["src/main.js", "pnpm-lock.yaml", "package.json", "test/fixtures/a.json", "views/help/a.md", "new-input/x", ".github/workflows/test.yml", ".github/actions/setup-node-pnpm/action.yml", ".github/scripts/browser-scope.mjs"]) {
    assert.equal(needsBrowsers(["docs/workflow.md", file]), true, file);
  }
  assert.equal(needsBrowsers([]), true, "an empty list means the files couldn't be read");
  assert.equal(needsBrowsers(Array(3000).fill("docs/a.md")), true, "GitHub's list may be cut short");
});

test("the rendered scope script prints the decision for the workflow to read", () => {
  const run = spawnSync("node", [".github/scripts/browser-scope.mjs"], { cwd: dest, input: "docs/a.md\n", encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^run=false$/m);
});

test("every required check still has a job of that name and no separate e2e workflow remains", () => {
  const checks = JSON.parse(read(".bootstrap/github/ruleset.json")).rules.find(r => r.type === "required_status_checks")
    .parameters.required_status_checks.map(c => c.context);
  const combined = Object.keys(jobs(read(".github/workflows/test.yml")));
  for (const check of checks.filter(c => !["check-label", "check-public-pages"].includes(c))) assert.ok(combined.includes(check), check);
  const workflows = [...files(dest)].filter(f => f.startsWith(".github/workflows/"));
  assert.ok(!workflows.includes(".github/workflows/e2e.yml"));
  assert.ok(!workflows.includes(".github/workflows/e2e-safari.yml"));
});

const describeTitles = path => [...read(path).matchAll(/describe\(\s*[`"]([^`"]+)[`"]/g)].map(match => match[1]);

test("Safari runs only specs tagged @safari and other browsers run everything", () => {
  const config = read("wdio.conf.js");
  assert.match(config, /const SAFARI_TAG = "@safari"/);
  assert.match(config, /mochaOpts: \{ timeout: 60000, \.\.\.\(safariOnly && \{ grep: SAFARI_TAG \}\) \}/);
  assert.match(config, /selected\.length === 1 && selected\[0\] === "safari"/);
  assert.match(config, /specs: \["\.\/e2e\/\*\*\/\*\.spec\.js"\]/);
});

test("the starter specs are tagged Classic-safe and the accessibility spec never needs BiDi under Safari", () => {
  for (const spec of ["e2e/home.spec.js", "e2e/accessibility.spec.js"]) {
    const titles = describeTitles(spec);
    assert.ok(titles.length > 0, spec);
    for (const title of titles) assert.match(title, /@safari$/, spec);
  }
  assert.match(read("e2e/accessibility.spec.js"), /if \(!browser\.isBidi\)/);
});

test("the standards say why Safari opts in by tag", () => {
  const standards = read("docs/coding-standards.md");
  assert.match(standards, /Safari runs only specs tagged `@safari`/);
  assert.match(standards, /no WebDriver BiDi session/);
  assert.match(standards, /Safari runs only while `SAFARI_TESTS_ENABLED` is `true`/);
});
