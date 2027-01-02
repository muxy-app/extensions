// "project / worktree" for an agent, looked up once per worktree.
export function createPlaces() {
  const names = new Map();

  async function lookUp({ projectID, worktreeID }) {
    const project = (await muxy.projects.list()).find((p) => p.id === projectID);
    if (!project) return "";
    if (worktreeID === projectID) return project.name;
    const worktree = (await muxy.worktrees.list(projectID)).find((w) => w.id === worktreeID);
    return worktree ? `${project.name} / ${worktree.name}` : project.name;
  }

  return {
    async nameOf(agent) {
      if (!names.has(agent.worktreeID)) {
        try {
          names.set(agent.worktreeID, await lookUp(agent));
        } catch (err) {
          console.warn("coding-pet: name lookup failed", err);
          return "";
        }
      }
      return names.get(agent.worktreeID);
    },
  };
}
