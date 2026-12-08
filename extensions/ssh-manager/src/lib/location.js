export async function switchToLinkedProject(muxy, connection) {
  if (!connection.muxyProjectId) return false;
  let projects;
  try { projects = await muxy.projects.list(); }
  catch { return false; }
  if (!projects.some((project) => project.id === connection.muxyProjectId)) return false;

  if (connection.muxyWorkspaceId) {
    try {
      const workspaces = await muxy.workspaces.list();
      if (workspaces.some((workspace) => workspace.id === connection.muxyWorkspaceId)) {
        await muxy.workspaces.switchTo(connection.muxyWorkspaceId);
      }
    } catch { /* Keep the current workspace when the saved one is unavailable. */ }
  }
  try { await muxy.projects.switchTo(connection.muxyProjectId); return true; }
  catch { return false; }
}
