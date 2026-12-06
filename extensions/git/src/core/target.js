const KEY = "git-custom.target";

let current = { cwd: "", root: "", gitDir: "", forDir: "" };
let pinned = null;
let lastDir = "";
let probes = 0;

export const getRoot = () => current.root;
export const getCwd = () => current.cwd;
export const lastTerminalDir = () => lastDir;

export function pickPane(panes, activeId) {
  const mine = activeId ? panes.filter((pane) => pane.worktreeID === activeId) : panes;
  return mine.find((pane) => pane.isFocused) ?? mine[0] ?? null;
}

export async function terminalDir() {
  const [panes, trees] = await Promise.all([muxy.panes.list().catch(() => []), muxy.worktrees.list().catch(() => [])]);
  const active = trees.find((tree) => tree.isActive);
  return pickPane(panes, active?.id)?.workingDirectory || active?.path || "";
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
    await muxy.storage.set(KEY, current);
  } catch {}
}

async function recall() {
  try {
    return (await muxy.storage.get(KEY)) ?? null;
  } catch {
    return null;
  }
}

export function savedDir(saved, dir) {
  const target = saved?.root || saved?.cwd || "";
  return target && (!dir || saved.forDir === dir) ? target : dir;
}

export async function repoInfo({ follow = false, focused = false } = {}) {
  const seq = ++probes;
  let dir;
  let forDir;
  if (follow) {
    forDir = dir = lastDir = await terminalDir();
    if (pinned && pinned.forDir === dir) dir = pinned.root;
    else pinned = null;
  } else {
    const saved = await recall();
    const target = saved?.root || saved?.cwd || "";
    forDir = focused || !target ? await terminalDir() : saved.forDir ?? "";
    dir = focused ? savedDir(saved, forDir) : target || forDir;
  }
  const info = await probe(dir);
  if (seq === probes) {
    current = { cwd: dir, root: info?.root ?? "", gitDir: info?.gitDir ?? "", forDir };
    if (follow) await remember();
  }
  if (!info) throw new Error("Not a git repository");
  return { ...info, cwd: dir };
}

export function pin(root) {
  pinned = { forDir: current.forDir, root };
  current = { ...current, cwd: root, root };
  void remember();
}
