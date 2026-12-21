export const TARGET_KEY = "git-custom.target";

export function pickPane(panes, activeId) {
  const mine = activeId ? panes.filter((pane) => pane.worktreeID === activeId) : panes;
  return mine.find((pane) => pane.isFocused) ?? mine[0] ?? null;
}

export function terminalPath(panes, trees) {
  const active = trees.find((tree) => tree.isActive);
  return pickPane(panes, active?.id)?.workingDirectory || active?.path || "";
}

export function savedDir(saved, dir) {
  const target = saved?.root || saved?.cwd || "";
  return target && (!dir || saved.forDir === dir) ? target : dir;
}
