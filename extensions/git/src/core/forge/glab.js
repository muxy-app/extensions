import { run, tryRun } from "@/core/git";
import { timeline } from "@/core/forge/normalize";
import { storedPrStep } from "@/core/forge/tea-steps";
import { currentBranch, refCheckout } from "@/core/forge/ref-checkout";
import { branchListStep, branchMr, fetchStep, fromGlab, glabJob, glabNotes, glabRun, jobsStep, listStep, parseGlabList, perPage, positiveId } from "@/core/forge/glab-steps";

export const kind = "gitlab";

async function view(number, comments = false) {
  return JSON.parse(await run(["glab", "mr", "view", positiveId(number), ...(comments ? ["--comments"] : []), "--output", "json"]));
}

export async function list(filter, limit = 100) {
  return parseGlabList(await run(listStep(filter, limit)));
}

export async function current() {
  const branch = await currentBranch();
  if (!branch) return null;
  try {
    const stored = (await tryRun(storedPrStep(branch))).trim();
    if (/^[1-9]\d*$/.test(stored)) return fromGlab(await view(stored));
    const found = branchMr(await run(branchListStep(branch)));
    return found && fromGlab(await view(found.number));
  } catch {
    return null;
  }
}

export async function details(number) {
  const raw = await view(number, true);
  return {
    ...fromGlab(raw),
    body: String(raw.description ?? ""),
    createdAt: String(raw.created_at ?? ""),
    additions: null,
    deletions: null,
    changedFiles: null,
    labels: (raw.labels ?? []).map((label) => String(label.name ?? label)).filter(Boolean),
    timeline: timeline(glabNotes(raw.Discussions ?? raw.discussions), []),
  };
}

export async function checks(number) {
  try {
    const step = jobsStep((await view(number)).head_pipeline);
    return step ? JSON.parse((await run(step)) || "[]").map(glabJob) : [];
  } catch {
    return [];
  }
}

export const comment = (number, body) => run(["glab", "mr", "note", positiveId(number), "--message", body]);

export function merge(number, method) {
  const argv = ["glab", "mr", "merge", positiveId(number), "--auto-merge=false", "--yes"];
  if (method === "squash") argv.push("--squash");
  if (method === "rebase") argv.push("--rebase");
  return run(argv);
}

export const close = (number) => run(["glab", "mr", "close", positiveId(number)]);
export const ready = (pr) => run(["glab", "mr", "update", positiveId(pr.number), "--ready", "--yes"]);
export const updateBranch = (number) => run(["glab", "mr", "rebase", positiveId(number)]);

export function create({ title, body, baseBranch, draft }) {
  const argv = ["glab", "mr", "create", "--title", title, "--description", body ?? "", "--no-editor", "--yes"];
  if (baseBranch) argv.push("--target-branch", baseBranch);
  if (draft) argv.push("--draft");
  return run(argv);
}

export const { checkout, checkoutWorktree, diff } = refCheckout(fetchStep, async (number) => String((await view(number)).target_branch ?? ""));

export async function runs({ branch, limit = 40 } = {}) {
  const argv = ["glab", "ci", "list", "--output", "json", "--per-page", perPage(limit)];
  if (branch) argv.push("--ref", branch);
  const data = JSON.parse((await run(argv)).trim() || "[]");
  return (Array.isArray(data) ? data : []).map(glabRun);
}

export const rerun = (id) => run(["glab", "api", "--method", "POST", `projects/:id/pipelines/${positiveId(id, "pipeline id")}/retry`]);
export const cancelRun = (id) => run(["glab", "ci", "cancel", "pipeline", positiveId(id, "pipeline id")]);
