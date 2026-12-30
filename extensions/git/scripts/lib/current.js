import { currentStep as glabStep, hostStep } from "@/core/forge/glab-steps";
import { currentStep as teaStep, loginStep, parseTeaHosts, storedPrStep } from "@/core/forge/tea-steps";
import { remoteHost } from "@/core/remote";
import { isMissingRepo } from "@/core/status";
import { savedDir, TARGET_KEY, terminalPath } from "@/core/target-path";
import { exec, fail, notify, tryExec } from "./sync.js";

export function withBranch(title, action) {
  try {
    const dir = terminalPath(muxy.panes.list(), muxy.worktrees.list());
    const opts = { cwd: dir ? savedDir(muxy.storage.get(TARGET_KEY), dir) : undefined };
    const branch = exec(["git", "branch", "--show-current"], opts).trim();
    if (!branch) return notify("HEAD is detached. Switch to a branch first.");
    action(branch, opts);
  } catch (err) {
    if (isMissingRepo(err.message)) return notify("The current folder is not a Git repository.");
    fail(title, err);
  }
}

function currentPr(branch, opts) {
  const host = remoteHost(tryExec(["git", "remote", "get-url", "origin"], opts));
  if (host && host !== "github.com") {
    const forgeStep = parseTeaHosts(tryExec(loginStep, opts)).has(host) ? teaStep : tryExec(hostStep(host), opts).trim() ? glabStep : null;
    if (forgeStep) {
      const { argv, parse } = forgeStep(branch, tryExec(storedPrStep(branch), opts));
      return parse(exec(argv, opts));
    }
  }
  try {
    const out = exec(["gh", "pr", "view", "--json", "url"], opts);
    return out.trim() ? JSON.parse(out) : null;
  } catch (err) {
    if (/no pull requests? found|no git remotes found/i.test(err.message)) return null;
    throw err;
  }
}

export function withPrLink(title, action) {
  withBranch(title, (branch, opts) => {
    const pr = currentPr(branch, opts);
    if (!pr) return notify(`No pull request found for “${branch}”.`);
    if (typeof pr.url !== "string" || !/^https?:\/\/\S+$/i.test(pr.url)) throw new Error("The pull request has no valid web link.");
    action(pr.url);
  });
}
