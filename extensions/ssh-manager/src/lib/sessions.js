export const SSH_PANE_PREFIX = "🔐 SSH · ";

export function listOpenSshSessions(panes, projects = [], trackedSessions = []) {
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const trackedByTab = new Map(trackedSessions.map((session) => [session.tabId, session]));
  const panesByTab = new Map();
  for (const pane of panes) {
    const tabKey = pane.tabID || pane.id;
    if (!panesByTab.has(tabKey)) panesByTab.set(tabKey, []);
    panesByTab.get(tabKey).push(pane);
  }
  return [...panesByTab.entries()].flatMap(([tabKey, tabPanes]) => {
    const tracked = trackedByTab.get(tabKey) || tabPanes.map((pane) => trackedByTab.get(pane.id)).find(Boolean);
    const titled = tabPanes.find((pane) => typeof pane.title === "string" && pane.title.startsWith(SSH_PANE_PREFIX));
    if (!tracked && !titled) return [];
    const recorded = tracked?.paneId ? tabPanes.find((pane) => pane.id === tracked.paneId) : null;
    const pane = recorded || titled || tabPanes[0];
    return [{
      id: pane.id,
      tabId: pane.tabID || tracked?.tabId || null,
      label: tracked?.label || titled.title.slice(SSH_PANE_PREFIX.length),
      project: projectNames.get(pane.projectID) || "Unknown project",
      canSendExit: Boolean(recorded || titled || (!tracked?.paneId && tabPanes.length === 1))
    }];
  })
    .sort((a, b) => a.project.localeCompare(b.project) || a.label.localeCompare(b.label));
}

export function rememberOpenSession(vault, tabId, label, paneId = null) {
  const previous = (vault.openSessions || []).find((session) => session.tabId === tabId);
  vault.openSessions = [...(vault.openSessions || []).filter((session) => session.tabId !== tabId), { tabId, label, paneId: paneId || previous?.paneId || null }];
}

export function forgetOpenSession(vault, tabId) {
  vault.openSessions = (vault.openSessions || []).filter((session) => session.tabId !== tabId);
}

export async function closeOpenSession(muxy, vault, session, delayMs = 750) {
  await muxy.panes.focus(session.id);
  await muxy.panes.send(session.id, "exit\n");
  if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
  try {
    await muxy.tabs.close(session.tabId);
  } catch (error) {
    const panes = await muxy.panes.list();
    if (panes.some((pane) => pane.tabID === session.tabId || pane.id === session.id)) throw error;
  }
  forgetOpenSession(vault, session.tabId);
}
