import { fromTea, parseTeaList, teaQueryState } from "@/core/forge/normalize";
import { remoteHost } from "@/core/remote";

const FIELDS = "index,state,title,author,url,mergeable,base,head,ci,updated";
export const loginStep = ["tea", "login", "list", "--output", "json"];

export function parseTeaHosts(out) {
  const hosts = new Set();
  try {
    for (const login of JSON.parse(out || "[]")) {
      const host = remoteHost(login.url);
      if (host) hosts.add(host);
      if (login.ssh_host) hosts.add(String(login.ssh_host).toLowerCase());
    }
  } catch {}
  return hosts;
}

export function listStep(filter, limit) {
  return ["tea", "pr", "list", "--state", teaQueryState(filter), "--fields", FIELDS, "--output", "json", "--limit", String(limit)];
}

export function storedPrStep(branch) {
  return ["git", "config", "--get", `branch.${branch}.muxy-pr-number`];
}

export function currentStep(branch, stored) {
  const number = stored.trim();
  if (/^[1-9]\d*$/.test(number)) {
    return { argv: ["tea", "pr", number, "--output", "json"], parse: (out) => fromTea(JSON.parse(out)) };
  }
  return {
    argv: listStep("open", 100),
    parse: (out) => parseTeaList(out, "open").find((pr) => pr.headBranch === branch || pr.headBranch.endsWith(`:${branch}`)) ?? null,
  };
}

export function prRef(number) {
  return `refs/muxy/pr/${number}`;
}

export function fetchStep(number) {
  return ["git", "fetch", "origin", `+refs/pull/${number}/head:${prRef(number)}`];
}

export function branchSteps(number, currentBranch) {
  const branch = `pr/${number}`;
  const steps = [currentBranch === branch ? ["git", "merge", "--ff-only", prRef(number)] : ["git", "branch", "-f", branch, prRef(number)]];
  steps.push(["git", "config", `branch.${branch}.muxy-pr-number`, String(number)]);
  return { branch, steps };
}
