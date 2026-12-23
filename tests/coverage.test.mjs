import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addedLines, inMainSources, ranges, readKover, readLcov, summary } from "../skills/bootstrap/modules/core/templates/github/scripts/coverage-summary.mjs";
import { renderReal } from "./helpers.mjs";

const lcov = "TN:\nSF:src/a.js\nDA:2,1\nDA:3,0\nDA:4,0\nDA:9,0\nend_of_record\nSF:src/untouched.js\nDA:1,0\nend_of_record\n";
const js = readLcov(lcov);
const line = (number, hits) => `<line nr="${number}" mi="${hits ? 0 : 3}" ci="${hits}" mb="0" cb="0"/>`;
const xml = `<report name="tested"><package name="org/example/ui"><class name="A"/><sourcefile name="Chat.kt">${line(2, 4)}${line(3, 0)}</sourcefile><sourcefile name="Debug.kt">${line(1, 1)}</sourcefile></package></report>`;

test("LCOV: reads which lines ran, including in a file no test loads", () => {
  assert.deepEqual([...js.get("src/a.js")], [[2, true], [3, false], [4, false], [9, false]]);
  assert.deepEqual([...js.get("src/untouched.js")], [[1, false]]);
});

test("LCOV: an absolute path becomes relative to the repository", () => {
  assert.deepEqual([...readLcov("SF:/work/repo/src/a.js\nDA:1,1\n", "/work/repo").keys()], ["src/a.js"]);
});

test("Kover: finds each file in the repository and leaves out code that isn't shipped", () => {
  const files = readKover(xml, path => (path === "org/example/ui/Chat.kt" ? `app/src/main/kotlin/${path}` : undefined));
  assert.deepEqual([...files.keys()], ["app/src/main/kotlin/org/example/ui/Chat.kt"]);
  assert.deepEqual([...files.values()].map(lines => [...lines]), [[[2, true], [3, false]]]);
});

test("Kover: finds shipped code in a module at any depth, and nothing else", () => {
  const locate = inMainSources(["feature/chat/src/main/kotlin/a/B.kt", "app/src/debug/kotlin/a/C.kt", "app/src/test/kotlin/a/BTest.kt"]);
  assert.equal(locate("a/B.kt"), "feature/chat/src/main/kotlin/a/B.kt");
  assert.equal(locate("a/C.kt"), undefined);
  assert.equal(locate("a/BTest.kt"), undefined);
});

test("finds the lines a patch adds, across hunks", () => {
  const patch = "@@ -1,2 +1,3 @@ class A\n one\n+two\n-old\n three\n@@ -9 +10,2 @@\n+ten\n+eleven\n\\ No newline at end of file";
  assert.deepEqual(addedLines(patch), [2, 10, 11]);
});

test("joins neighbouring lines", () => {
  assert.equal(ranges([2, 3, 4, 9]), "2-4, 9");
});

test("lists only the changed lines no test runs", () => {
  const text = summary(js, [{ filename: "src/a.js", patch: "@@ -1 +1,4 @@\n one\n+two\n+three\n+four" }]);
  assert.match(text, /20\.0% of 5 lines/);
  assert.match(text, /\| `src\/a\.js` \| 3-4 \|/);
  assert.doesNotMatch(text, /untouched/);
});

test("says so when every changed line runs", () => {
  assert.match(summary(js, [{ filename: "src/a.js", patch: "@@ -1 +1,2 @@\n one\n+two" }]), /every line of code this PR adds or changes/);
});

test("gives only the total when no measured code changed, or without a PR", () => {
  assert.doesNotMatch(summary(js, [{ filename: "docs/a.md", patch: "@@ -1 +1 @@\n+a" }]), /this PR/);
  assert.doesNotMatch(summary(js), /this PR/);
});

test("says when GitHub leaves out a large change, but not for a file that only moved", () => {
  assert.match(summary(js, [{ filename: "src/a.js", changes: 9000 }]), /too large a change/);
  assert.doesNotMatch(summary(js, [{ filename: "src/a.js", changes: 0 }]), /too large a change/);
});

test("a project with no code yet says so", () => {
  assert.match(summary(readLcov("")), /has no code in it/);
});

const stacks = {
  js: [["js-toolchain"], {}, ".github/workflows/test.yml", "test", "coverage/lcov.info"],
  web: [["web-app"], {}, ".github/workflows/test.yml", "test", "coverage/lcov.info"],
  webPrivate: [["web-app"], { visibility: "private" }, ".github/workflows/test.yml", "test", "coverage/lcov.info"],
  python: [["python-toolchain"], {}, ".github/workflows/ci.yml", "check", "coverage/lcov.info"],
  android: [["android-toolchain"], { application_id: "org.example.sample" }, ".github/workflows/test.yml", "check", "build/reports/kover/reportTested.xml"],
};

for (const [name, [modules, answers, workflow, job, report]] of Object.entries(stacks)) {
  test(`${name}: CI shows the coverage, and can't fail because of it`, () => {
    const dest = renderReal(modules, answers);
    const read = path => readFileSync(join(dest, path), "utf8");
    const steps = read(workflow).split(new RegExp(`^ {2}${job}:$`, "m"))[1].split(/^ {2}[\w-]+:$/m)[0];
    assert.match(steps, /^ {4}permissions:\n {6}contents: read\n {6}pull-requests: read$/m);
    assert.ok(steps.includes(`        continue-on-error: true\n        uses: $/.github/actions/coverage-summary\n        with:\n          report: ${report}\n`));
    assert.ok(existsSync(join(dest, ".github/scripts/coverage-summary.mjs")));
    assert.match(read(".github/actions/coverage-summary/action.yml"), /env -u GH_TOKEN node \.github\/scripts\/coverage-summary\.mjs/);
    assert.match(read("docs/coding-standards.md"), /Coverage is information, not a target/);
  });
}

test("a project with no toolchain gets no coverage summary", () => {
  const dest = renderReal([]);
  assert.ok(!existsSync(join(dest, ".github/scripts/coverage-summary.mjs")));
  assert.ok(!existsSync(join(dest, ".github/actions/coverage-summary/action.yml")));
});
