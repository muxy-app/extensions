// Muxy reports the busiest agent of each worktree, so entries are per worktree.
export const DONE_MS = 8000;
export const MAX_COPIES = 4;

// Applies one agent.status payload. Returns true when that agent just finished.
export function applyStatus(agents, payload, now) {
  const id = payload.worktreeID;
  const previous = agents.get(id);
  if (payload.status === "idle") {
    if (!previous || previous.status === "done") return false;
    agents.set(id, { ...previous, status: "done", until: now + DONE_MS });
    return true;
  }
  agents.set(id, {
    projectID: payload.projectID,
    worktreeID: id,
    paneID: payload.paneID,
    provider: payload.providerID ?? "other",
    status: payload.status,
    since: previous?.status === payload.status ? previous.since : now,
  });
  return false;
}

export function dropFinished(agents, now) {
  for (const [id, agent] of agents) {
    if (agent.status === "done" && agent.until <= now) agents.delete(id);
  }
}

const URGENCY = { waiting: 0, done: 1, working: 2 };

// Waiting first, then just finished, then working; the oldest wins a tie.
export function byUrgency(agents) {
  return [...agents].sort(
    (a, b) => URGENCY[a.status] - URGENCY[b.status] || (a.since ?? 0) - (b.since ?? 0),
  );
}

// Worktrees that get their own pet: every busy one but the main pet's.
export function copiesFor(agents, limit = MAX_COPIES) {
  return byUrgency(agents)
    .slice(1)
    .filter((agent) => agent.status !== "done")
    .slice(0, limit);
}

const VERBS = { waiting: "needs you", done: "is done", working: "is working" };

export function describe(agent, place) {
  const who = agent.provider === "other" ? "agent" : agent.provider;
  return { title: `${who} ${VERBS[agent.status]}`, place: place ?? "" };
}
