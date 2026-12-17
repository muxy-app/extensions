// The saved list: the agents that run now, kept so that the owner can resume them after a Muxy server restart.
// The background script bundles this file in a bare JavaScript engine, so it uses ECMAScript built-ins only.
// The list that goes to storage is plain JSON. The snapshot holds Map and Set values, and is never stored.
import { checkRow, commandText } from "./commands.js";
import { NOTES, RESUMABLE_SOURCES, SOURCES, VERSION, isSessionId, paneAgent } from "./scan.js";
import { utf8Bytes } from "./utf8.js";

export const SAVED_KEY = "saved-agents";
export const SAVED_VERSION = 1;

const HEX32 = /^[0-9a-f]{32}$/;
const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MARK = /^[0-9a-f]{8}$/;
const KINDS = new Set(["claude", "codex"]);
const STATES = new Set(["running", "offered"]);
const ID_SOURCES = new Set(Object.values(SOURCES));
const SAME_FOLDER = new Set(["yes", "no", "unknown"]);
// The list keeps at most this many known panes. A snapshot with more keeps its first PANES_MAX panes, so the stored list stays valid.
const PANES_MAX = 4096;
const SLOT = /^[0-9a-f]{32}\/(?:0|[1-9][0-9]{0,8})$/;
const hasOwn = (object, name) => Object.prototype.hasOwnProperty.call(object, name);

// local: the ID of the computer that the list belongs to, as the I record of the page's scan gives it, or null before the first scan.
// It is always a real ID: a scan whose I value is "-" (Muxy does not say) records nothing.
// The scan runs on the computer of the project on screen, so a scan of another computer must not change the list.
// panes: the known panes, pane ID -> the slot ("tabId/index") where a scan first saw that pane, in any state of its agent.
// A pane keeps that slot while it stays in the snapshots. The pane that a restart renews is a pane that no scan knew, or one that a
// scan first saw in the slot where it is now. A pane that a scan first saw in another slot has shifted or moved into this slot.
export function emptySaved() {
  return { version: SAVED_VERSION, profile: null, local: null, scriptMark: null, panes: {}, entries: [] };
}

// An entry is the agent of one slot, the n-th terminal pane of a tab. A restart gives a pane a new ID but keeps its slot.
const slotKey = (entry) => `${entry.tabId}/${entry.index}`;

// verified: false marks an entry that a page scan put on offer while the list was not kept current (see flagUnverified). Absent means
// verified. A copy keeps the flag only when the entry has one.
function copyEntry(entry) {
  const copy = {
    tabId: entry.tabId,
    index: entry.index,
    paneId: entry.paneId,
    session: entry.session,
    server: entry.server,
    kind: entry.kind,
    conversationId: entry.conversationId,
    idSource: entry.idSource,
    sameFolder: entry.sameFolder,
    configFolder: entry.configFolder,
    state: entry.state,
    lastSeen: entry.lastSeen,
    renewedPaneId: entry.renewedPaneId,
  };
  if (hasOwn(entry, "verified")) copy.verified = entry.verified;
  return copy;
}

const withEntries = (saved, panes, entries) => ({
  version: saved.version, profile: saved.profile, local: saved.local, scriptMark: saved.scriptMark, panes, entries,
});

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isHex32 = (value) => typeof value === "string" && HEX32.test(value);
// The computer of a list: null, or a real computer ID (32 hex digits). The I value "-" is never stored.
const isLocal = (value) => value === null || isHex32(value);

function isEntry(entry) {
  return (
    isObject(entry) &&
    isHex32(entry.tabId) && Number.isSafeInteger(entry.index) && entry.index >= 0 && isHex32(entry.paneId) &&
    typeof entry.session === "string" && isSessionId(entry.session) && isHex32(entry.server) && KINDS.has(entry.kind) &&
    typeof entry.conversationId === "string" && CONVERSATION_ID.test(entry.conversationId) && ID_SOURCES.has(entry.idSource) &&
    (entry.sameFolder === null || SAME_FOLDER.has(entry.sameFolder)) &&
    (entry.configFolder === null || typeof entry.configFolder === "string") &&
    STATES.has(entry.state) && Number.isFinite(entry.lastSeen) &&
    // A running entry is in the pane that it was saved in. An offered entry knows the renewed pane that it waits in.
    (entry.state === "running" ? entry.renewedPaneId === null : isHex32(entry.renewedPaneId)) &&
    (!hasOwn(entry, "verified") || typeof entry.verified === "boolean")
  );
}

// The stored value as a saved list, or an empty list when it has the wrong shape or version.
// One bad entry makes the whole list empty: the list is written only by this file, so a bad value is not one of its own.
export function readSaved(value) {
  if (!isObject(value) || value.version !== SAVED_VERSION) return emptySaved();
  const { profile, local, scriptMark: mark, panes, entries } = value;
  if (profile !== null && typeof profile !== "string") return emptySaved();
  if (!isLocal(local)) return emptySaved();
  if (mark !== null && !(typeof mark === "string" && MARK.test(mark))) return emptySaved();
  if (!isObject(panes) || !Object.keys(panes).every((id) => HEX32.test(id) && typeof panes[id] === "string" && SLOT.test(panes[id]))) return emptySaved();
  if (Object.keys(panes).length > PANES_MAX) return emptySaved();
  if (!Array.isArray(entries) || !entries.every(isEntry)) return emptySaved();
  if (new Set(entries.map(slotKey)).size !== entries.length) return emptySaved();
  return { version: SAVED_VERSION, profile, local, scriptMark: mark, panes: { ...panes }, entries: entries.map(copyEntry) };
}

// FNV-1a, 32 bits, over the UTF-8 bytes. It tells which scan command a saved list was made with. It is not a security check.
export function scriptMark(text) {
  let hash = 0x811c9dc5;
  for (const byte of utf8Bytes(text)) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, "0");
}

// What one complete scan says about the panes of one Muxy data file (the profile), or null when the scan cannot be used.
//   local: the ID of this computer
//   tabs: the IDs of the tabs that have a terminal pane
//   slots: "tabId/index" -> { paneId, session, busy }, busy is true, false, or null when the scan has no answer
//   agents: "tabId/index" -> Agent, "none" (the pane has no agent, or its Codex agent holds more than one conversation lock), or
//     "uncertain" (the scan cannot tell)
// A pane has no agent for sure only when its terminal is alive, which is an F record for its session. A session with no process
// at all has no agent either, but its terminal can be dead: Muxy renews the panes of a stopped server only after it is back.
// The one other "none" is a Codex agent, confirmed by the server, that holds more than one conversation lock.
// A profile with no terminal pane gives null, because a Muxy file that changed its format looks the same as "every tab was closed".
export function snapshotFromScan(scan, profile, commands) {
  if (!scan.complete || scan.version !== VERSION || scan.unknownLines > 0 || scan.errors.length > 0) return null;
  if (typeof profile !== "string") return null;
  const chosen = scan.profiles.get(profile);
  if (!chosen || chosen.status !== "ok" || chosen.local == null || chosen.panes.size === 0) return null;

  const tabs = new Set();
  const slots = new Map();
  const agents = new Map();
  const counts = new Map();
  for (const [paneId, saved] of chosen.panes) {
    const index = counts.get(saved.tabId) ?? 0;
    counts.set(saved.tabId, index + 1);
    tabs.add(saved.tabId);
    const slot = `${saved.tabId}/${index}`;
    const terminal = saved.session === null ? undefined : scan.terminals.get(saved.session);
    slots.set(slot, { paneId, session: saved.session, busy: terminal === "busy" ? true : terminal === "idle" ? false : null });

    const found = paneAgent({ saved, local: chosen.local, scan });
    if (holdsManyLocks(found, saved, scan)) {
      // A Codex agent that holds more than one conversation lock went to another conversation (/new or /resume inside Codex) and still
      // holds the old lock. The saved conversation of this pane is old and the new one is not known: the saved entry ends, as when the
      // agent ended.
      agents.set(slot, "none");
    } else if (found.note === NOTES.noAgent) {
      agents.set(slot, terminal === undefined ? "uncertain" : "none");
    } else if (found.note !== null || found.conversationId === null) {
      agents.set(slot, "uncertain");
    } else {
      // K and P are the values of the agent that gave the ID.
      const folderRow = scan.configRows.get(found.pid) ?? null;
      agents.set(slot, {
        paneId,
        session: saved.session,
        server: saved.server,
        kind: found.provider,
        conversationId: found.conversationId,
        idSource: found.idSource,
        sameFolder: scan.sameFolder.get(found.pid) ?? null,
        configFolder: folderRow === null ? null : (commands[folderRow]?.folder ?? null),
      });
    }
  }
  return { local: chosen.local, tabs, slots, agents };
}

const isAgent = (value) => typeof value === "object" && value !== null;

// True when the pane has one agent chain of Codex, and any Codex agent of its session holds more than one conversation lock (L many).
// The lock holder can be a child of the process that gave a command-line ID, so every Codex agent of the session counts.
// The provider is "codex" only when the live Muxy server confirms Codex in that session (the G record that paneAgent checks). A stale
// process in the gap before Muxy renews the panes after a restart gives no provider, so this rule does not apply to it.
function holdsManyLocks(found, saved, scan) {
  if (found.provider !== "codex") return false;
  return scan.agents.some(
    (agent) => agent.kind === "codex" && agent.session === saved.session && agent.server === saved.server && scan.codexLocks.get(agent.pid)?.status === "many",
  );
}

// The slot of the snapshot that holds the pane, or null.
function slotOfPane(snapshot, paneId) {
  for (const [slot, value] of snapshot.slots) if (value.paneId === paneId) return slot;
  return null;
}

function fromAgent(slot, agent, now) {
  const cut = slot.lastIndexOf("/");
  return {
    tabId: slot.slice(0, cut),
    index: Number(slot.slice(cut + 1)),
    paneId: agent.paneId,
    session: agent.session,
    server: agent.server,
    kind: agent.kind,
    conversationId: agent.conversationId,
    idSource: agent.idSource,
    sameFolder: agent.sameFolder,
    configFolder: agent.configFolder,
    state: "running",
    lastSeen: now,
    renewedPaneId: null,
  };
}

// An entry that the snapshot has no agent for: the entry that stays (as it is, or changed), or null.
// `panes` is the map of the known panes before this snapshot.
function survive(entry, snapshot, panes) {
  const key = slotKey(entry);
  const slot = snapshot.slots.get(key);
  if (!snapshot.tabs.has(entry.tabId) || !slot) return null;
  // Only a slot that surely has no agent can end an entry. When the scan cannot tell, the entry stays as it was.
  if (snapshot.agents.get(key) !== "none") return copyEntry(entry);
  if (entry.state === "running") {
    // The same pane without its agent: it ended.
    if (slot.paneId === entry.paneId) return null;
    // The entry's own pane is still in the snapshot, in another slot: it shifted, for example when a split put a pane before it. No
    // restart renewed it. While the scan cannot tell what that pane runs, the entry waits as it is. Else the agent ended there, or another
    // conversation runs there, which the snapshot saves as its own entry.
    const moved = slotOfPane(snapshot, entry.paneId);
    if (moved !== null) return snapshot.agents.get(moved) === "uncertain" ? copyEntry(entry) : null;
    // Another pane that a scan first saw in another slot shifted or moved into this one, for example when a pane before it was closed.
    // Only a pane that no scan saw, or saw first in this slot, is the renewed pane.
    if (hasOwn(panes, slot.paneId) && panes[slot.paneId] !== key) return null;
    return { ...copyEntry(entry), state: "offered", renewedPaneId: slot.paneId };
  }
  // On offer: it ends when its renewed pane was replaced by another restart, or when something runs in the renewed pane.
  if (slot.paneId !== entry.renewedPaneId || slot.busy === true) return null;
  return copyEntry(entry);
}

// The entry for the agent of a slot. A scan whose ID of the same conversation, in the same pane, comes from a source that can't be
// resumed (for example one where lsof gave no answer, so the ID came from the command line) keeps the stored source that can be.
function upsert(entry, slot, agent, now) {
  const next = fromAgent(slot, agent, now);
  const sameRun = entry !== null && entry.paneId === next.paneId && entry.conversationId === next.conversationId;
  if (sameRun && RESUMABLE_SOURCES.has(entry.idSource) && !RESUMABLE_SOURCES.has(next.idSource)) next.idSource = entry.idSource;
  return next;
}

// The saved list after one snapshot. It never changes its arguments.
// An agent in a slot sets the entry of that slot, also when the slot had another conversation. Then the other entries:
//   the conversation runs in another slot now: dropped (it is not to be resumed a second time)
//   the tab or the slot is gone: dropped
//   the scan cannot tell what the slot has: unchanged
//   running, the same pane has no agent now, or its Codex agent holds more than one conversation lock: dropped
//   running, another pane is in the slot, and the entry's own pane is in another slot of the snapshot (it shifted): unchanged while
//     the scan cannot tell what that slot has, else dropped
//   running, another pane is in the slot and a scan first saw it in another slot: dropped (it shifted or moved here)
//   running, another pane is in the slot and no scan saw it, or one saw it first in this slot: offered (a restart renewed it),
//     and it keeps the ID of that pane
//   offered, its renewed pane is busy, or the slot has yet another pane (another restart): dropped
//   offered, its renewed pane is idle: unchanged
// So scans after a restart, when no agent runs, keep the list.
// The rules read the known panes of `saved`, as they were before this snapshot. The panes of the result are the panes of the snapshot,
// each in the slot where it was first seen: a pane that is not live yet or has an uncertain agent is recorded too. A pane that has left
// the snapshot is forgotten.
export function updateSaved(saved, snapshot, now) {
  const running = new Set();
  for (const agent of snapshot.agents.values()) if (isAgent(agent)) running.add(agent.conversationId);
  const entries = [];
  const placed = new Set();
  for (const entry of saved.entries) {
    const slot = slotKey(entry);
    placed.add(slot);
    const agent = snapshot.agents.get(slot);
    let next = null;
    if (isAgent(agent)) next = upsert(entry, slot, agent, now);
    else if (!running.has(entry.conversationId)) next = survive(entry, snapshot, saved.panes);
    if (next) entries.push(next);
  }
  for (const [slot, agent] of snapshot.agents) {
    if (isAgent(agent) && !placed.has(slot)) entries.push(fromAgent(slot, agent, now));
  }
  const panes = {};
  let count = 0;
  for (const [slot, { paneId }] of snapshot.slots) {
    if (count === PANES_MAX) break;
    panes[paneId] = hasOwn(saved.panes, paneId) ? saved.panes[paneId] : slot;
    count += 1;
  }
  return withEntries(saved, panes, entries);
}

// `after` with each entry that was running in `before` and is offered now (the same tab, index and conversation) marked verified: false.
// The page calls it when the list did not have the mark of its scan command: the background did not keep the list current, so an agent
// that the owner closed on purpose can still be running in it. Its offer then starts unticked.
export function flagUnverified(before, after) {
  const same = (a, b) => a.tabId === b.tabId && a.index === b.index && a.conversationId === b.conversationId;
  const wasRunning = (entry) => before.entries.some((old) => old.state === "running" && same(old, entry));
  const entries = after.entries.map((entry) => (entry.state === "offered" && wasRunning(entry) ? { ...copyEntry(entry), verified: false } : copyEntry(entry)));
  return withEntries(after, { ...after.panes }, entries);
}

// The list without the entry of the same tab, index and conversation. For an entry that was resumed or dismissed.
export function removeEntry(saved, entry) {
  const same = (other) => other.tabId === entry.tabId && other.index === entry.index && other.conversationId === entry.conversationId;
  return withEntries(saved, { ...saved.panes }, saved.entries.filter((other) => !same(other)).map(copyEntry));
}

// Why a saved agent can't be resumed now. The reason of an offer is one of these texts.
export const OFFER_NOTES = {
  notSaved: "Muxy has not saved this pane yet. Select Refresh in a few seconds.",
  remote: "On another computer.",
  noId: "No conversation ID.",
  oldId: "This ID can be old, so it is not resumed.",
  folder: "The agent was in a different folder than the pane.",
  noCommand: "Its config folder is not in Resume commands.",
  busy: "Something is running in this pane.",
  unknownState: "The scan could not tell whether this pane is free. Select Refresh.",
};

// The offer of one offered entry. The pane is the pane of the snapshot's slot, so that the count of the panes of a tab is the collector's.
// The first failed check gives the note. The command is made only for an offer that passed all of them, from the row that the
// commands list has now for the config folder: not from the row at save time, and never from a row that checkRow refuses.
function offerFor(entry, snapshot, commands) {
  const slot = snapshot.slots.get(slotKey(entry));
  const paneId = slot ? slot.paneId : null;
  const refuse = (note) => ({ entry: copyEntry(entry), paneId, resumable: false, reason: OFFER_NOTES[note], command: null });
  if (!slot) return refuse("notSaved");
  if (entry.server !== snapshot.local) return refuse("remote");
  if (!entry.conversationId) return refuse("noId");
  if (!RESUMABLE_SOURCES.has(entry.idSource)) return refuse("oldId");
  if (entry.sameFolder !== "yes") return refuse("folder");
  const row = commands.find((candidate) => candidate.folder === entry.configFolder);
  if (!row || checkRow(row) !== null) return refuse("noCommand");
  // Only a pane that surely has no program running gets a command.
  if (slot.busy !== false) return refuse(slot.busy === true ? "busy" : "unknownState");
  let command;
  try {
    command = commandText(row.command, entry.conversationId);
  } catch {
    return refuse("noId");
  }
  return { entry: copyEntry(entry), paneId, resumable: true, reason: null, command };
}

// The offers of the saved list, one for each offered entry, in the order of the list. Nothing here changes the list or the snapshot.
export function offers(saved, snapshot, commands) {
  return saved.entries.filter((entry) => entry.state === "offered").map((entry) => offerFor(entry, snapshot, commands));
}
