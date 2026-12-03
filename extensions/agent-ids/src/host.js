import { COLLECT_SCRIPT } from "./collect.js";
import { NOTES, buildRows, parseCollect } from "./scan.js";

export const SCAN_TIMEOUT_MS = 20000;

export class ScanError extends Error {}

export async function readWorkspace(api) {
  const [projects, panes] = await Promise.all([api.projects.list(), api.panes.list()]);
  const tabsByWorktree = new Map();
  for (const worktree of new Set(panes.map((pane) => pane.worktreeID))) {
    try {
      tabsByWorktree.set(worktree, await api.tabs.list({ project: worktree }));
    } catch {
      tabsByWorktree.set(worktree, []);
    }
  }
  return { projects, panes, tabsByWorktree };
}

export async function runCollector(api) {
  let result;
  try {
    result = await api.exec({ shell: COLLECT_SCRIPT, timeoutMs: SCAN_TIMEOUT_MS });
  } catch {
    throw new ScanError("The scan command did not run. Muxy did not allow it, or it failed. Select Refresh to try again.");
  }
  if (result.timedOut) throw new ScanError("The scan command took too long. Select Refresh to try again.");
  if (result.truncated) throw new ScanError("The scan output was too large. The table is not shown.");
  if (result.exitCode !== 0) throw new ScanError("The scan command failed. Select Refresh to try again.");
  return result.stdout;
}

export async function scanOnce(api) {
  const workspace = await readWorkspace(api);
  const scan = parseCollect(await runCollector(api));
  return buildRows({ ...workspace, scan });
}

export async function scan(api, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
  const first = await scanOnce(api);
  const retry =
    first.error === NOTES.noProfile || first.rows.some((row) => row.note === NOTES.notSaved || row.note === NOTES.tabMismatch);
  if (!retry) return first;
  await wait(1000);
  return scanOnce(api);
}
