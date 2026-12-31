import * as gh from "@/core/forge/gh";
import * as glab from "@/core/forge/glab";
import * as tea from "@/core/forge/tea";
import { hostStep } from "@/core/forge/glab-steps";
import { loginStep, parseTeaHosts } from "@/core/forge/tea-steps";
import { remoteUrl, tryRun } from "@/core/git";
import { remoteHost } from "@/core/remote";

let teaHosts = null;
const glabHosts = new Map();
const backends = new Map();

function loadTeaHosts() {
  teaHosts ??= tryRun(loginStep).then(parseTeaHosts);
  return teaHosts;
}

function glabKnows(host) {
  if (!glabHosts.has(host)) glabHosts.set(host, tryRun(hostStep(host)).then((out) => !!out.trim()));
  return glabHosts.get(host);
}

async function detect() {
  const url = await remoteUrl();
  if (!url) return { kind: "none", api: gh, url: "" };
  const host = remoteHost(url);
  if (host === "github.com") return { kind: gh.kind, api: gh, url };
  if ((await loadTeaHosts()).has(host)) return { kind: tea.kind, api: tea, url };
  if (host && (await glabKnows(host))) return { kind: glab.kind, api: glab, url };
  return { kind: gh.kind, api: gh, url };
}

export function forgeFor(root) {
  const key = root ?? "";
  if (!backends.has(key)) {
    const promise = detect().catch(() => ({ kind: "none", api: gh, url: "" }));
    backends.set(key, promise);
  }
  return backends.get(key);
}

export function forgetForge(root) {
  backends.delete(root ?? "");
}
