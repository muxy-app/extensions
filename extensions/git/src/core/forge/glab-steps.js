import { prRef } from "@/core/forge/tea-steps";

const MAX_PAGE = 100;
const STATE_FLAG = { closed: "--closed", merged: "--merged", all: "--all" };
const DIRTY = new Set(["conflict", "broken_status"]);
const BLOCKED = new Set(["blocked_status", "discussions_not_resolved", "not_approved", "requested_changes", "policies_denied", "jira_association_missing", "merge_request_blocked", "security_policy_violations"]);
const RUNNING = new Set(["created", "waiting_for_resource", "preparing", "pending", "running", "canceling", "scheduled"]);
const CONCLUSION = { success: "success", failed: "failure", canceled: "cancelled", skipped: "skipped" };
const BUCKET = { success: "pass", failed: "fail", canceled: "cancel", skipped: "skipping", manual: "skipping" };

export function positiveId(value, what = "merge request number") {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`Invalid ${what}.`);
  return String(n);
}

export const perPage = (limit) => String(Math.min(Number(limit) || MAX_PAGE, MAX_PAGE));

export function listStep(filter, limit) {
  return ["glab", "mr", "list", "--output", "json", "--per-page", perPage(limit), ...(STATE_FLAG[filter] ? [STATE_FLAG[filter]] : [])];
}

export const hostStep = (host) => ["glab", "config", "get", "--host", host, "api_host"];

export const fetchStep = (number) => ["git", "fetch", "origin", `+refs/merge-requests/${positiveId(number)}/head:${prRef(number)}`];

function mergeState(status) {
  if (DIRTY.has(status)) return "DIRTY";
  if (BLOCKED.has(status)) return "BLOCKED";
  if (status === "need_rebase") return "BEHIND";
  if (status === "ci_must_pass") return "UNSTABLE";
  if (status === "mergeable") return "CLEAN";
  return "";
}

function reviewDecision(status) {
  if (status === "not_approved") return "REVIEW_REQUIRED";
  if (status === "requested_changes") return "CHANGES_REQUESTED";
  return "";
}

function pipelineStatus(raw, status) {
  const pipeline = String((raw.head_pipeline ?? raw.pipeline)?.status ?? "").toLowerCase();
  if (pipeline === "success") return "success";
  if (pipeline === "failed") return "failure";
  if (RUNNING.has(pipeline) || status === "ci_still_running") return "pending";
  if (status === "ci_must_pass") return "failure";
  return "none";
}

function checks(raw, status) {
  const value = pipelineStatus(raw, status);
  const one = value === "none" ? 0 : 1;
  return { status: value, total: one, passing: value === "success" ? one : 0, failing: value === "failure" ? one : 0, pending: value === "pending" ? one : 0 };
}

const user = (value) => (typeof value === "string" ? value : String(value?.username ?? value?.name ?? ""));

export function fromGlab(raw) {
  const state = String(raw.state ?? "").toLowerCase();
  const status = String(raw.detailed_merge_status ?? "").toLowerCase();
  const open = !state || state === "opened";
  return {
    number: Number(raw.iid) || 0,
    title: String(raw.title ?? ""),
    author: user(raw.author),
    headBranch: String(raw.source_branch ?? ""),
    baseBranch: String(raw.target_branch ?? ""),
    state: open ? "open" : state,
    url: String(raw.web_url ?? ""),
    isDraft: !!(raw.draft ?? raw.work_in_progress),
    updatedAt: String(raw.updated_at ?? ""),
    mergeable: !open || ["checking", "unchecked", "preparing", ""].includes(status) ? null : !(raw.has_conflicts || DIRTY.has(status)),
    mergeState: mergeState(status),
    reviewDecision: reviewDecision(status),
    checks: checks(raw, status),
  };
}

export function parseGlabList(stdout) {
  const data = JSON.parse(String(stdout ?? "").trim() || "[]");
  return (Array.isArray(data) ? data : []).map(fromGlab);
}

export function branchMr(stdout) {
  const data = JSON.parse(String(stdout ?? "").trim() || "[]");
  const own = (Array.isArray(data) ? data : []).find((raw) => raw.source_project_id === raw.target_project_id);
  return own ? fromGlab(own) : null;
}

export const branchListStep = (branch) => ["glab", "mr", "list", "--output", "json", "--all", "--source-branch", branch];

export function currentStep(branch, stored) {
  const number = String(stored ?? "").trim();
  if (/^[1-9]\d*$/.test(number)) return { argv: ["glab", "mr", "view", number, "--output", "json"], parse: (out) => fromGlab(JSON.parse(out)) };
  return { argv: branchListStep(branch), parse: branchMr };
}

export function jobsStep(pipeline) {
  if (!pipeline?.id) return null;
  const project = pipeline.project_id ? positiveId(pipeline.project_id, "project id") : ":id";
  return ["glab", "api", `projects/${project}/pipelines/${positiveId(pipeline.id, "pipeline id")}/jobs?per_page=100`];
}

export function glabNotes(discussions) {
  return (Array.isArray(discussions) ? discussions : [])
    .flatMap((discussion) => discussion?.notes ?? [])
    .filter((note) => !note.system && String(note.body ?? "").trim())
    .map((note) => ({ id: note.id, author: user(note.author), body: note.body, createdAt: note.created_at ?? "" }));
}

export function glabJob(raw) {
  const status = String(raw.status ?? "").toLowerCase();
  return { name: String(raw.name ?? ""), workflow: String(raw.stage ?? ""), bucket: BUCKET[status] ?? "pending", link: String(raw.web_url ?? "") };
}

export function glabRun(raw) {
  const status = String(raw.status ?? "").toLowerCase();
  return {
    id: raw.id,
    title: String(raw.name || raw.ref || `Pipeline #${raw.id}`),
    workflow: String(raw.source ?? ""),
    status: RUNNING.has(status) ? "in_progress" : "completed",
    conclusion: CONCLUSION[status] ?? "",
    branch: String(raw.ref ?? ""),
    event: String(raw.source ?? ""),
    url: String(raw.web_url ?? ""),
    createdAt: String(raw.created_at ?? ""),
  };
}
