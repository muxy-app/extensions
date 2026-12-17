const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Claude Code keeps the spelling of an ID that it was given, also in the file name of the transcript.
const CLAUDE_UUID = new RegExp(UUID.source, "i");
const HEX32 = /^[0-9a-f]{32}$/;
const PID = /^[1-9]\d{0,9}$/;
const INDEX = /^[1-9]\d{0,2}$/;
// The index of a folder in the list that the scan reads: 0 to 63, because the list has at most 64 folders.
const ROW = /^(?:\d|[1-5]\d|6[0-3])$/;
const U64_MAX = "18446744073709551615";

export const VERSION = "6";
// How long one run of the collector may take. The page and the background script run it with the same limit.
export const SCAN_TIMEOUT_MS = 20000;

export const NOTES = {
  incomplete: "The scan did not finish. Select Refresh to try again.",
  badOutput: "The scan output is not in the expected format. Select Refresh to try again.",
  scanError: "Part of the scan failed. Select Refresh to try again.",
  noPanes: "No terminal panes are open.",
  noProfile: "Muxy data for these tabs is not on this computer. Open this tab in a project on this computer.",
  ambiguousProfile: "Two Muxy data files on this computer do not agree. The table is not shown.",
  notSaved: "Muxy did not save this pane yet. Select Refresh in a few seconds.",
  tabMismatch: "The saved Muxy data puts this pane in a different tab. Select Refresh in a few seconds.",
  starting: "The terminal is starting.",
  remote: "This terminal runs on another computer.",
  unknownServer: "Muxy does not say which computer runs this terminal.",
  noAgent: "No agent.",
  changed: "The agent changed during the scan. Select Refresh.",
  conflict: "The Muxy values of an agent do not agree with its terminal, so the scan cannot know which pane it is in.",
  manyAgents: "More than one agent in this terminal.",
  manyIds: "The agent and its child process show different conversation IDs.",
  noAnswer: "The scan could not check this terminal with Muxy. Select Refresh.",
  unconfirmed: "Muxy does not see this agent in the terminal. Select Refresh.",
  codexNoId: "No ID on the command line. Type /status in Codex to see the ID.",
  paneConflict: "Two Muxy data files on this computer do not agree on this pane.",
  codexFork: "Codex started as a fork, so the ID on its command line is not this conversation.",
};

export const FILE_NOTES = {
  missing: "No session file.",
  symlink: "The session file or its folder is a symlink, so the scan did not read it.",
  "not-a-file": "The session file is not a regular file.",
  "too-large": "The session file is larger than 64 KiB.",
  unreadable: "The scan could not read the session file.",
  "folder-changed": "The sessions folder changed during the scan.",
  "no-start": "The session file has no process start time, so it can be from an earlier process.",
  stale: "The session file is from an earlier process.",
  "unknown-config": "The config folder is not known.",
  "no-config-folder": "The config folder has no sessions folder.",
  "bad-json": "The session file is not valid JSON.",
  "other-process": "The session file is for another process.",
  "not-interactive": "The session file is not for an interactive session.",
  "bad-id": "The session file has no valid conversation ID.",
};

export const SOURCES = {
  sessionFile: "session file",
  lockFile: "lock file",
  launch: "command line (launch-time ID, can be old)",
};

// Why a Codex agent has no lock ID, when the command line has no ID either. "none" keeps the /status hint.
export const LOCK_NOTES = {
  none: NOTES.codexNoId,
  many: "This Codex agent holds more than one conversation lock, so the scan cannot tell which conversation it is in.",
  "unknown-home": "The scan does not know the Codex home folder of this agent, so it cannot find the conversation lock.",
  failed: "The scan could not list the files that this Codex agent holds open, so it cannot find the conversation lock.",
};

// Only an ID from one of these can be resumed. An ID from a command line is the one that the program started with.
export const RESUMABLE_SOURCES = new Set([SOURCES.sessionFile, SOURCES.lockFile]);

const AGENT_ROLES = new Map([["claude", new Set(["screen"])], ["codex", new Set(["screen", "fork"])]]);
const PROFILE_STATUSES = new Set(["ok", "not-a-file", "too-large", "unreadable", "bad-json"]);
const ERRORS = new Set(["ps"]);
const SEEN = new Set(["claude", "codex", "other", "unknown"]);
const TERMINAL_STATES = new Set(["idle", "busy"]);
// Why the scan has no lock ID for a Codex agent (L): no lock with a marker, more than one, no usable Codex home, or no answer from lsof.
const LOCK_STATUSES = new Set(["none", "many", "unknown-home", "failed"]);
const SAME_FOLDER = new Set(["yes", "no", "unknown"]);

export function isSessionId(text) {
  return /^[1-9]\d{0,19}$/.test(text) && (text.length < 20 || text <= U64_MAX);
}

const isServer = (text) => text === "-" || HEX32.test(text);
const isLaunch = (kind, text) => text === "-" || (kind === "codex" && UUID.test(text));

export function parseJsonLossless(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "-" || (c >= "0" && c <= "9")) {
      let j = i + 1;
      while (j < text.length && /[0-9.eE+-]/.test(text[j])) j += 1;
      const token = text.slice(i, j);
      out += /^-?\d{16,}$/.test(token) ? `"${token}"` : token;
      i = j;
    } else {
      out += c;
      i += 1;
    }
  }
  return JSON.parse(out);
}

// Every record must have the expected fields, in the expected order, one time.
// Any other line makes the whole scan invalid.
export function parseCollect(text) {
  const result = {
    version: null,
    complete: false,
    profiles: new Map(),
    agents: [],
    sessionFiles: new Map(),
    activity: new Map(),
    configRows: new Map(),
    codexLocks: new Map(),
    sameFolder: new Map(),
    terminals: new Map(),
    conflicts: new Set(),
    changed: new Set(),
    errors: [],
    unknownLines: 0,
  };
  const agentPids = new Set();
  const bad = () => (result.unknownLines += 1);
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const f = line.split("\t");
    const [kind] = f;
    if (result.complete || (result.version === null && kind !== "V")) {
      bad();
      continue;
    }
    if (kind === "V" && f.length === 2 && result.version === null) {
      result.version = f[1];
    } else if (kind === "Z" && f.length === 2 && f[1] === "end") {
      result.complete = true;
    } else if (kind === "X" && f.length === 2 && ERRORS.has(f[1])) {
      result.errors.push(f[1]);
    } else if (kind === "D" && f.length === 3 && INDEX.test(f[1]) && PROFILE_STATUSES.has(f[2]) && !result.profiles.has(f[1])) {
      result.profiles.set(f[1], { status: f[2], local: null, panes: new Map() });
    } else if (
      kind === "I" && f.length === 3 && result.profiles.get(f[1])?.status === "ok" &&
      result.profiles.get(f[1]).local === null && isServer(f[2])
    ) {
      result.profiles.get(f[1]).local = f[2];
    } else if (
      kind === "M" && f.length === 6 && result.profiles.get(f[1])?.local != null &&
      HEX32.test(f[2]) && HEX32.test(f[3]) && isServer(f[4]) && (f[5] === "-" || isSessionId(f[5])) &&
      !result.profiles.get(f[1]).panes.has(f[2])
    ) {
      result.profiles.get(f[1]).panes.set(f[2], { tabId: f[3], server: f[4], session: f[5] === "-" ? null : f[5] });
    } else if (
      kind === "A" && f.length === 8 && AGENT_ROLES.get(f[1])?.has(f[6]) && PID.test(f[2]) && (f[3] === "-" || PID.test(f[3])) &&
      isSessionId(f[4]) && isServer(f[5]) && isLaunch(f[1], f[7]) && !agentPids.has(f[2])
    ) {
      agentPids.add(f[2]);
      result.agents.push({
        kind: f[1],
        pid: Number(f[2]),
        ppid: f[3] === "-" ? null : Number(f[3]),
        session: f[4],
        server: f[5],
        role: f[6],
        launch: f[7] === "-" ? null : f[7],
      });
    } else if (
      kind === "S" && PID.test(f[1]) && !result.sessionFiles.has(Number(f[1])) &&
      ((f.length === 4 && f[2] === "ok" && CLAUDE_UUID.test(f[3])) || (f.length === 3 && Object.hasOwn(FILE_NOTES, f[2])))
    ) {
      result.sessionFiles.set(Number(f[1]), f[2] === "ok" ? { status: "ok", id: f[3] } : { status: f[2] });
    } else if (kind === "G" && f.length === 3 && isSessionId(f[1]) && SEEN.has(f[2]) && !result.activity.has(f[1])) {
      result.activity.set(f[1], f[2]);
    } else if (
      kind === "K" && f.length === 3 && PID.test(f[1]) && !result.configRows.has(Number(f[1])) &&
      (f[2] === "-" || ROW.test(f[2]))
    ) {
      result.configRows.set(Number(f[1]), f[2] === "-" ? null : Number(f[2]));
    } else if (
      kind === "L" && PID.test(f[1]) && !result.codexLocks.has(Number(f[1])) &&
      ((f.length === 4 && f[2] === "ok" && UUID.test(f[3])) || (f.length === 3 && LOCK_STATUSES.has(f[2])))
    ) {
      result.codexLocks.set(Number(f[1]), f[2] === "ok" ? { status: "ok", id: f[3] } : { status: f[2] });
    } else if (kind === "P" && f.length === 3 && PID.test(f[1]) && !result.sameFolder.has(Number(f[1])) && SAME_FOLDER.has(f[2])) {
      result.sameFolder.set(Number(f[1]), f[2]);
    } else if (kind === "F" && f.length === 3 && isSessionId(f[1]) && TERMINAL_STATES.has(f[2]) && !result.terminals.has(f[1])) {
      result.terminals.set(f[1], f[2]);
    } else if (kind === "W" && f.length === 2 && PID.test(f[1]) && !result.conflicts.has(Number(f[1]))) {
      result.conflicts.add(Number(f[1]));
    } else if (kind === "R" && f.length === 2 && PID.test(f[1]) && !result.changed.has(Number(f[1]))) {
      result.changed.add(Number(f[1]));
    } else {
      bad();
    }
  }
  for (const entry of result.profiles.values()) if (entry.status === "ok" && entry.local === null) bad();
  // The collector prints S only for a Claude agent, L only for a Codex agent, G only for the
  // session of an agent, and K, P, W, R and a parent only for an agent. F is for any terminal session.
  const claudePids = new Set(result.agents.filter((agent) => agent.kind === "claude").map((agent) => agent.pid));
  for (const pid of result.sessionFiles.keys()) if (!claudePids.has(pid)) bad();
  const codexPids = new Set(result.agents.filter((agent) => agent.kind === "codex").map((agent) => agent.pid));
  for (const pid of result.codexLocks.keys()) if (!codexPids.has(pid)) bad();
  const sessions = new Set(result.agents.map((agent) => agent.session));
  for (const session of result.activity.keys()) if (!sessions.has(session)) bad();
  const pids = new Set(result.agents.map((agent) => agent.pid));
  for (const pid of [...result.conflicts, ...result.changed, ...result.configRows.keys(), ...result.sameFolder.keys()]) if (!pids.has(pid)) bad();
  for (const agent of result.agents) if (agent.ppid !== null && !pids.has(agent.ppid)) bad();
  return result;
}

// The profile is the Muxy data folder whose pane IDs match the most live panes.
// If two folders match equally, they must agree on every pane, or nothing is shown.
export function chooseProfile(profiles, paneIds) {
  let best = [];
  let bestCount = 0;
  for (const [index, entry] of profiles) {
    if (entry.status !== "ok") continue;
    const matched = paneIds.filter((id) => entry.panes.has(id)).length;
    if (matched === 0) continue;
    if (matched > bestCount) {
      best = [{ index, ...entry }];
      bestCount = matched;
    } else if (matched === bestCount) {
      best.push({ index, ...entry });
    }
  }
  if (best.length === 0) return { choice: null, ambiguous: false };
  if (new Set(best.map((entry) => entry.local)).size > 1) return { choice: null, ambiguous: true };
  for (const id of paneIds) {
    const seen = new Set();
    for (const entry of best) {
      const saved = entry.panes.get(id);
      if (saved) seen.add(`${saved.tabId}|${saved.server}|${saved.session}`);
    }
    if (seen.size > 1) return { choice: null, ambiguous: true };
  }
  return { choice: best[0], ambiguous: false };
}

function claudeEvidence(agent, scan) {
  const file = scan.sessionFiles.get(agent.pid);
  if (file?.status === "ok") return { rank: 1, id: file.id, source: SOURCES.sessionFile, note: null };
  return { rank: 4, id: null, source: null, note: FILE_NOTES[file?.status] ?? FILE_NOTES.missing };
}

// Codex: the lock that this process holds names the conversation that it runs (checked with codex-cli 0.167.0), so the lock ID
// ranks with a Claude session file. After /new or /resume inside Codex, the process can hold the lock of the conversation that it left
// next to the new one for a while: two marked locks, so no lock ID (checked with codex-cli 0.167.0).
// The command line only has the ID that the program started with, so it ranks below.
// An open conversation file does not tell, because one Codex server can have the
// conversations of several terminals. The collector counts a lock only with its marker file.
function codexEvidence(agent, scan) {
  const lock = scan.codexLocks.get(agent.pid);
  if (lock?.status === "ok") return { rank: 1, id: lock.id, source: SOURCES.lockFile, note: null };
  if (agent.role === "fork") return { rank: 4, id: null, source: null, note: NOTES.codexFork };
  if (agent.launch) return { rank: 3, id: agent.launch, source: SOURCES.launch, note: null };
  return { rank: 4, id: null, source: null, note: LOCK_NOTES[lock?.status] ?? NOTES.codexNoId };
}

function evidence(agent, scan) {
  return agent.kind === "claude" ? claudeEvidence(agent, scan) : codexEvidence(agent, scan);
}

// An agent is a screen program and its child screen programs of the same kind.
// The best evidence in that group gives the ID. Different IDs at that level give no ID.
export function resolveSession(all, scan) {
  const unchanged = all.filter((agent) => !scan.changed.has(agent.pid));
  // A Claude process without a valid session file can be a command without a conversation.
  // It counts only if the terminal has no other agent.
  const sure = unchanged.filter((agent) => agent.kind === "codex" || scan.sessionFiles.get(agent.pid)?.status === "ok");
  const live = sure.length > 0 ? sure : unchanged;
  const byPid = new Map(live.map((agent) => [agent.pid, agent]));
  const ancestorOf = (agent) => {
    const seen = new Set([agent.pid]);
    for (let parent = byPid.get(agent.ppid); parent && !seen.has(parent.pid); parent = byPid.get(parent.ppid)) {
      if (parent.kind === agent.kind) return parent;
      seen.add(parent.pid);
    }
    return null;
  };
  const roots = live.filter((agent) => !ancestorOf(agent));
  const chains = roots.map((root) => {
    const members = live.filter((agent) => {
      const visited = new Set();
      for (let current = agent; current && !visited.has(current); current = ancestorOf(current)) {
        if (current === root) return true;
        visited.add(current);
      }
      return false;
    });
    const found = members.map((agent) => ({ agent, ...evidence(agent, scan) }));
    const best = Math.min(...found.map((item) => item.rank));
    const top = found.filter((item) => item.rank === best);
    const ids = new Set(top.map((item) => item.id).filter(Boolean));
    if (ids.size > 1) return { agent: root, rank: best, id: null, source: null, note: NOTES.manyIds };
    return top.find((item) => item.agent === root) ?? top[0];
  });
  return { chains, changed: unchanged.length < all.length && chains.length === 0 };
}

const withoutAgent = (note, candidates = []) => ({ note, provider: null, conversationId: null, idSource: null, pid: null, candidates });

// The agent of one saved pane, from the saved values and the scan alone. The page and the
// background snapshot both call it, so it must not use anything else (no pane list).
// `saved` is { tabId, server, session }, `local` is the ID of this computer.
// In the result, `pid` is the process of the agent that gave the ID: it can be a child of the agent's first process, for example the
// Codex process that holds the lock. The K and P records of that process are the agent's. With two IDs in one agent (manyIds), `pid`
// is the root of the chain (its top agent process), and the ID is null.
export function paneAgent({ saved, local, scan }) {
  if (!saved.session) return withoutAgent(NOTES.starting);
  if (saved.server === "-" || local === "-") return withoutAgent(NOTES.unknownServer);
  if (saved.server !== local) return withoutAgent(NOTES.remote);
  const all = scan.agents.filter((agent) => agent.session === saved.session && agent.server === saved.server);
  if (all.some((agent) => scan.conflicts.has(agent.pid))) return withoutAgent(NOTES.conflict);
  const { chains, changed } = resolveSession(all, scan);
  if (chains.length === 0) return withoutAgent(changed ? NOTES.changed : NOTES.noAgent);
  const seen = scan.activity.get(saved.session);
  if (seen === "unknown") return withoutAgent(NOTES.noAnswer);
  if (!chains.some((item) => item.agent.kind === seen)) return withoutAgent(NOTES.unconfirmed);
  if (chains.length > 1) {
    return withoutAgent(
      NOTES.manyAgents,
      chains.map((item) => ({
        provider: item.agent.kind,
        pid: item.agent.pid,
        conversationId: item.id,
        idSource: item.source,
        note: item.note,
      })),
    );
  }
  const [only] = chains;
  return { note: only.note, provider: only.agent.kind, conversationId: only.id, idSource: only.source, pid: only.agent.pid, candidates: [] };
}

export function buildRows({ projects, tabsByWorktree, panes, scan }) {
  if (!scan.complete) return { rows: [], error: NOTES.incomplete };
  if (scan.version !== VERSION || scan.unknownLines > 0) return { rows: [], error: NOTES.badOutput };
  if (scan.errors.length > 0) return { rows: [], error: NOTES.scanError };
  if (panes.length === 0) return { rows: [], error: NOTES.noPanes };
  const { choice, ambiguous } = chooseProfile(scan.profiles, panes.map((pane) => pane.id));
  if (ambiguous) return { rows: [], error: NOTES.ambiguousProfile };
  if (!choice) return { rows: [], error: NOTES.noProfile };

  const local = choice.local;
  // A pane is withheld when any other Muxy data file that matches live panes has
  // different saved data for it, also when that file matches fewer panes.
  const conflicts = new Set();
  for (const [index, entry] of scan.profiles) {
    if (index === choice.index || entry.status !== "ok") continue;
    if (!panes.some((pane) => entry.panes.has(pane.id))) continue;
    for (const pane of panes) {
      const mine = choice.panes.get(pane.id);
      const other = entry.panes.get(pane.id);
      if (mine && other && (mine.tabId !== other.tabId || mine.server !== other.server || mine.session !== other.session)) {
        conflicts.add(pane.id);
      }
    }
  }
  const paneById = new Map(panes.map((pane) => [pane.id, pane]));
  const projectOrder = new Map(projects.map((project, index) => [project.id, index]));
  const projectName = new Map(projects.map((project) => [project.id, project.name]));
  const placed = new Set();
  const rows = [];

  function row(pane, tab, tabIndex, paneIndex, group) {
    const saved = choice.panes.get(pane.id);
    const base = {
      group,
      projectId: pane.projectID,
      projectName: projectName.get(pane.projectID) ?? null,
      worktreeId: pane.worktreeID,
      tabId: pane.tabID,
      tabIndex,
      tabTitle: tab?.customTitle ?? tab?.title ?? pane.title,
      paneId: pane.id,
      paneIndex,
      paneCount: tab ? tab.paneIDs.filter((id) => paneById.has(id)).length : 1,
      folder: pane.workingDirectory,
      sessionId: saved?.session ?? null,
      provider: null,
      conversationId: null,
      idSource: null,
      pid: null,
      configRow: null,
      sameFolder: null,
      note: null,
      candidates: [],
    };
    if (!saved) return { ...base, note: NOTES.notSaved };
    if (conflicts.has(pane.id)) return { ...base, sessionId: null, note: NOTES.paneConflict };
    if (saved.tabId !== pane.tabID) return { ...base, sessionId: null, note: NOTES.tabMismatch };
    const found = paneAgent({ saved, local, scan });
    // K and P are the agent's own, so a row without a single agent has neither.
    const ofAgent = (map) => (found.pid === null ? null : (map.get(found.pid) ?? null));
    return { ...base, ...found, configRow: ofAgent(scan.configRows), sameFolder: ofAgent(scan.sameFolder) };
  }

  const firstSeen = new Map();
  panes.forEach((pane, index) => {
    if (!firstSeen.has(pane.worktreeID)) firstSeen.set(pane.worktreeID, { project: pane.projectID, index });
  });
  const last = Number.MAX_SAFE_INTEGER;
  const worktrees = [...firstSeen.keys()].sort((a, b) => {
    const left = firstSeen.get(a);
    const right = firstSeen.get(b);
    return (
      (projectOrder.get(left.project) ?? last) - (projectOrder.get(right.project) ?? last) ||
      (a === left.project ? 0 : 1) - (b === right.project ? 0 : 1) ||
      left.index - right.index
    );
  });
  for (const worktree of worktrees) {
    const tabs = [...(tabsByWorktree.get(worktree) ?? [])].sort((a, b) => a.index - b.index);
    for (const tab of tabs) {
      let paneIndex = 0;
      for (const paneId of tab.paneIDs) {
        const pane = paneById.get(paneId);
        if (!pane || placed.has(paneId)) continue;
        placed.add(paneId);
        rows.push(row(pane, tab, tab.index, paneIndex, "tabs"));
        paneIndex += 1;
      }
    }
  }
  for (const pane of panes) {
    if (placed.has(pane.id)) continue;
    rows.push(row(pane, null, null, null, "other"));
  }
  return { rows, error: null, profile: choice.index };
}
