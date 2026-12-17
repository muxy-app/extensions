import { COLLECT_SCRIPT } from "./collect.js";
import { NOTES, SCAN_TIMEOUT_MS, buildRows, parseCollect } from "./scan.js";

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

// input is the folder list for the collector's stdin (collectInput in commands.js). The runner closes stdin after it, or at once when it is empty.
export async function runCollector(api, input = "") {
  let result;
  try {
    result = await api.exec({ shell: COLLECT_SCRIPT, stdin: input, timeoutMs: SCAN_TIMEOUT_MS });
  } catch (error) {
    // The page shows only this text. Muxy's own error stays as the cause: the resume run reads a refusal from it (app.js recheck).
    throw new ScanError("The scan command did not run. Muxy did not allow it, or it failed. Select Refresh to try again.", { cause: error });
  }
  if (result.timedOut) throw new ScanError("The scan command took too long. Select Refresh to try again.");
  if (result.truncated) throw new ScanError("The scan output was too large. The table is not shown.");
  if (result.exitCode !== 0) throw new ScanError("The scan command failed. Select Refresh to try again.");
  return result.stdout;
}

// The rows, plus the parsed scan and the workspace that they come from.
export async function scanOnce(api, input = "") {
  const workspace = await readWorkspace(api);
  const parsed = parseCollect(await runCollector(api, input));
  return { ...buildRows({ ...workspace, scan: parsed }), scan: parsed, workspace };
}

export async function scan(api, input = "", wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
  const first = await scanOnce(api, input);
  const retry =
    first.error === NOTES.noProfile || first.rows.some((row) => row.note === NOTES.notSaved || row.note === NOTES.tabMismatch);
  if (!retry) return first;
  await wait(1000);
  return scanOnce(api, input);
}
