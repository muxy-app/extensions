import { savedDir, TARGET_KEY, terminalPath } from "@/core/target-path";

let current = { cwd: "", root: "", gitDir: "", forDir: "" };
let pinned = null;
let lastDir = "";
let probes = 0;

export const getRoot = () => current.root;
export const getCwd = () => current.cwd;
export const lastTerminalDir = () => lastDir;

export async function terminalDir() {
  const [panes, trees] = await Promise.all([muxy.panes.list().catch(() => []), muxy.worktrees.list().catch(() => [])]);
  return terminalPath(panes, trees);
}

export function parseProbe(stdout) {
  const [root, gitDir] = String(stdout ?? "").trim().split("\n");
  if (!root) return null;
  const dir = gitDir || `${root}/.git`;
  return { root, gitDir: dir, isWorktree: /\/worktrees\//.test(dir) };
}

async function probe(dir) {
  if (!dir) return null;
  const res = await muxy.exec(["git", "rev-parse", "--show-toplevel", "--absolute-git-dir"], { cwd: dir }).catch(() => null);
  return res?.exitCode === 0 ? parseProbe(res.stdout) : null;
}

async function remember() {
  try {
    await muxy.storage.set(TARGET_KEY, current);
  } catch {}
}

async function recall() {
  try {
    return (await muxy.storage.get(TARGET_KEY)) ?? null;
  } catch {
    return null;
  }
}

export async function repoInfo({ follow = false, focused = false, onTarget = null } = {}) {
  const seq = ++probes;
  let dir;
  let forDir;
  if (follow) {
    forDir = dir = lastDir = await terminalDir();
    if (pinned && pinned.forDir === dir) dir = pinned.root;
    else pinned = null;
  } else {
    const live = focused ? terminalDir() : null;
    const saved = await recall();
    const target = saved?.root || saved?.cwd || "";
    forDir = focused || !target ? await (live ?? terminalDir()) : saved.forDir ?? "";
    dir = focused ? savedDir(saved, forDir) : target || forDir;
    if (seq === probes && dir && dir === saved?.root) current = { ...saved, cwd: dir, forDir };
  }
  if (dir) onTarget?.(dir);
  const info = await probe(dir);
  if (seq === probes) {
    current = { cwd: dir, root: info?.root ?? "", gitDir: info?.gitDir ?? "", forDir };
    if (follow) void remember();
  }
  if (!info) throw new Error("Not a git repository");
  return { ...info, cwd: dir };
}

export function pin(root) {
  pinned = { forDir: current.forDir, root };
  current = { ...current, cwd: root, root };
  void remember();
}
