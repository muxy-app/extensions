import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeBlocker, mergeStatus, reviewStatus } from "@/core/forge/normalize";
import { branchMr, fetchStep, fromGlab, jobsStep, glabJob, glabNotes, glabRun, listStep, parseGlabList, positiveId } from "@/core/forge/glab-steps";

test("glab list asks for the requested state and caps the page size", () => {
  assert.deepEqual(listStep("open", 100).slice(-2), ["--per-page", "100"]);
  assert.equal(listStep("merged", 100).at(-1), "--merged");
  assert.equal(listStep("all", 500).at(-2), "100");
});

test("glab merge requests normalize into the shared shape", () => {
  const pr = fromGlab({ iid: 4, title: "Fix", author: { username: "ada" }, state: "opened", draft: false, source_branch: "fix", target_branch: "main", detailed_merge_status: "conflict", has_conflicts: true });
  assert.equal(pr.number, 4);
  assert.equal(pr.state, "open");
  assert.equal(pr.author, "ada");
  assert.equal(pr.mergeable, false);
  assert.equal(mergeBlocker(pr), "Resolve the merge conflicts first.");
  assert.equal(fromGlab({ iid: 5, state: "merged" }).state, "merged");
  assert.equal(fromGlab({ iid: 6, state: "opened", draft: true }).isDraft, true);
});

test("glab merge status maps onto merge and review rows", () => {
  const open = (status, extra = {}) => fromGlab({ iid: 1, state: "opened", detailed_merge_status: status, ...extra });
  assert.equal(mergeStatus(open("mergeable")).label, "Ready to merge");
  assert.equal(mergeStatus(open("need_rebase")).label, "Behind base");
  assert.equal(mergeStatus(open("discussions_not_resolved")).label, "Blocked");
  assert.equal(open("checking").mergeable, null);
  assert.equal(reviewStatus(open("not_approved")).label, "Review required");
  assert.equal(open("ci_still_running").checks.status, "pending");
  assert.equal(open("mergeable", { head_pipeline: { status: "failed" } }).checks.status, "failure");
  assert.equal(open("mergeable").checks.status, "none");
});

test("glab list output parses and tolerates empty output", () => {
  assert.deepEqual(parseGlabList(""), []);
  assert.deepEqual(parseGlabList(JSON.stringify([{ iid: 2 }, { iid: 3 }])).map((p) => p.number), [2, 3]);
});

test("glab notes drop system and empty notes", () => {
  const notes = glabNotes([{ notes: [{ id: 1, body: "hi", author: { username: "a" }, created_at: "2026-01-01" }, { id: 2, body: "added 1 commit", system: true }, { id: 3, body: " " }] }]);
  assert.deepEqual(notes, [{ id: 1, author: "a", body: "hi", createdAt: "2026-01-01" }]);
  assert.deepEqual(glabNotes(undefined), []);
});

test("glab pipelines and jobs map onto runs and checks", () => {
  assert.deepEqual(glabJob({ name: "test", stage: "verify", status: "failed", web_url: "u" }), { name: "test", workflow: "verify", bucket: "fail", link: "u" });
  assert.equal(glabJob({ status: "running" }).bucket, "pending");
  assert.equal(glabRun({ id: 9, status: "running" }).status, "in_progress");
  assert.deepEqual([glabRun({ id: 9, status: "failed" }).status, glabRun({ id: 9, status: "failed" }).conclusion], ["completed", "failure"]);
  assert.equal(glabRun({ id: 9, status: "manual" }).status, "completed");
});

test("glab ids are validated before they reach an argv or refspec", () => {
  assert.equal(positiveId("12"), "12");
  for (const bad of ["0", "-1", "1.5", "1;rm", "", "../x"]) assert.throws(() => positiveId(bad));
  assert.deepEqual(fetchStep(7), ["git", "fetch", "origin", "+refs/merge-requests/7/head:refs/muxy/pr/7"]);
  assert.throws(() => fetchStep("7:refs/heads/main"));
});

test("glab current ignores fork merge requests from a same-named branch", () => {
  const out = JSON.stringify([{ iid: 1, source_project_id: 2, target_project_id: 1 }, { iid: 3, source_project_id: 1, target_project_id: 1 }]);
  assert.equal(branchMr(out).number, 3);
  assert.equal(branchMr(JSON.stringify([{ iid: 1, source_project_id: 2, target_project_id: 1 }])), null);
});

test("glab checks read jobs from the project that ran the pipeline", () => {
  assert.equal(jobsStep(null), null);
  assert.equal(jobsStep({ id: 5, project_id: 9 }).at(-1), "projects/9/pipelines/5/jobs?per_page=100");
  assert.equal(jobsStep({ id: 5 }).at(-1), "projects/:id/pipelines/5/jobs?per_page=100");
});
