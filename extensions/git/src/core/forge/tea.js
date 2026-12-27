import { run, tryRun } from "@/core/git";
import { fromTea, parseTeaList, timeline } from "@/core/forge/normalize";
import { currentStep, fetchStep, listStep, storedPrStep } from "@/core/forge/tea-steps";
import { currentBranch, refCheckout } from "@/core/forge/ref-checkout";

export const kind = "gitea";

export async function list(filter, limit = 100) {
  const out = await run(listStep(filter, limit));
  return parseTeaList(out, filter);
}

async function single(number, comments = false) {
  const raw = JSON.parse(await run(["tea", "pr", String(number), ...(comments ? ["--comments"] : []), "--output", "json"]));
  return { raw, pr: fromTea(raw) };
}

export async function current() {
  const branch = await currentBranch();
  if (!branch) return null;
  const { argv, parse } = currentStep(branch, await tryRun(storedPrStep(branch)));
  return run(argv).then(parse).catch(() => null);
}

export async function details(number) {
  const { raw, pr } = await single(number, true);
  return {
    ...pr,
    body: String(raw.body ?? ""),
    createdAt: String(raw.created ?? ""),
    additions: null,
    deletions: null,
    changedFiles: null,
    labels: (raw.labels ?? []).map((label) => String(label.name ?? label)).filter(Boolean),
    timeline: timeline(raw.comments ?? [], raw.reviews ?? []),
  };
}

export async function checks() {
  return [];
}

export const comment = (number, body) => run(["tea", "comment", String(number), body]);

export function merge(number, method) {
  const style = method === "squash" || method === "rebase" ? method : "merge";
  return run(["tea", "pr", "merge", "--style", style, String(number)]);
}

export const close = (number) => run(["tea", "pr", "close", String(number)]);

export function ready(pr) {
  const title = pr.title.replace(/^\s*(?:wip:|\[wip\])\s*/i, "").trim() || pr.title;
  return run(["tea", "pr", "edit", "--title", title, String(pr.number)]);
}

export async function updateBranch() {
  throw new Error("Updating a branch is only available for GitHub pull requests.");
}

export function create({ title, body, baseBranch, draft }) {
  const argv = ["tea", "pr", "create", "--title", draft ? `WIP: ${title}` : title, "--description", body ?? ""];
  if (baseBranch) argv.push("--base", baseBranch);
  return run(argv);
}

export const { checkout, checkoutWorktree, diff } = refCheckout(fetchStep, async (number) => (await single(number)).pr.baseBranch);

const NO_RUNS = "Workflow runs are only available for GitHub repositories.";
export const runs = async () => {
  throw new Error(NO_RUNS);
};
export const rerun = runs;
export const cancelRun = runs;
