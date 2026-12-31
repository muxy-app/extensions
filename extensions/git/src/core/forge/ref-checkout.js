import { run, tryRun, worktreeAdd } from "@/core/git";
import { branchSteps, prRef } from "@/core/forge/tea-steps";

export async function currentBranch() {
  return (await tryRun(["git", "branch", "--show-current"])).trim();
}

export function refCheckout(fetchStep, baseBranchOf) {
  async function fetchHead(number) {
    await run(fetchStep(number));
    return prRef(number);
  }

  async function prepareBranch(number) {
    await fetchHead(number);
    const { branch, steps } = branchSteps(number, await currentBranch());
    for (const step of steps) await run(step);
    return branch;
  }

  return {
    async checkout(number) {
      const branch = await prepareBranch(number);
      if ((await currentBranch()) !== branch) await run(["git", "switch", branch]);
    },
    async checkoutWorktree(number, path) {
      return worktreeAdd(path, await prepareBranch(number));
    },
    async diff(number) {
      const ref = await fetchHead(number);
      const baseBranch = await baseBranchOf(number).catch(() => "");
      const base = baseBranch ? `origin/${baseBranch.replace(/^.*:/, "")}` : "origin/HEAD";
      const mergeBase = (await tryRun(["git", "merge-base", base, ref])).trim() || base;
      return run(["git", "diff", "--no-color", "-M", `${mergeBase}..${ref}`]);
    },
  };
}
