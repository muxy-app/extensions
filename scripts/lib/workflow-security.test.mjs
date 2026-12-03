import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const validateWorkflow = fs.readFileSync(
  new URL("../../.github/workflows/validate.yml", import.meta.url),
  "utf8",
);
const securityWorkflow = fs.readFileSync(
  new URL("../../.github/workflows/security-comment.yml", import.meta.url),
  "utf8",
);
const publishWorkflow = fs.readFileSync(
  new URL("../../.github/workflows/publish.yml", import.meta.url),
  "utf8",
);

test("privileged workflows never checkout fork pull request refs", () => {
  for (const workflow of [validateWorkflow, securityWorkflow]) {
    assert.doesNotMatch(workflow, /allow-unsafe-pr-checkout/);
    assert.doesNotMatch(
      workflow,
      /repository:\s*\$\{\{\s*github\.event\.pull_request\.head\.repo/,
    );
    assert.doesNotMatch(
      workflow,
      /ref:\s*\$\{\{\s*github\.event\.pull_request\.head\.sha/,
    );
  }
});

test("workflow actions use immutable commit SHAs", () => {
  for (const workflow of [validateWorkflow, securityWorkflow, publishWorkflow]) {
    const actionReferences = [...workflow.matchAll(/uses:\s+actions\/[^@\s]+@([^\s]+)/g)];
    assert.ok(actionReferences.length > 0);
    for (const match of actionReferences) {
      assert.match(match[1], /^[0-9a-f]{40}$/);
    }
  }
});

test("pull_request_target triggers are pinned to the main branch", () => {
  for (const workflow of [validateWorkflow, securityWorkflow]) {
    const privilegedTrigger = workflow.split("pull_request_target:\n")[1];
    assert.ok(privilegedTrigger);
    assert.match(privilegedTrigger.split("\n\n")[0], /branches: \[main\]/);
  }
});

test("these guardrails run on every pull request that edits a workflow", () => {
  const triggers = validateWorkflow.split("jobs:")[0];
  assert.match(triggers, /- "\.github\/workflows\/\*\*"/);
});

test("security comment workflow can write pull request comments", () => {
  const permissions = securityWorkflow.split("concurrency:")[0];
  assert.match(permissions, /issues:\s*write/);
  assert.match(permissions, /pull-requests:\s*write/);
});

test("privileged jobs do not pass untrusted values through GITHUB_OUTPUT", () => {
  const privilegedValidateJob = validateWorkflow.split("\n  pr-meta:\n")[1];
  assert.ok(privilegedValidateJob);
  assert.doesNotMatch(privilegedValidateJob, /GITHUB_OUTPUT/);
  assert.doesNotMatch(securityWorkflow, /GITHUB_OUTPUT/);
});

test("publish: only contents: write, and the token never reaches the extension builds", () => {
  assert.match(publishWorkflow.split("concurrency:")[0], /^permissions: \{\}$/m);
  const job = publishWorkflow.split("\njobs:\n")[1];
  const permissions = job.split("permissions:\n")[1].split("\n    steps:")[0];
  assert.equal(permissions.trim(), "contents: write");
  assert.match(job, /persist-credentials: false/);
  const steps = job.split("\n      - name: ");
  for (const name of ["Build changed extensions", "Validate changed extensions"]) {
    const step = steps.find((chunk) => chunk.startsWith(name));
    assert.ok(step, name);
    assert.doesNotMatch(step, /TOKEN|secrets\./, name);
  }
  const release = steps.find((chunk) => chunk.startsWith("Pack, sign, release, and announce"));
  assert.ok(release);
  assert.match(release, /MUXY_UPLOAD_TOKEN: \$\{\{ secrets\.MUXY_UPLOAD_TOKEN \}\}/);
  assert.equal(publishWorkflow.split("\n").filter((line) => line.includes("MUXY_UPLOAD_TOKEN")).length, 1);
});
