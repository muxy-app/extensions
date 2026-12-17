import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_COMMANDS } from "../src/commands.js";
import { SOURCES, parseCollect } from "../src/scan.js";
import {
  OFFER_NOTES, SAVED_KEY, SAVED_VERSION, emptySaved, flagUnverified, offers, readSaved, removeEntry, scriptMark, snapshotFromScan, updateSaved,
} from "../src/saved.js";

const H = (c) => c.repeat(32);
const LOCAL = H("a");
const REMOTE = H("b");
// Pane IDs and tab IDs: 32 hex digits, so a pane and a tab never share an ID.
const P = (n) => "9".repeat(30) + String(n).padStart(2, "0");
const TB = (n) => "8".repeat(30) + String(n).padStart(2, "0");
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-7333-8333-333333333333";
const NOW1 = 1_000;
const NOW2 = 2_000;
const COMMANDS = DEFAULT_COMMANDS;

function scanOf(lines, { version = "6", end = true } = {}) {
  return parseCollect([`V\t${version}`, ...lines, ...(end ? ["Z\tend"] : [])].join("\n") + "\n");
}

const profile = (index = "1", local = LOCAL) => [`D\t${index}\tok`, `I\t${index}\t${local}`];
const M = (pane, tab, session, server = LOCAL, index = "1") => `M\t${index}\t${pane}\t${tab}\t${server}\t${session}`;
const F = (session, state) => `F\t${session}\t${state}`;

// A Claude agent with a session file. Row 0 is the first folder of the commands list.
const claude = (pid, session, id, { row = 0, same = "yes" } = {}) => [
  `A\tclaude\t${pid}\t-\t${session}\t${LOCAL}\tscreen\t-`, `S\t${pid}\tok\t${id}`, `G\t${session}\tclaude`, `K\t${pid}\t${row ?? "-"}`, `P\t${pid}\t${same}`,
];
// A Codex agent that holds a conversation lock.
const codex = (pid, session, id, { row = 1, same = "no" } = {}) => [
  `A\tcodex\t${pid}\t-\t${session}\t${LOCAL}\tscreen\t-`, `L\t${pid}\tok\t${id}`, `G\t${session}\tcodex`, `K\t${pid}\t${row ?? "-"}`, `P\t${pid}\t${same}`,
];

const world = (panes, lines = []) => scanOf([...profile(), ...panes.map(([pane, tab, session, server]) => M(pane, tab, session, server)), ...lines]);

// Before the restart: tab 1 has two panes (Claude, Codex), tab 2 has one idle pane.
const before = () =>
  world(
    [[P(1), TB(1), "5"], [P(2), TB(1), "6"], [P(3), TB(2), "7"]],
    [...claude(10, "5", U1), ...codex(20, "6", U2), F("5", "busy"), F("6", "busy"), F("7", "idle")],
  );
// After the restart: the same tabs, the same order, new pane IDs and new sessions, no agent.
const after = (lines = [F("15", "idle"), F("16", "idle"), F("17", "idle")]) =>
  world([[P(11), TB(1), "15"], [P(12), TB(1), "16"], [P(13), TB(2), "17"]], lines);

const snap = (scan, index = "1", commands = COMMANDS) => snapshotFromScan(scan, index, commands);
const key = (tab, index) => `${tab}/${index}`;

const entry = (over = {}) => ({
  tabId: TB(1), index: 0, paneId: P(1), session: "5", server: LOCAL, kind: "claude", conversationId: U1, idSource: SOURCES.sessionFile,
  sameFolder: "yes", configFolder: "~/.claude", state: "running", lastSeen: NOW1, renewedPaneId: null, ...over,
});
const offered = (over = {}) => entry({ state: "offered", renewedPaneId: P(11), ...over });
const savedOf = (...entries) => ({ ...emptySaved(), profile: "1", scriptMark: "0123abcd", entries });
const withPanes = (saved, panes) => ({ ...saved, panes });
// The known panes: pane ID -> the slot where the pane was first seen. Each argument is [paneId, tabId, index].
const seen = (...triples) => Object.fromEntries(triples.map(([pane, tab, index]) => [pane, key(tab, index)]));
// The list as updateSaved leaves it when no entry changes: the same entries, and the given known panes.
const unchanged = (saved, panes = {}) => withPanes(saved, panes);

const started = () => updateSaved(emptySaved(), snap(before()), NOW1);

function deepFreeze(value) {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

test("the storage key, the version and the empty list", () => {
  assert.equal(SAVED_KEY, "saved-agents");
  assert.equal(SAVED_VERSION, 1);
  assert.deepEqual(emptySaved(), { version: 1, profile: null, local: null, scriptMark: null, panes: {}, entries: [] });
  assert.notEqual(emptySaved(), emptySaved(), "a new object each time");
  assert.notEqual(emptySaved().entries, emptySaved().entries);
  assert.notEqual(emptySaved().panes, emptySaved().panes);
});

test("snapshotFromScan returns null for an incomplete, wrong-version or profile-less scan, and for a profile with no local value", () => {
  const lines = [...profile(), M(P(1), TB(1), "5"), "D\t2\ttoo-large"];
  assert.notEqual(snap(scanOf(lines)), null, "control");
  assert.equal(snap(scanOf(lines, { end: false })), null, "incomplete");
  assert.equal(snap(scanOf(lines, { version: "5" })), null, "wrong version");
  assert.equal(snap(scanOf([...lines, "garbage"])), null, "unknown lines");
  assert.equal(snap(scanOf([...lines, "X\tps"])), null, "errors");
  assert.equal(snap(scanOf(lines), null), null, "no profile");
  assert.equal(snapshotFromScan(scanOf(lines), undefined, COMMANDS), null, "no profile (undefined)");
  assert.equal(snap(scanOf(lines), "7"), null, "a profile that the scan does not have");
  assert.equal(snap(scanOf(lines), "2"), null, "a profile that is not ok");
  const noLocal = scanOf(lines);
  noLocal.profiles.get("1").local = null;
  assert.equal(snap(noLocal), null, "an ok profile with no local value");
  // A profile with no terminal pane: a changed or half-written Muxy file must not read as "every tab was closed".
  assert.equal(snap(scanOf(profile())), null, "an ok profile with no pane");
  assert.notEqual(snap(scanOf([...profile(), M(P(1), TB(1), "-")])), null, "control: one pane");
});

test("the slot index counts only the tab's terminal panes, in saved order", () => {
  const scan = scanOf([
    ...profile(), M(P(1), TB(1), "1"), M(P(2), TB(2), "3"), M(P(3), TB(1), "2"), M(P(4), TB(1), "-"),
    ...profile("2"), M(P(5), TB(3), "9", LOCAL, "2"),
    F("1", "busy"), F("2", "idle"), F("9", "busy"),
  ]);
  const one = snap(scan, "1");
  assert.equal(one.local, LOCAL);
  assert.deepEqual([...one.tabs], [TB(1), TB(2)]);
  assert.deepEqual([...one.slots], [
    [key(TB(1), 0), { paneId: P(1), session: "1", busy: true }],
    [key(TB(2), 0), { paneId: P(2), session: "3", busy: null }],
    [key(TB(1), 1), { paneId: P(3), session: "2", busy: false }],
    [key(TB(1), 2), { paneId: P(4), session: null, busy: null }],
  ]);
  // No agent anywhere. "none" needs a live terminal (an F record for the session). A pane with no F record or no session is "uncertain".
  assert.deepEqual([...one.agents], [
    [key(TB(1), 0), "none"], [key(TB(2), 0), "uncertain"], [key(TB(1), 1), "none"], [key(TB(1), 2), "uncertain"],
  ]);
  const two = snap(scan, "2");
  assert.deepEqual([...two.tabs], [TB(3)]);
  assert.deepEqual([...two.slots], [[key(TB(3), 0), { paneId: P(5), session: "9", busy: true }]]);
});

test("a running agent is saved with its ID, source, same-folder flag and config folder", () => {
  const snapshot = snap(before());
  assert.deepEqual(snapshot.agents.get(key(TB(1), 0)), {
    paneId: P(1), session: "5", server: LOCAL, kind: "claude", conversationId: U1, idSource: SOURCES.sessionFile, sameFolder: "yes", configFolder: "~/.claude",
  });
  assert.deepEqual(snapshot.agents.get(key(TB(1), 1)), {
    paneId: P(2), session: "6", server: LOCAL, kind: "codex", conversationId: U2, idSource: SOURCES.lockFile, sameFolder: "no", configFolder: "~/.codex",
  });
  assert.equal(snapshot.agents.get(key(TB(2), 0)), "none");
  assert.deepEqual(started().entries, [
    entry(),
    entry({ index: 1, paneId: P(2), session: "6", kind: "codex", conversationId: U2, idSource: SOURCES.lockFile, sameFolder: "no", configFolder: "~/.codex" }),
  ]);
});

test("the config folder is the row of the commands list, or null", () => {
  const folders = (commands, lines) => {
    const agents = snap(world([[P(1), TB(1), "5"], [P(2), TB(1), "6"]], lines), "1", commands).agents;
    return [agents.get(key(TB(1), 0)).configFolder, agents.get(key(TB(1), 1)).configFolder];
  };
  const both = [...claude(10, "5", U1, { row: 1 }), ...codex(20, "6", U2, { row: 0 })];
  assert.deepEqual(folders(COMMANDS, both), ["~/.codex", "~/.claude"]);
  const custom = [{ folder: "/opt/one", command: "one {id}" }, { folder: "/opt/two", command: "two {id}" }];
  assert.deepEqual(folders(custom, both), ["/opt/two", "/opt/one"]);
  assert.deepEqual(folders([COMMANDS[0]], both), [null, "~/.claude"], "a row that is not in the list");
  assert.deepEqual(folders([], both), [null, null]);
  assert.deepEqual(folders(COMMANDS, [...claude(10, "5", U1, { row: null }), ...codex(20, "6", U2, { row: null })]), [null, null], "a K of - is no row");
});

test("the values of the agent that gave the ID are saved, not those of its wrapper", () => {
  // Process 10 is the wrapper (no session file), 11 is the screen program below it that has the file.
  const lines = [
    `A\tclaude\t10\t-\t5\t${LOCAL}\tscreen\t-`, `A\tclaude\t11\t10\t5\t${LOCAL}\tscreen\t-`, "S\t10\tmissing", `S\t11\tok\t${U1}`,
    "G\t5\tclaude", "K\t10\t1", "K\t11\t0", "P\t10\tno", "P\t11\tyes",
  ];
  const agent = snap(world([[P(1), TB(1), "5"]], lines)).agents.get(key(TB(1), 0));
  assert.deepEqual([agent.conversationId, agent.sameFolder, agent.configFolder], [U1, "yes", "~/.claude"]);
  // An agent without a P record has no flag.
  const bare = world([[P(1), TB(1), "5"]], [`A\tclaude\t10\t-\t5\t${LOCAL}\tscreen\t-`, `S\t10\tok\t${U1}`, "G\t5\tclaude"]);
  const none = snap(bare).agents.get(key(TB(1), 0));
  assert.deepEqual([none.sameFolder, none.configFolder], [null, null]);
});

test("an ID from a command line is saved with its own source", () => {
  const lines = [`A\tcodex\t20\t-\t6\t${LOCAL}\tscreen\t${U3}`, "L\t20\tnone", "G\t6\tcodex", "K\t20\t1", "P\t20\tunknown"];
  const agent = snap(world([[P(2), TB(1), "6"]], lines)).agents.get(key(TB(1), 0));
  assert.deepEqual([agent.conversationId, agent.idSource, agent.sameFolder], [U3, SOURCES.launch, "unknown"]);
  assert.deepEqual(updateSaved(emptySaved(), snap(world([[P(2), TB(1), "6"]], lines)), NOW1).entries[0].idSource, SOURCES.launch);
});

test("after a restart (new pane ID in the same slot, no agent) the entry becomes offered", () => {
  const saved = started();
  const restarted = updateSaved(saved, snap(after()), NOW2);
  assert.deepEqual(restarted.entries, [
    { ...saved.entries[0], state: "offered", renewedPaneId: P(11) },
    { ...saved.entries[1], state: "offered", renewedPaneId: P(12) },
  ]);
  // The save-time pane ID and the time stay, so the page can say when it was saved.
  assert.deepEqual(restarted.entries.map((e) => [e.paneId, e.lastSeen]), [[P(1), NOW1], [P(2), NOW1]]);
  assert.deepEqual(restarted.panes, seen([P(11), TB(1), 0], [P(12), TB(1), 1], [P(13), TB(2), 0]), "the known panes are the new ones, each with its slot");
  // Scans that run after the restart, when no agent runs, never wipe the list.
  let latest = restarted;
  for (let round = 0; round < 3; round += 1) latest = updateSaved(latest, snap(after()), NOW2 + round);
  assert.deepEqual(latest, restarted);
});

test("an agent that ended in its own pane is dropped", () => {
  const ended = world([[P(1), TB(1), "5"], [P(2), TB(1), "6"], [P(3), TB(2), "7"]], [...codex(20, "6", U2), F("5", "idle"), F("6", "busy"), F("7", "idle")]);
  const result = updateSaved(started(), snap(ended), NOW2);
  assert.deepEqual(result.entries.map((e) => [e.index, e.kind, e.lastSeen]), [[1, "codex", NOW2]], "only the agent that still runs is kept, and it is seen now");
  // The agent is gone from the same pane, whether the live terminal is idle or busy.
  for (const lines of [[F("5", "idle")], [F("5", "busy")]]) {
    assert.deepEqual(updateSaved(savedOf(entry()), snap(world([[P(1), TB(1), "5"]], lines)), NOW2).entries, [], lines.join());
  }
});

test("an uncertain slot leaves the entry unchanged", () => {
  const busy = F("15", "busy");
  const claudeAt = (pid, extra = []) => [`A\tclaude\t${pid}\t-\t15\t${LOCAL}\tscreen\t-`, ...extra];
  const lone = (lines) => world([[P(11), TB(1), "15"]], [busy, ...lines]);
  const scenarios = {
    "more than one agent": () =>
      lone([...claudeAt(30, [`S\t30\tok\t${U1}`]), `A\tcodex\t31\t-\t15\t${LOCAL}\tscreen\t-`, `L\t31\tok\t${U2}`, "G\t15\tclaude"]),
    "Muxy cannot be asked": () => lone([...claudeAt(30, [`S\t30\tok\t${U1}`, "G\t15\tunknown"])]),
    "Muxy does not confirm the agent": () => lone([...claudeAt(30, [`S\t30\tok\t${U1}`, "G\t15\tother"])]),
    "the Muxy values conflict": () => lone([...claudeAt(30, [`S\t30\tok\t${U1}`, "G\t15\tclaude", "W\t30"])]),
    "the agent changed during the scan": () => lone([...claudeAt(30, [`S\t30\tok\t${U1}`, "G\t15\tclaude", "R\t30"])]),
    "a Claude agent without a session file": () => lone([...claudeAt(30, ["S\t30\tmissing", "G\t15\tclaude"])]),
    "a Codex agent without an ID": () => lone([`A\tcodex\t30\t-\t15\t${LOCAL}\tscreen\t-`, "L\t30\tnone", "G\t15\tcodex"]),
    "the pane has no session yet": () => world([[P(11), TB(1), "-"]], []),
    "the pane has no live terminal": () => world([[P(11), TB(1), "15"]], []),
    "the pane is on another computer": () => world([[P(11), TB(1), "15", REMOTE]], [busy]),
    "this computer is not known": () => scanOf([...profile("1", "-"), M(P(11), TB(1), "15"), busy]),
    "an agent with no ID and no note": () => {
      const scan = lone([...claudeAt(30, ["G\t15\tclaude"])]);
      scan.sessionFiles.set(30, { status: "ok", id: null });
      return scan;
    },
  };
  const variants = {
    "a running entry in the old pane": entry(),
    "an offered entry in a busy renewed pane": offered(),
    "an offered entry whose renewed pane was replaced": offered({ renewedPaneId: P(10) }),
  };
  for (const [name, build] of Object.entries(scenarios)) {
    const snapshot = snap(build());
    assert.equal(snapshot.agents.get(key(TB(1), 0)), "uncertain", name);
    for (const [variant, value] of Object.entries(variants)) {
      const saved = savedOf(value);
      // The pane of an uncertain slot is recorded all the same, with the slot where it is first seen.
      assert.deepEqual(updateSaved(saved, snapshot, NOW2), unchanged(saved, seen([P(11), TB(1), 0])), `${name}: ${variant}`);
      // A pane that the list knows keeps the slot where it was first seen. A pane that is not in the snapshot is pruned.
      const known = withPanes(saved, seen([P(11), TB(1), 3], [P(99), TB(1), 0]));
      assert.deepEqual(updateSaved(known, snapshot, NOW2), unchanged(saved, seen([P(11), TB(1), 3])), `${name}: ${variant}, known panes`);
    }
  }
});

test("a closed tab or a missing slot drops the entry", () => {
  // Tab 1 keeps one pane, with a running agent. Tab 3 is gone. Slot 1 of tab 1 is gone. Tab 2 is there.
  const scan = world([[P(1), TB(1), "5"], [P(3), TB(2), "7"]], [...claude(10, "5", U1), F("5", "busy"), F("7", "idle")]);
  const saved = savedOf(
    entry(),
    entry({ index: 1, paneId: P(2), session: "6", kind: "codex", conversationId: U2 }),
    entry({ tabId: TB(3), paneId: P(4), session: "8", conversationId: U3 }),
    offered({ tabId: TB(3), index: 1, paneId: P(5), session: "9" }),
    offered({ tabId: TB(1), index: 3, paneId: P(6), session: "9" }),
  );
  const result = updateSaved(saved, snap(scan), NOW2);
  assert.deepEqual(result.entries.map((e) => [e.tabId, e.index, e.state]), [[TB(1), 0, "running"]]);
  // A tab that the snapshot does not list ends its entries, even when a slot of that tab is there.
  const handmade = { local: LOCAL, tabs: new Set(), slots: new Map([[key(TB(1), 0), { paneId: P(1), session: "5", busy: false }]]), agents: new Map([[key(TB(1), 0), "none"]]) };
  assert.deepEqual(updateSaved(savedOf(offered({ renewedPaneId: P(1) })), handmade, NOW2).entries, []);
  // Only the agent of slot 0 is on the list: the entry of slot 4 is gone and nothing replaces it.
  assert.deepEqual(updateSaved(savedOf(entry({ index: 4 })), snap(scan), NOW2).entries.map((e) => e.index), [0]);
});

test("an offered entry is dropped when its renewed pane gets busy, and kept while idle", () => {
  const saved = savedOf(offered());
  const at = (state) => updateSaved(saved, snap(world([[P(11), TB(1), "15"]], state === null ? [] : [F("15", state)])), NOW2);
  assert.deepEqual(at("busy").entries, [], "busy");
  assert.deepEqual(at("idle").entries, saved.entries, "idle: the entry stays offered, unchanged");
  assert.deepEqual(at(null).entries, saved.entries, "no answer about the terminal: kept");
  // It stays through any number of idle scans, and a later busy scan drops it.
  let latest = saved;
  for (let round = 0; round < 3; round += 1) latest = updateSaved(latest, snap(world([[P(11), TB(1), "15"]], [F("15", "idle")])), NOW2 + round);
  assert.deepEqual(latest.entries, saved.entries);
  assert.deepEqual(updateSaved(latest, snap(world([[P(11), TB(1), "15"]], [F("15", "busy")])), NOW2).entries, []);
});

test("an offered entry is dropped at the next restart (renewed pane ID replaced again)", () => {
  const saved = savedOf(offered());
  // Another pane ID in the slot ends the offer, whether that pane is idle or busy.
  for (const lines of [[F("25", "idle")], [F("25", "busy")]]) {
    const result = updateSaved(saved, snap(world([[P(21), TB(1), "25"]], lines)), NOW2);
    assert.deepEqual(result.entries, [], `terminal: ${lines.join()}`);
  }
  // The pane has no live terminal yet, so the scan cannot tell: the entry waits for the next scan, which has the answer.
  const waiting = updateSaved(saved, snap(world([[P(21), TB(1), "25"]], [])), NOW2);
  assert.deepEqual(waiting.entries, saved.entries);
  assert.deepEqual(updateSaved(waiting, snap(world([[P(21), TB(1), "25"]], [F("25", "idle")])), NOW2).entries, []);
  // The whole chain: saved running, restarted once (offered), restarted again (dropped).
  const once = updateSaved(started(), snap(after()), NOW2);
  assert.equal(once.entries.length, 2);
  const again = world([[P(21), TB(1), "25"], [P(22), TB(1), "26"], [P(23), TB(2), "27"]], [F("25", "idle"), F("26", "idle"), F("27", "idle")]);
  assert.deepEqual(updateSaved(once, snap(again), NOW2 + 1).entries, []);
});

test("the agent coming back in the slot makes the entry running again", () => {
  const back = (id, pid = 30) => world([[P(11), TB(1), "15"]], [...claude(pid, "15", id), F("15", "busy")]);
  const result = updateSaved(savedOf(offered()), snap(back(U1)), NOW2);
  assert.deepEqual(result.entries, [entry({ paneId: P(11), session: "15", lastSeen: NOW2 })]);
  // The same slot with a different conversation overwrites the entry, whatever its state was.
  for (const prior of [entry(), offered()]) {
    const other = updateSaved(savedOf(prior), snap(back(U3)), NOW2);
    assert.deepEqual(other.entries, [entry({ paneId: P(11), session: "15", conversationId: U3, lastSeen: NOW2 })]);
  }
  // The same pane, the same conversation: only the time moves.
  const same = updateSaved(savedOf(entry()), snap(world([[P(1), TB(1), "5"]], [...claude(10, "5", U1), F("5", "busy")])), NOW2);
  assert.deepEqual(same.entries, [entry({ lastSeen: NOW2 })]);
});

test("a slot with no live terminal is uncertain, so a restart in progress does not wipe the list", () => {
  // Between the restart and the renewal of the panes, the scan lists the old panes. Their sessions have no process,
  // so there is no F record, and "no agent" there only means that the terminal is gone.
  const saved = started();
  const panes = [[P(1), TB(1), "5"], [P(2), TB(1), "6"], [P(3), TB(2), "7"]];
  const dead = snap(world(panes, []));
  assert.deepEqual([...dead.agents.values()], ["uncertain", "uncertain", "uncertain"]);
  assert.deepEqual(updateSaved(saved, dead, NOW2).entries, saved.entries, "a running entry, the same pane, no agent, no F record: it stays running");
  // The same scan with a live terminal in each pane means that the agents ended.
  const live = snap(world(panes, [F("5", "idle"), F("6", "idle"), F("7", "idle")]));
  assert.deepEqual([...live.agents.values()], ["none", "none", "none"]);
  assert.deepEqual(updateSaved(saved, live, NOW2).entries, []);
  // The entry of one pane is judged by the terminal of that pane only.
  const mixed = snap(world(panes, [F("5", "idle")]));
  assert.deepEqual(updateSaved(saved, mixed, NOW2).entries.map((e) => e.index), [1]);
  // After the dead scans, the renewal comes, and the entries are offered.
  const waited = updateSaved(updateSaved(saved, dead, NOW2), dead, NOW2 + 1);
  assert.deepEqual(waited.entries, saved.entries);
  assert.deepEqual(updateSaved(waited, snap(after()), NOW2 + 2).entries.map((e) => [e.state, e.renewedPaneId]), [["offered", P(11)], ["offered", P(12)]]);
  // An offered entry waits too, when its renewed pane has no live terminal.
  const offeredList = savedOf(offered());
  assert.deepEqual(updateSaved(offeredList, snap(world([[P(11), TB(1), "15"]], [])), NOW2).entries, offeredList.entries);
});

test("an entry whose conversation runs in another slot is dropped, not offered", () => {
  // Pane 0 of the tab was closed, and the Codex conversation of pane 1 runs now in pane 7, in slot 0, for example resumed there by hand.
  // A new shell is in slot 1. The entry's own pane is gone and the pane IDs are not known to the list, so only this rule can drop the
  // entry of slot 1.
  const saved = savedOf(entry(), entry({ index: 1, paneId: P(2), session: "6", kind: "codex", conversationId: U2, idSource: SOURCES.lockFile }));
  const shifted = (id) => world([[P(7), TB(1), "6"], [P(5), TB(1), "8"]], [...codex(20, "6", id), F("6", "busy"), F("8", "idle")]);
  const result = updateSaved(saved, snap(shifted(U2)), NOW2);
  assert.deepEqual(result.entries.map((e) => [e.index, e.paneId, e.conversationId, e.state]), [[0, P(7), U2, "running"]]);
  // Control: the agent in slot 0 has another conversation, so the entry of slot 1 is a renewal and is offered.
  const other = updateSaved(saved, snap(shifted(U3)), NOW2);
  assert.deepEqual(other.entries.map((e) => [e.index, e.conversationId, e.state, e.renewedPaneId]), [[0, U3, "running", null], [1, U2, "offered", P(5)]]);
  // When the pane in slot 0 is the entry's own pane, which shifted there, the entry is dropped whichever conversation runs in it.
  const ownPane = (id) => world([[P(2), TB(1), "6"], [P(5), TB(1), "8"]], [...codex(20, "6", id), F("6", "busy"), F("8", "idle")]);
  for (const id of [U2, U3]) {
    assert.deepEqual(updateSaved(saved, snap(ownPane(id)), NOW2).entries.map((e) => [e.index, e.paneId, e.conversationId, e.state]), [[0, P(2), id, "running"]], id);
  }
  // The entry of a slot that the scan cannot judge goes too, and so does an offered entry.
  const blind = world([[P(7), TB(1), "6"], [P(5), TB(1), "8"]], [...codex(20, "6", U2), F("6", "busy")]);
  assert.equal(snap(blind).agents.get(key(TB(1), 1)), "uncertain");
  assert.deepEqual(updateSaved(saved, snap(blind), NOW2).entries.map((e) => e.index), [0]);
  const waiting = savedOf(entry(), offered({ index: 1, paneId: P(2), session: "6", kind: "codex", conversationId: U2, renewedPaneId: P(5) }));
  assert.deepEqual(updateSaved(waiting, snap(shifted(U2)), NOW2).entries.map((e) => [e.index, e.state]), [[0, "running"]]);
});

test("closing pane 0 of a tab, so that the agent of pane 1 shifts into slot 0, offers nothing", () => {
  // Three panes: a Claude agent, a Codex agent and a shell. The Claude pane is closed.
  const lines = (...more) => [...codex(20, "6", U2), F("5", "busy"), F("6", "busy"), F("7", "idle"), ...more];
  const first = world([[P(1), TB(1), "5"], [P(2), TB(1), "6"], [P(3), TB(1), "7"]], [...claude(10, "5", U1), ...lines()]);
  const saved = updateSaved(emptySaved(), snap(first), NOW1);
  assert.deepEqual(saved.entries.map((e) => [e.index, e.conversationId]), [[0, U1], [1, U2]]);
  const closed = world([[P(2), TB(1), "6"], [P(3), TB(1), "7"]], lines());
  const result = updateSaved(saved, snap(closed), NOW2);
  assert.deepEqual(result.entries.map((e) => [e.index, e.paneId, e.conversationId, e.state]), [[0, P(2), U2, "running"]]);
});

test("a pane that was first seen in another slot is a shifted or moved pane, not a renewal", () => {
  // The pane of slot 0 held an agent that the owner closed. The shell that was in slot 1 shifted into slot 0.
  const first = world([[P(1), TB(1), "5"], [P(2), TB(1), "6"]], [...claude(10, "5", U1), F("5", "busy"), F("6", "idle")]);
  const saved = updateSaved(emptySaved(), snap(first), NOW1);
  assert.deepEqual(saved.panes, seen([P(1), TB(1), 0], [P(2), TB(1), 1]));
  const shifted = world([[P(2), TB(1), "6"]], [F("6", "idle")]);
  const dropped = updateSaved(saved, snap(shifted), NOW2);
  assert.deepEqual(dropped.entries, [], "the shell is idle and has no agent, and it is not a renewed pane");
  assert.deepEqual(dropped.panes, seen([P(2), TB(1), 1]), "the shell keeps the slot where it was first seen");
  // A pane ID that no scan saw before is a renewal.
  const renewed = world([[P(11), TB(1), "15"]], [F("15", "idle")]);
  assert.deepEqual(updateSaved(saved, snap(renewed), NOW2).entries.map((e) => [e.state, e.renewedPaneId]), [["offered", P(11)]]);
  // Hand-made maps. The pane P(7) is in slot 0 of tab 1 now.
  const entryOf = savedOf(entry());
  const slot = snap(world([[P(7), TB(1), "9"]], [F("9", "idle")]));
  const states = (panes) => updateSaved(withPanes(entryOf, panes), slot, NOW2).entries.map((e) => e.state);
  assert.deepEqual(states(seen([P(1), TB(1), 0], [P(7), TB(1), 1])), [], "first seen in slot 1 of the same tab");
  assert.deepEqual(states(seen([P(7), TB(2), 0])), [], "first seen in another tab: a pane that moved");
  assert.deepEqual(states(seen([P(7), TB(1), 0])), ["offered"], "first seen in this slot: it is the renewal, not shifted");
  assert.deepEqual(states(seen([P(1), TB(1), 0])), ["offered"], "a pane that is not in the map");
  assert.deepEqual(states({}), ["offered"], "an empty map");
});

test("a split pane that no live scan saw still counts as seen, so closing the agent's pane offers nothing", () => {
  const agentOnly = world([[P(1), TB(1), "5"]], [...claude(10, "5", U1), F("5", "busy")]);
  const saved = updateSaved(emptySaved(), snap(agentOnly), NOW1);
  // The shell that closes over the slot afterwards: the pane is live and has no agent.
  const closed = (session) => snap(world([[P(2), TB(1), session]], [F(session, "idle")]));
  // Control: when no scan saw the new pane, it looks like a renewal.
  assert.deepEqual(updateSaved(saved, closed("6"), NOW2).entries.map((e) => e.state), ["offered"]);
  // A split makes the pane 2 in slot 1. The scan of that moment sees it with no session, or with no live terminal.
  for (const split of [world([[P(1), TB(1), "5"], [P(2), TB(1), "-"]], [...claude(10, "5", U1), F("5", "busy")]), world([[P(1), TB(1), "5"], [P(2), TB(1), "6"]], [...claude(10, "5", U1), F("5", "busy")])]) {
    const snapshot = snap(split);
    assert.equal(snapshot.agents.get(key(TB(1), 1)), "uncertain");
    const afterSplit = updateSaved(saved, snapshot, NOW2);
    assert.deepEqual(afterSplit.entries.map((e) => [e.index, e.state]), [[0, "running"]]);
    assert.deepEqual(afterSplit.panes, seen([P(1), TB(1), 0], [P(2), TB(1), 1]), "the uncertain pane is recorded too");
    // The owner closes pane 1, and pane 2 shifts into slot 0, live and with no agent.
    assert.deepEqual(updateSaved(afterSplit, closed("6"), NOW2 + 1).entries, []);
  }
});

test("a pane whose agent is uncertain for its whole life still counts as seen when it shifts", () => {
  const unknownCodex = [`A\tcodex\t20\t-\t6\t${LOCAL}\tscreen\t-`, "L\t20\tnone", "G\t6\tcodex", F("6", "busy")];
  const first = world([[P(1), TB(1), "5"], [P(2), TB(1), "6"]], [...claude(10, "5", U1), F("5", "busy"), ...unknownCodex]);
  const saved = updateSaved(emptySaved(), snap(first), NOW1);
  assert.deepEqual(saved.entries.map((e) => [e.index, e.conversationId]), [[0, U1]]);
  assert.deepEqual(saved.panes, seen([P(1), TB(1), 0], [P(2), TB(1), 1]), "the Codex pane is recorded although its agent is uncertain");
  // The owner closes pane 1. The Codex pane shifts into slot 0 and is still uncertain: the entry waits.
  const closed = updateSaved(saved, snap(world([[P(2), TB(1), "6"]], unknownCodex)), NOW2);
  assert.deepEqual(closed.entries, saved.entries);
  assert.deepEqual(closed.panes, seen([P(2), TB(1), 1]));
  // Codex quits in that pane. The pane was first seen in slot 1, so this is not a renewal.
  assert.deepEqual(updateSaved(closed, snap(world([[P(2), TB(1), "6"]], [F("6", "idle")])), NOW2 + 1).entries, []);
});

test("a restart whose first scan sees the renewed pane before its terminal is live still ends with an offer", () => {
  const saved = started();
  const panes = [[P(11), TB(1), "15"], [P(12), TB(1), "16"], [P(13), TB(2), "17"]];
  const live = [F("15", "idle"), F("16", "idle"), F("17", "idle")];
  // Scan 1: the panes are renewed, their terminals are not live yet. The entries wait, and the new panes are recorded with their slots.
  const first = updateSaved(saved, snap(world(panes, [])), NOW2);
  assert.deepEqual(first.entries, saved.entries);
  assert.deepEqual(first.panes, seen([P(11), TB(1), 0], [P(12), TB(1), 1], [P(13), TB(2), 0]));
  // Scan 2: the terminals are live and have no agent. Each pane was first seen in the slot that it is in, so this is the renewal.
  const second = updateSaved(first, snap(world(panes, live)), NOW2 + 1);
  assert.deepEqual(second.entries.map((e) => [e.index, e.paneId, e.state, e.renewedPaneId]), [[0, P(1), "offered", P(11)], [1, P(2), "offered", P(12)]]);
  assert.deepEqual(second.panes, first.panes);
  // Scan 3 keeps them.
  assert.deepEqual(updateSaved(second, snap(world(panes, live)), NOW2 + 2).entries, second.entries);
});

test("a renewed pane that is closed before its first live scan drops both entries", () => {
  const saved = started();
  const first = updateSaved(saved, snap(world([[P(11), TB(1), "15"], [P(12), TB(1), "16"], [P(13), TB(2), "17"]], [])), NOW2);
  assert.deepEqual(first.entries, saved.entries);
  // The owner closes the renewed pane of slot 0. The renewed pane of slot 1 shifts into slot 0 and is live now.
  const second = world([[P(12), TB(1), "16"], [P(13), TB(2), "17"]], [F("16", "idle"), F("17", "idle")]);
  assert.deepEqual(updateSaved(first, snap(second), NOW2 + 1).entries, [], "slot 0: a pane first seen in slot 1. slot 1: no pane");
});

test("the known panes record every pane of the snapshot, in any state, with the slot where it was first seen", () => {
  const saved = withPanes(savedOf(entry()), seen([P(1), TB(1), 0], [P(12), TB(1), 7], [P(40), TB(1), 5]));
  // P(11) has no session, P(12) has no live terminal, P(13) has no agent for sure.
  const mixed = snap(world([[P(11), TB(1), "-"], [P(12), TB(1), "16"], [P(13), TB(2), "17"]], [F("17", "idle")]));
  assert.deepEqual([...mixed.agents.values()], ["uncertain", "uncertain", "none"]);
  // P(12) keeps the slot of its first sighting. P(1) and P(40) are not in the snapshot: they are pruned.
  assert.deepEqual(updateSaved(saved, mixed, NOW2).panes, seen([P(11), TB(1), 0], [P(12), TB(1), 7], [P(13), TB(2), 0]));
  assert.deepEqual(updateSaved(savedOf(), mixed, NOW2).panes, seen([P(11), TB(1), 0], [P(12), TB(1), 1], [P(13), TB(2), 0]));
  assert.deepEqual(updateSaved(saved, snap(before()), NOW2).panes, seen([P(1), TB(1), 0], [P(2), TB(1), 1], [P(3), TB(2), 0]), "an agent counts too");
  // The rules read the map as it was before this snapshot: P(12) is new to the list, so its slot is a renewal.
  const renewal = updateSaved(withPanes(savedOf(entry({ paneId: P(5) })), seen([P(1), TB(1), 0])), snap(world([[P(12), TB(1), "16"]], [F("16", "idle")])), NOW2);
  assert.deepEqual(renewal.entries.map((e) => [e.state, e.renewedPaneId]), [["offered", P(12)]]);
  assert.deepEqual(renewal.panes, seen([P(12), TB(1), 0]));
  // The list stays valid for storage: no more known panes than readSaved accepts.
  const slots = new Map();
  const agents = new Map();
  for (let i = 0; i < 4100; i += 1) {
    slots.set(key(TB(1), i), { paneId: i.toString(16).padStart(32, "0"), session: "5", busy: false });
    agents.set(key(TB(1), i), "none");
  }
  const big = updateSaved(emptySaved(), { local: LOCAL, tabs: new Set([TB(1)]), slots, agents }, NOW2);
  assert.equal(Object.keys(big.panes).length, 4096);
  assert.deepEqual(readSaved(JSON.parse(JSON.stringify(big))), big);
});

test("a new agent adds an entry after the saved ones, and an overwritten entry keeps its place", () => {
  const scan = world([[P(1), TB(1), "5"], [P(2), TB(1), "6"], [P(3), TB(2), "7"]], [...claude(10, "5", U3), ...codex(20, "6", U2), ...claude(30, "7", U1), F("5", "busy")]);
  const saved = savedOf(entry({ index: 1, paneId: P(2), session: "6", kind: "codex", conversationId: U2 }), entry());
  const result = updateSaved(saved, snap(scan), NOW2);
  assert.deepEqual(result.entries.map((e) => [e.tabId, e.index, e.conversationId]), [[TB(1), 1, U2], [TB(1), 0, U3], [TB(2), 0, U1]]);
  assert.deepEqual([result.profile, result.scriptMark, result.version, result.local], ["1", "0123abcd", 1, null], "the header is kept");
  const owned = updateSaved({ ...saved, local: LOCAL }, snap(scan), NOW2);
  assert.equal(owned.local, LOCAL, "the computer of the list is kept");
  assert.equal(removeEntry(owned, owned.entries[0]).local, LOCAL);
});

test("a split that puts a pane before the agent's pane offers nothing, also while the agent is uncertain", () => {
  const first = world([[P(1), TB(1), "5"]], [...claude(10, "5", U1), F("5", "busy")]);
  const saved = updateSaved(emptySaved(), snap(first), NOW1);
  assert.deepEqual(saved.entries.map((e) => [e.index, e.paneId, e.state]), [[0, P(1), "running"]]);
  // The new pane P(2) is in slot 0 now, live and with no agent. The agent's pane P(1) shifted into slot 1.
  const split = (agentLines) => snap(world([[P(2), TB(1), "6"], [P(1), TB(1), "5"]], [F("6", "idle"), F("5", "busy"), ...agentLines]));
  // Muxy cannot be asked this time, so the agent of slot 1 is uncertain: the entry stays as it is, running in slot 0.
  const uncertain = split([`A\tclaude\t10\t-\t5\t${LOCAL}\tscreen\t-`, `S\t10\tok\t${U1}`, "G\t5\tunknown"]);
  assert.equal(uncertain.agents.get(key(TB(1), 1)), "uncertain");
  const waited = updateSaved(saved, uncertain, NOW2);
  assert.deepEqual(waited.entries, saved.entries, "no offer: the agent's pane is still in the tab");
  assert.deepEqual(offers(waited, uncertain, COMMANDS), []);
  // The next scan sees the agent in slot 1: one running entry there, and nothing in slot 0.
  const seenAgain = updateSaved(waited, split(claude(10, "5", U1).slice(0, 3)), NOW2 + 1);
  assert.deepEqual(seenAgain.entries.map((e) => [e.index, e.paneId, e.conversationId, e.state]), [[1, P(1), U1, "running"]]);
  // The agent's pane in another slot with no agent, or with another conversation: the agent ended there, so the entry goes.
  assert.deepEqual(updateSaved(saved, split([]), NOW2).entries, [], "no agent in the shifted pane");
  const other = updateSaved(saved, split(claude(10, "5", U3).slice(0, 3)), NOW2);
  assert.deepEqual(other.entries.map((e) => [e.index, e.conversationId, e.state]), [[1, U3, "running"]], "another conversation in the shifted pane");
  // Control: a pane that no scan saw in the slot, with the agent's pane gone from the snapshot, is still a renewal.
  const renewed = snap(world([[P(2), TB(1), "6"]], [F("6", "idle")]));
  assert.deepEqual(updateSaved(saved, renewed, NOW2).entries.map((e) => [e.state, e.renewedPaneId]), [["offered", P(2)]]);
});

test("a scan without the lock file keeps the stored lock-file source of the same pane and conversation", () => {
  // A Codex agent started with `codex resume U2`: the lock and the command line give the same ID.
  const codexAgent = (lock) => [
    `A\tcodex\t20\t-\t6\t${LOCAL}\tscreen\t${U2}`, lock, "G\t6\tcodex", "K\t20\t1", "P\t20\tyes", F("6", "busy"),
  ];
  const at = (lock, pane = P(2)) => snap(world([[pane, TB(1), "6"]], codexAgent(lock)));
  const locked = updateSaved(emptySaved(), at(`L\t20\tok\t${U2}`), NOW1);
  assert.equal(locked.entries[0].idSource, SOURCES.lockFile);
  // One scan where lsof gave no answer: the ID comes from the command line now, with the same conversation in the same pane.
  const failed = updateSaved(locked, at("L\t20\tfailed"), NOW2);
  assert.deepEqual(failed.entries, [{ ...locked.entries[0], lastSeen: NOW2 }], "the lock-file source stays; only the time moves");
  // Then a restart: the offer can still be resumed.
  const restarted = snap(world([[P(12), TB(1), "16"]], [F("16", "idle")]));
  const list = offers(updateSaved(failed, restarted, NOW2 + 1), restarted, COMMANDS);
  assert.deepEqual(list.map((offer) => [offer.resumable, offer.command]), [[true, `codex resume ${U2}`]]);
  // Only the same pane and the same conversation keep it.
  assert.equal(updateSaved(locked, at("L\t20\tfailed", P(5)), NOW2).entries[0].idSource, SOURCES.launch, "another pane");
  const otherId = snap(world([[P(2), TB(1), "6"]], [`A\tcodex\t20\t-\t6\t${LOCAL}\tscreen\t${U3}`, "L\t20\tfailed", "G\t6\tcodex", F("6", "busy")]));
  assert.deepEqual(updateSaved(locked, otherId, NOW2).entries.map((e) => [e.conversationId, e.idSource]), [[U3, SOURCES.launch]], "another conversation");
  // A resumable source replaces another one, and a stored command-line source is replaced by a lock-file source.
  const fromLaunch = updateSaved(emptySaved(), at("L\t20\tfailed"), NOW1);
  assert.equal(fromLaunch.entries[0].idSource, SOURCES.launch);
  assert.equal(updateSaved(fromLaunch, at(`L\t20\tok\t${U2}`), NOW2).entries[0].idSource, SOURCES.lockFile);
  const fromSession = savedOf(entry({ paneId: P(2), session: "6", kind: "codex", conversationId: U2, idSource: SOURCES.sessionFile }));
  assert.equal(updateSaved(fromSession, at(`L\t20\tok\t${U2}`), NOW2).entries[0].idSource, SOURCES.lockFile);
});

// The snapshot of one Codex agent (process 20, session 6) in the pane of slot TB(1)/0. `lock` is the rest of its L record, and `launch` is
// the ID on its command line, or "-" for none.
const codexAt = (lock, launch = "-", pane = P(2)) =>
  snap(world([[pane, TB(1), "6"]], [
    `A\tcodex\t20\t-\t6\t${LOCAL}\tscreen\t${launch}`, `L\t20\t${lock}`, "G\t6\tcodex", "K\t20\t1", "P\t20\tyes", F("6", "busy"),
  ]));
const renewedSlot = () => snap(world([[P(12), TB(1), "16"]], [F("16", "idle")]));

test("a Codex agent that holds two conversation locks ends its saved entry, so a restart offers nothing", () => {
  // After /new or /resume inside Codex, the agent holds the lock of the conversation that it left next to the new one: `L many`.
  // The command line has no ID, so the scan has no ID at all, and the old entry must not stay.
  const running = updateSaved(emptySaved(), codexAt(`ok\t${U2}`), NOW1);
  assert.deepEqual(running.entries.map((e) => [e.conversationId, e.idSource, e.state]), [[U2, SOURCES.lockFile, "running"]]);
  const two = codexAt("many");
  assert.equal(two.agents.get(key(TB(1), 0)), "none");
  const ended = updateSaved(running, two, NOW2);
  assert.deepEqual(ended.entries, []);
  // A restart in that time: the pane is renewed and its terminal is idle. There is nothing to offer.
  const restarted = renewedSlot();
  const later = updateSaved(ended, restarted, NOW2 + 1);
  assert.deepEqual(later.entries, []);
  assert.deepEqual(offers(later, restarted, COMMANDS), []);
  // Control: the entry stays for every other reason that the scan has no lock ID. Only `many` ends it.
  for (const status of ["none", "unknown-home", "failed"]) {
    assert.deepEqual(updateSaved(running, codexAt(status), NOW2).entries, running.entries, status);
  }
});

test("a Codex agent that holds two conversation locks ends its saved entry also when its command line has the saved ID (codex resume)", () => {
  // `codex resume U2`: the command line gives U2 when the lock does not, and it would keep the stored lock-file source of the same pane.
  const locked = updateSaved(emptySaved(), codexAt(`ok\t${U2}`, U2), NOW1);
  assert.deepEqual(locked.entries.map((e) => [e.conversationId, e.idSource]), [[U2, SOURCES.lockFile]]);
  const two = codexAt("many", U2);
  assert.equal(two.agents.get(key(TB(1), 0)), "none");
  assert.deepEqual(updateSaved(locked, two, NOW2).entries, []);
  // Control: when lsof gave no answer, the stored lock-file source stays (the Ruling 10 test).
  assert.deepEqual(updateSaved(locked, codexAt("failed", U2), NOW2).entries.map((e) => [e.conversationId, e.idSource]), [[U2, SOURCES.lockFile]]);
  // The process that holds the locks can be a child of the process that has the command-line ID.
  const child = snap(world([[P(2), TB(1), "6"]], [
    `A\tcodex\t20\t-\t6\t${LOCAL}\tscreen\t${U2}`, `A\tcodex\t21\t20\t6\t${LOCAL}\tscreen\t-`, "L\t20\tnone", "L\t21\tmany", "G\t6\tcodex", F("6", "busy"),
  ]));
  assert.equal(child.agents.get(key(TB(1), 0)), "none");
  assert.deepEqual(updateSaved(locked, child, NOW2).entries, []);
});

test("after the old lock goes, the new conversation is saved", () => {
  const running = updateSaved(emptySaved(), codexAt(`ok\t${U2}`), NOW1);
  const ended = updateSaved(running, codexAt("many"), NOW2);
  assert.deepEqual(ended.entries, []);
  // The old lock is gone: the agent holds the one lock of the new conversation.
  const saved = updateSaved(ended, codexAt(`ok\t${U3}`), NOW2 + 1);
  assert.deepEqual(saved.entries.map((e) => [e.index, e.paneId, e.conversationId, e.idSource, e.state]), [[0, P(2), U3, SOURCES.lockFile, "running"]]);
  // A restart now offers the new conversation.
  const restarted = renewedSlot();
  const list = offers(updateSaved(saved, restarted, NOW2 + 2), restarted, COMMANDS);
  assert.deepEqual(list.map((offer) => [offer.resumable, offer.command]), [[true, `codex resume ${U3}`]]);
});

test("a pane with two agents where one Codex holds two locks stays unchanged", () => {
  const saved = savedOf(entry());
  const scan = world([[P(1), TB(1), "5"]], [
    `A\tclaude\t10\t-\t5\t${LOCAL}\tscreen\t-`, `S\t10\tok\t${U1}`, `A\tcodex\t11\t-\t5\t${LOCAL}\tscreen\t-`, "L\t11\tmany", "G\t5\tclaude", F("5", "busy"),
  ]);
  const snapshot = snap(scan);
  assert.equal(snapshot.agents.get(key(TB(1), 0)), "uncertain");
  assert.deepEqual(updateSaved(saved, snapshot, NOW2).entries, saved.entries);
});

test("an offered entry whose renewed pane runs a Codex agent that holds two conversation locks is dropped", () => {
  // After a restart the entry is offered for the renewed pane P(12). The owner resumes the agent by hand, and then /new or /resume inside
  // Codex leaves it with two locks. Before the rule, the slot was uncertain and the entry stayed.
  const offeredList = savedOf(offered({ paneId: P(2), session: "6", kind: "codex", conversationId: U2, idSource: SOURCES.lockFile, sameFolder: "yes", configFolder: "~/.codex", renewedPaneId: P(12) }));
  const renewedCodex = (lock) =>
    snap(world([[P(12), TB(1), "16"]], [`A\tcodex\t30\t-\t16\t${LOCAL}\tscreen\t-`, `L\t30\t${lock}`, "G\t16\tcodex", "K\t30\t1", "P\t30\tyes", F("16", "busy")]));
  const two = renewedCodex("many");
  assert.equal(two.agents.get(key(TB(1), 0)), "none");
  assert.deepEqual(updateSaved(offeredList, two, NOW2).entries, []);
  // Control: when the scan has no lock ID for another reason, the slot is uncertain and the offered entry stays.
  const unknown = renewedCodex("none");
  assert.equal(unknown.agents.get(key(TB(1), 0)), "uncertain");
  assert.deepEqual(updateSaved(offeredList, unknown, NOW2).entries, offeredList.entries);
});

test("flagUnverified marks the entries that changed from running to offered, and only those", () => {
  const before = savedOf(entry(), entry({ index: 1, paneId: P(2), conversationId: U2 }), offered({ tabId: TB(2), conversationId: U3 }));
  const after = savedOf(
    offered(),
    entry({ index: 1, paneId: P(2), conversationId: U2, lastSeen: NOW2 }),
    offered({ tabId: TB(2), conversationId: U3 }),
    offered({ tabId: TB(3), conversationId: U1 }),
  );
  const flagged = flagUnverified(deepFreeze(before), deepFreeze(after));
  assert.deepEqual(flagged.entries.map((e) => e.verified), [false, undefined, undefined, undefined]);
  assert.deepEqual(flagged.entries[0], { ...after.entries[0], verified: false });
  assert.deepEqual({ ...flagged, entries: [] }, { ...after, entries: [] }, "the header is kept");
  // Another conversation in the slot is not the same entry.
  assert.deepEqual(flagUnverified(savedOf(entry({ conversationId: U3 })), savedOf(offered())).entries, [offered()]);
  // The flag stays while the entry stays on offer, and an agent that runs again makes a new entry without it.
  const kept = updateSaved(flagged, snap(world([[P(11), TB(1), "15"]], [F("15", "idle")])), NOW2);
  assert.equal(kept.entries[0].verified, false);
  const back = updateSaved(flagged, snap(world([[P(11), TB(1), "15"]], [...claude(30, "15", U1), F("15", "busy")])), NOW2);
  assert.equal(Object.hasOwn(back.entries[0], "verified"), false);
});

test("updateSaved never mutates its input", () => {
  const saved = deepFreeze(started());
  const snapshot = snap(after([...claude(30, "17", U3), F("15", "idle"), F("16", "busy")]));
  const copy = structuredClone(snapshot);
  const result = updateSaved(saved, snapshot, NOW2);
  assert.deepEqual(snapshot, copy);
  assert.notEqual(result, saved);
  assert.notEqual(result.entries, saved.entries);
  for (const item of result.entries) assert.ok(!saved.entries.includes(item), "no entry object is shared with the input");
  // A frozen list with offered entries, kept unchanged, is copied too.
  const offeredList = deepFreeze(savedOf(offered()));
  const kept = updateSaved(offeredList, snap(world([[P(11), TB(1), "15"]], [F("15", "idle")])), NOW2);
  assert.deepEqual(kept.entries, offeredList.entries);
  assert.notEqual(kept.entries[0], offeredList.entries[0]);
  assert.notEqual(kept.panes, offeredList.panes);
  // The result is plain JSON, so storage keeps it as it is.
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.deepEqual(readSaved(JSON.parse(JSON.stringify(result))), result);
});

test("a scan of another computer's panes leaves the saved list unchanged", () => {
  // The exec of the background script can land on a computer whose Muxy data names another server.
  const saved = savedOf(entry(), offered({ index: 1, paneId: P(2), renewedPaneId: P(12) }));
  const remote = world([[P(11), TB(1), "15", REMOTE], [P(12), TB(1), "16", REMOTE]], [F("15", "busy"), F("16", "busy")]);
  const snapshot = snap(remote);
  assert.deepEqual([...snapshot.agents.values()], ["uncertain", "uncertain"]);
  assert.deepEqual(updateSaved(saved, snapshot, NOW2), unchanged(saved, seen([P(11), TB(1), 0], [P(12), TB(1), 1])));
  // A scan that has no matching profile has no snapshot at all, so the caller changes nothing.
  assert.equal(snap(remote, "2"), null);
});

test("removeEntry removes the entry with the same tab, index and conversation", () => {
  const a = entry();
  const b = entry({ index: 1, paneId: P(2), conversationId: U2 });
  const c = offered({ tabId: TB(2), conversationId: U3 });
  const saved = deepFreeze(savedOf(a, b, c));
  assert.deepEqual(removeEntry(saved, b).entries, [a, c]);
  assert.deepEqual(removeEntry(saved, { ...b, state: "offered", paneId: P(99) }).entries, [a, c], "only tab, index and conversation count");
  assert.deepEqual(removeEntry(saved, { ...a, conversationId: U3 }).entries, [a, b, c], "another conversation in the slot stays");
  assert.deepEqual(removeEntry(saved, { ...a, index: 7 }).entries, [a, b, c]);
  assert.deepEqual(removeEntry(saved, { ...a, tabId: TB(9) }).entries, [a, b, c]);
  const result = removeEntry(saved, a);
  assert.deepEqual([result.version, result.profile, result.scriptMark], [1, "1", "0123abcd"]);
  const known = withPanes(saved, seen([P(1), TB(1), 0], [P(2), TB(1), 1]));
  assert.deepEqual(removeEntry(known, a).panes, known.panes, "the known panes stay");
  assert.notEqual(removeEntry(known, a).panes, known.panes);
  assert.notEqual(result, saved);
  assert.ok(result.entries.every((item) => !saved.entries.includes(item)));
});

// The part of a snapshot that offers reads: the computer and the slots. `slots` is "tabId/index" -> { paneId, busy }.
const slotsOf = (slots, local = LOCAL) => ({
  local, tabs: new Set(Object.keys(slots).map((slot) => slot.split("/")[0])), agents: new Map(),
  slots: new Map(Object.entries(slots).map(([slot, { paneId, busy }]) => [slot, { paneId, session: "15", busy }])),
});
const idleSlot = () => slotsOf({ [key(TB(1), 0)]: { paneId: P(11), busy: false } });
const offerOf = (saved, snapshot = idleSlot(), commands = COMMANDS) => {
  const list = offers(saved, snapshot, commands);
  assert.equal(list.length, 1);
  return list[0];
};
// An offer that cannot be resumed has no command, and the reason is the text of its note.
const refused = (note) => ({ resumable: false, reason: OFFER_NOTES[note], command: null });

test("the offer notes have exactly these texts", () => {
  assert.deepEqual(OFFER_NOTES, {
    notSaved: "Muxy has not saved this pane yet. Select Refresh in a few seconds.",
    remote: "On another computer.",
    noId: "No conversation ID.",
    oldId: "This ID can be old, so it is not resumed.",
    folder: "The agent was in a different folder than the pane.",
    noCommand: "Its config folder is not in Resume commands.",
    busy: "Something is running in this pane.",
    unknownState: "The scan could not tell whether this pane is free. Select Refresh.",
  });
});

test("each failed check gives its note, in order", () => {
  const busySlot = slotsOf({ [key(TB(1), 0)]: { paneId: P(11), busy: true } });
  const unknownSlot = slotsOf({ [key(TB(1), 0)]: { paneId: P(11), busy: null } });
  const noSlot = slotsOf({ [key(TB(2), 0)]: { paneId: P(11), busy: false } });
  // Each case fails its own check, and also every check after it, so that only the order lets its note win.
  const cases = [
    ["notSaved", noSlot, { server: REMOTE, conversationId: null, idSource: SOURCES.launch, sameFolder: "no", configFolder: "/nowhere" }],
    ["remote", busySlot, { server: REMOTE, conversationId: null, idSource: SOURCES.launch, sameFolder: "no", configFolder: "/nowhere" }],
    ["noId", busySlot, { conversationId: null, idSource: SOURCES.launch, sameFolder: "no", configFolder: "/nowhere" }],
    ["oldId", busySlot, { idSource: SOURCES.launch, sameFolder: "no", configFolder: "/nowhere" }],
    ["folder", busySlot, { sameFolder: "no", configFolder: "/nowhere" }],
    ["noCommand", busySlot, { configFolder: "/nowhere" }],
    ["busy", busySlot, {}],
    ["unknownState", unknownSlot, {}],
  ];
  for (const [note, snapshot, change] of cases) {
    const offer = offerOf(savedOf(offered(change)), snapshot);
    assert.equal(offer.resumable, false, note);
    assert.equal(offer.reason, OFFER_NOTES[note], note);
    assert.equal(offer.command, null, note);
  }
  // Each check fails alone, too.
  const alone = [
    ["notSaved", noSlot, {}],
    ["remote", idleSlot(), { server: REMOTE }],
    ["noId", idleSlot(), { conversationId: null }],
    ["oldId", idleSlot(), { idSource: SOURCES.launch }],
    ["folder", idleSlot(), { sameFolder: "no" }],
    ["folder", idleSlot(), { sameFolder: "unknown" }],
    ["folder", idleSlot(), { sameFolder: null }],
    ["noCommand", idleSlot(), { configFolder: "/nowhere" }],
    ["noCommand", idleSlot(), { configFolder: null }],
    ["busy", busySlot, {}],
    ["unknownState", unknownSlot, {}],
  ];
  for (const [note, snapshot, change] of alone) {
    assert.deepEqual(
      (({ resumable, reason, command }) => ({ resumable, reason, command }))(offerOf(savedOf(offered(change)), snapshot)),
      refused(note), `${note} ${JSON.stringify(change)}`,
    );
  }
  // A lock-file ID passes the source check, as a session-file ID does.
  assert.equal(offerOf(savedOf(offered({ idSource: SOURCES.lockFile }))).resumable, true);
});

test("a resumable offer carries the renewed pane ID and the command from the current row", () => {
  const saved = savedOf(offered());
  const offer = offerOf(saved);
  assert.deepEqual(offer, { entry: saved.entries[0], paneId: P(11), resumable: true, reason: null, command: `claude --resume ${U1}` });
  // The pane is the slot's pane, not the pane where the agent was saved.
  assert.notEqual(offer.paneId, saved.entries[0].paneId);
  const second = offerOf(savedOf(offered({ index: 1, kind: "codex", conversationId: U2, idSource: SOURCES.lockFile, configFolder: "~/.codex" })),
    slotsOf({ [key(TB(1), 1)]: { paneId: P(12), busy: false } }));
  assert.deepEqual([second.paneId, second.resumable, second.command], [P(12), true, `codex resume ${U2}`]);
});

test("a restart gives an offer for each saved agent, with the pane that the restart renewed", () => {
  // The Codex agent of `before` has a different folder than its pane ("no"), so only the Claude agent can be resumed.
  const restarted = updateSaved(started(), snap(after()), NOW2);
  const list = offers(restarted, snap(after()), COMMANDS);
  assert.deepEqual(list.map((offer) => [offer.entry.kind, offer.paneId, offer.resumable, offer.reason, offer.command]), [
    ["claude", P(11), true, null, `claude --resume ${U1}`],
    ["codex", P(12), false, OFFER_NOTES.folder, null],
  ]);
  // The same list while the renewed pane runs something.
  const busy = offers(restarted, snap(after([F("15", "busy"), F("16", "idle"), F("17", "idle")])), COMMANDS);
  assert.deepEqual(busy.map((offer) => offer.reason), [OFFER_NOTES.busy, OFFER_NOTES.folder]);
  // And while the scan has no state for the renewed pane.
  const unknown = offers(restarted, snap(after([F("16", "idle"), F("17", "idle")])), COMMANDS);
  assert.deepEqual(unknown.map((offer) => offer.reason), [OFFER_NOTES.unknownState, OFFER_NOTES.folder]);
});

test("offers gives one offer for each offered entry, in saved order, and none for a running entry", () => {
  const a = offered({ index: 1, paneId: P(2), renewedPaneId: P(12), conversationId: U2 });
  const b = offered({ tabId: TB(2), index: 0, paneId: P(3), renewedPaneId: P(13), conversationId: U3 });
  const saved = savedOf(entry(), a, b);
  const snapshot = slotsOf({
    [key(TB(1), 0)]: { paneId: P(11), busy: false }, [key(TB(1), 1)]: { paneId: P(12), busy: false }, [key(TB(2), 0)]: { paneId: P(13), busy: true },
  });
  const list = offers(saved, snapshot, COMMANDS);
  assert.deepEqual(list.map((offer) => [offer.entry.conversationId, offer.paneId, offer.resumable]), [[U2, P(12), true], [U3, P(13), false]]);
  assert.deepEqual(offers(savedOf(entry()), snapshot, COMMANDS), []);
  assert.deepEqual(offers(emptySaved(), snapshot, COMMANDS), []);
});

test("a row removed after saving makes the offer noCommand", () => {
  const saved = savedOf(offered());
  assert.equal(offerOf(saved).resumable, true, "control");
  const without = offerOf(saved, idleSlot(), [COMMANDS[1]]);
  assert.deepEqual([without.resumable, without.reason, without.command], [false, OFFER_NOTES.noCommand, null]);
  assert.equal(offerOf(saved, idleSlot(), []).reason, OFFER_NOTES.noCommand);
  // The row is found by its folder, not by its place in the list.
  const moved = offerOf(saved, idleSlot(), [COMMANDS[1], COMMANDS[0]]);
  assert.deepEqual([moved.resumable, moved.command], [true, `claude --resume ${U1}`]);
});

test("an edited row's command is used, not the one at save time", () => {
  const saved = savedOf(offered());
  const edited = [{ folder: "~/.claude", command: "wrapper --session {id} --verbose" }, COMMANDS[1]];
  assert.equal(offerOf(saved, idleSlot(), edited).command, `wrapper --session ${U1} --verbose`);
  // Every {id} is replaced, and no $ pattern of the template is read.
  const twice = [{ folder: "~/.claude", command: "go {id} '$&' $1 {id}" }];
  assert.equal(offerOf(saved, idleSlot(), twice).command, `go ${U1} '$&' $1 ${U1}`);
  // A row of another folder in front of it is skipped.
  assert.equal(offerOf(saved, idleSlot(), [{ folder: "/other", command: "x {id}" }, ...edited]).command, `wrapper --session ${U1} --verbose`);
});

test("a row that checkRow refuses gives noCommand, and its command is never made", () => {
  const saved = savedOf(offered());
  const rows = {
    "a command without {id}": { folder: "~/.claude", command: "claude --resume" },
    "a command with a line break": { folder: "~/.claude", command: "claude --resume {id}\nrm -rf x" },
    "a command with a tab": { folder: "~/.claude", command: "claude\t--resume {id}" },
    "an empty command": { folder: "~/.claude", command: "" },
  };
  for (const [name, row] of Object.entries(rows)) {
    const offer = offerOf(saved, idleSlot(), [row, COMMANDS[1]]);
    assert.deepEqual([offer.resumable, offer.reason, offer.command], [false, OFFER_NOTES.noCommand, null], name);
  }
  // A folder that checkRow refuses has a row that the entry cannot name, but a stored row can still be equal to it.
  const odd = offerOf(savedOf(offered({ configFolder: "relative" })), idleSlot(), [{ folder: "relative", command: "x {id}" }]);
  assert.deepEqual([odd.resumable, odd.reason, odd.command], [false, OFFER_NOTES.noCommand, null]);
  // The checks before it still win.
  assert.equal(offerOf(savedOf(offered({ sameFolder: "no" })), idleSlot(), [rows["an empty command"]]).reason, OFFER_NOTES.folder);
  // And it wins over the busy checks.
  const busy = slotsOf({ [key(TB(1), 0)]: { paneId: P(11), busy: true } });
  assert.equal(offerOf(saved, busy, [rows["a command without {id}"]]).reason, OFFER_NOTES.noCommand);
});

test("an ID that commandText refuses gives noId, and no command", () => {
  for (const conversationId of ["not-a-uuid", "", 5]) {
    const offer = offerOf(savedOf(offered({ conversationId })));
    assert.deepEqual([offer.resumable, offer.reason, offer.command], [false, OFFER_NOTES.noId, null], JSON.stringify(conversationId));
  }
  // The checks before it still win.
  assert.equal(offerOf(savedOf(offered({ conversationId: "not-a-uuid", server: REMOTE }))).reason, OFFER_NOTES.remote);
});

test("offers never changes its arguments, and an offer shares no object with the list", () => {
  const saved = deepFreeze(savedOf(offered(), offered({ index: 1, conversationId: U2, sameFolder: "no" })));
  const snapshot = slotsOf({ [key(TB(1), 0)]: { paneId: P(11), busy: false }, [key(TB(1), 1)]: { paneId: P(12), busy: false } });
  const commands = deepFreeze(COMMANDS.map((row) => ({ ...row })));
  const copy = structuredClone(snapshot);
  const list = offers(saved, snapshot, commands);
  assert.deepEqual(snapshot, copy);
  assert.equal(list.length, 2);
  list.forEach((offer, i) => {
    assert.deepEqual(offer.entry, saved.entries[i]);
    assert.notEqual(offer.entry, saved.entries[i]);
  });
  assert.deepEqual(JSON.parse(JSON.stringify(list)), list, "an offer is plain JSON");
});

test("readSaved keeps a valid list and gives an empty list for anything else", () => {
  const good = withPanes(
    savedOf(entry(), offered({ index: 1, paneId: P(2), renewedPaneId: P(12), kind: "codex", conversationId: U2, idSource: SOURCES.launch, sameFolder: null, configFolder: null })),
    seen([P(1), TB(1), 0], [P(2), TB(1), 1], [P(12), TB(1), 1]),
  );
  const read = readSaved(JSON.parse(JSON.stringify(good)));
  assert.deepEqual(read, good);
  assert.notEqual(read.entries[0], good.entries[0]);
  assert.deepEqual(readSaved({ ...good, profile: null, scriptMark: null }), { ...good, profile: null, scriptMark: null });
  assert.deepEqual(readSaved({ ...good, extra: 1 }), good, "an unknown field is not kept");
  assert.deepEqual(readSaved(emptySaved()), emptySaved());
  const limit = Object.fromEntries(Array.from({ length: 4096 }, (_, i) => [i.toString(16).padStart(32, "0"), key(TB(1), i)]));
  assert.deepEqual(readSaved({ ...good, panes: limit }).panes, limit, "4096 known panes are allowed");
  assert.notEqual(readSaved({ ...good, panes: limit }).panes, limit);
  assert.notEqual(read.panes, good.panes, "the map is copied");
  // The computer of the list: null, or a real computer ID (32 hex digits). The I value "-" (Muxy does not say) is never stored.
  for (const local of [LOCAL, null]) assert.deepEqual(readSaved({ ...good, local }), { ...good, local }, String(local));
  // An entry made unverified keeps the flag. A flag of true is kept as it is.
  for (const verified of [false, true]) {
    const flagged = { ...good, entries: [{ ...offered(), verified }] };
    assert.deepEqual(readSaved(JSON.parse(JSON.stringify(flagged))), flagged, `verified: ${verified}`);
  }

  const empty = emptySaved();
  const bad = {
    "nothing": undefined,
    "null": null,
    "a number": 5,
    "a string": "saved",
    "an array": [],
    "an empty object": {},
    "another version": { ...good, version: 2 },
    "no version": { profile: "1", scriptMark: null, entries: [] },
    "a profile that is a number": { ...good, profile: 1 },
    "no profile": { version: 1, scriptMark: null, entries: [] },
    "a script mark with capitals": { ...good, scriptMark: "0123ABCD" },
    "a script mark that is too short": { ...good, scriptMark: "0123abc" },
    "a script mark that is a number": { ...good, scriptMark: 12345678 },
    "no entries": { ...good, entries: undefined },
    "entries that are not a list": { ...good, entries: {} },
    "an entry that is null": { ...good, entries: [null] },
    "an entry that is a string": { ...good, entries: ["x"] },
    "two entries for one slot": { ...good, entries: [entry(), entry({ conversationId: U3 })] },
    "no known panes": (({ panes, ...rest }) => rest)(good),
    "known panes that are a string": { ...good, panes: "x" },
    "known panes that are null": { ...good, panes: null },
    "known panes that are a list": { ...good, panes: [P(1)] },
    "known panes that are a list of pairs": { ...good, panes: [[P(1), key(TB(1), 0)]] },
    "a known pane that is not 32 hex digits": { ...good, panes: { abc: key(TB(1), 0) } },
    "a known pane with capitals": { ...good, panes: { ["A".repeat(32)]: key(TB(1), 0) } },
    "a known pane that is a number": { ...good, panes: { 5: key(TB(1), 0) } },
    "a slot that is a number": { ...good, panes: { [P(1)]: 5 } },
    "a slot that is null": { ...good, panes: { [P(1)]: null } },
    "a slot that is not a slot": { ...good, panes: { [P(1)]: "x" } },
    "a slot with a short tab": { ...good, panes: { [P(1)]: "abc/0" } },
    "a slot with capitals": { ...good, panes: { [P(1)]: `${"A".repeat(32)}/0` } },
    "a slot without an index": { ...good, panes: { [P(1)]: TB(1) } },
    "a slot with an empty index": { ...good, panes: { [P(1)]: `${TB(1)}/` } },
    "a slot with a leading zero": { ...good, panes: { [P(1)]: `${TB(1)}/01` } },
    "a slot with a negative index": { ...good, panes: { [P(1)]: `${TB(1)}/-1` } },
    "a slot with text after the index": { ...good, panes: { [P(1)]: `${TB(1)}/0 ` } },
    "more than 4096 known panes": { ...good, panes: Object.fromEntries(Array.from({ length: 4097 }, (_, i) => [i.toString(16).padStart(32, "0"), key(TB(1), 0)])) },
    "no computer": (({ local, ...rest }) => rest)(good),
    "a computer that is a number": { ...good, local: 5 },
    "a computer that is not 32 hex digits": { ...good, local: "abc" },
    "a computer with capitals": { ...good, local: "A".repeat(32) },
    "a computer that is an empty text": { ...good, local: "" },
    "a computer that Muxy does not know (-)": { ...good, local: "-" },
  };
  const fields = {
    "a tab ID that is not 32 hex digits": { tabId: "abc" },
    "a tab ID that is a number": { tabId: 5 },
    "an index that is a string": { index: "0" },
    "a negative index": { index: -1 },
    "an index with a fraction": { index: 0.5 },
    "a pane ID that is not hex": { paneId: "z".repeat(32) },
    "a session that is a number": { session: 5 },
    "a session with a leading zero": { session: "05" },
    "no session": { session: null },
    "a server that is -": { server: "-" },
    "a kind that is not a provider": { kind: "gemini" },
    "a conversation ID that is not a UUID": { conversationId: "abc" },
    "no conversation ID": { conversationId: null },
    "an ID source that is not known": { idSource: "memory" },
    "a same-folder flag that is not known": { sameFolder: "maybe" },
    "a config folder that is a number": { configFolder: 3 },
    "a state that is not known": { state: "done" },
    "a time that is not a number": { lastSeen: "now" },
    "a time that is not finite": { lastSeen: Infinity },
    "a running entry with a renewed pane": { renewedPaneId: P(11) },
    "an offered entry without a renewed pane": { state: "offered", renewedPaneId: null },
    "a renewed pane that is not hex": { state: "offered", renewedPaneId: "x" },
    "a verified flag that is a text": { verified: "no" },
    "a verified flag that is null": { verified: null },
    "a verified flag that is a number": { verified: 0 },
  };
  for (const [name, change] of Object.entries(fields)) bad[`an entry with ${name}`] = { ...good, entries: [{ ...entry(), ...change }] };
  for (const field of Object.keys(entry())) {
    const { [field]: omitted, ...rest } = entry();
    bad[`an entry without ${field}`] = { ...good, entries: [rest] };
  }
  for (const [name, value] of Object.entries(bad)) assert.deepEqual(readSaved(value), empty, name);
  // One bad entry makes the whole list empty.
  assert.deepEqual(readSaved({ ...good, entries: [entry(), { ...entry({ index: 1 }), kind: "x" }] }), empty);
});

test("scriptMark is FNV-1a 32-bit over the UTF-8 bytes, as 8 lowercase hex digits", () => {
  assert.equal(scriptMark(""), "811c9dc5");
  assert.equal(scriptMark("a"), "e40c292c");
  assert.equal(scriptMark("foobar"), "bf9cf968");
  // The reference reads the bytes with Buffer, which src/ must not use.
  const reference = (text) => {
    let hash = 0x811c9dc5;
    for (const byte of Buffer.from(text, "utf8")) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
    return hash.toString(16).padStart(8, "0");
  };
  const texts = [
    "é", "café über", "жук", "€ 5", "中文", "😀", "a😀bé", "\u0000", "tab\tline\n",
    "\ud800", "\udc00x", "x\ud83d", "\ud83d😀", "\u007f\u0080߿ࠀ￿",
    "exec /usr/bin/env -i HOME=\"$HOME\" /usr/bin/perl -e 'print \"é\"'",
  ];
  for (const text of texts) {
    assert.equal(scriptMark(text), reference(text), JSON.stringify(text));
    assert.match(scriptMark(text), /^[0-9a-f]{8}$/);
  }
  // Non-ASCII vectors, first computed with Node's Buffer and kept as literals.
  assert.equal(scriptMark("café"), "a82b5049");
  assert.equal(scriptMark("жук"), "6a6ff9fd");
  assert.equal(scriptMark("😀"), "33a29608");
  assert.notEqual(scriptMark("a"), scriptMark("b"));
  // A hash that starts with zeros keeps them.
  const zero = Array.from({ length: 4000 }, (_, i) => `x${i}`).find((text) => scriptMark(text).startsWith("0"));
  assert.ok(zero, "a text with a leading zero in the hash");
  assert.equal(scriptMark(zero).length, 8);
});

test("the background bundle uses only ECMAScript built-ins", () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
  // saved.js imports commands.js (commandText) and utf8.js, so all four files are in the bundle.
  for (const name of ["saved.js", "scan.js", "commands.js", "utf8.js"]) {
    const text = readFileSync(join(dir, name), "utf8");
    const found = text.match(/\b(TextEncoder|TextDecoder|Buffer|structuredClone|console|setTimeout|setInterval|queueMicrotask|document|window|globalThis|require)\b/);
    assert.equal(found, null, `${name} uses ${found?.[0]}`);
  }
});
