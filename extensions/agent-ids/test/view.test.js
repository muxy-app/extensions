import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_COMMANDS } from "../src/commands.js";
import { NOTES, SOURCES } from "../src/scan.js";
import { liveChecked, noteText, renderOffers, renderRows, resumeSummary, summary } from "../src/view.js";

const U1 = "11111111-1111-4111-8111-111111111111";
const NO_COMMAND = "No resume command for this config folder.";

function row(idSource) {
  return {
    group: "tabs", projectId: "p", projectName: "p", worktreeId: "p", tabIndex: 0, tabTitle: "t", paneIndex: 0, paneCount: 1,
    folder: "/f", provider: idSource ? "claude" : null, conversationId: idSource ? U1 : null, idSource, note: null, candidates: [],
  };
}

function fakeDocument() {
  const create = (tag) => ({
    tag, children: [], dataset: {}, attributes: {}, textContent: "", className: "",
    append(...nodes) { this.children.push(...nodes); },
    setAttribute(name, value) { this.attributes[name] = String(value); },
  });
  return { createElement: create };
}

const fakeContainer = () => ({ nodes: [], replaceChildren(...nodes) { this.nodes = nodes; } });

function idCells(rows) {
  const container = fakeContainer();
  renderRows(fakeDocument(), container, rows, DEFAULT_COMMANDS);
  const lines = container.nodes.filter((node) => node.tag === "table").flatMap((table) => table.children.slice(1));
  return lines.map((line) => line.children[3]);
}

test("the summary counts each ID of a pane with more than one agent", () => {
  const item = (idSource, conversationId = U1) => ({ provider: "claude", pid: 1, conversationId, idSource, note: null });
  const many = { ...row(null), candidates: [item(SOURCES.sessionFile), item(SOURCES.launch), item(null, null)] };
  assert.equal(summary([many, row(SOURCES.launch)]), "Terminals: 2. With an agent: 2. IDs from a session or lock file: 1. IDs that can be old: 2.");
});

test("the summary counts an ID from a session file apart from an ID that can be old", () => {
  const rows = [row(SOURCES.sessionFile), row(SOURCES.sessionFile), row(SOURCES.launch), row(null)];
  assert.equal(summary(rows), "Terminals: 4. With an agent: 3. IDs from a session or lock file: 2. IDs that can be old: 1.");
});

test("an ID that can be old looks different from an ID from a session file, and its text is only the ID", () => {
  const cells = idCells([row(SOURCES.sessionFile), row(SOURCES.launch), row(null)]);
  assert.deepEqual(cells.map((cell) => cell.className), ["id", "id muted", "id"]);
  assert.deepEqual(cells.map((cell) => cell.textContent), [U1, U1, ""]);
});

test("an ID from a lock file is current: it is not muted and the summary does not count it as old", () => {
  const cells = idCells([row(SOURCES.lockFile), row(SOURCES.launch)]);
  assert.deepEqual(cells.map((cell) => cell.className), ["id", "id muted"]);
  assert.equal(summary([row(SOURCES.lockFile), row(SOURCES.launch)]), "Terminals: 2. With an agent: 2. IDs from a session or lock file: 1. IDs that can be old: 1.");
});

test("the no-resume-command note follows the row's own note, only for a row with an agent", () => {
  const agent = { ...row(SOURCES.sessionFile), note: null };
  assert.equal(noteText(agent, true), "");
  assert.equal(noteText(agent, false), NO_COMMAND);
  assert.equal(noteText({ ...agent, note: "Its note." }, false), `Its note. ${NO_COMMAND}`);
  assert.equal(noteText({ ...row(null), note: "No agent." }, false), "No agent.");
});

test("the resume summary counts the picks and names the tab and the reason of each one skipped", () => {
  assert.equal(resumeSummary({ resumed: [{}, {}], skipped: [] }), "Resumed 2 of 2.");
  assert.equal(
    resumeSummary({ resumed: [{}], skipped: [{ tab: "1. api", reason: "Busy." }, { tab: "Tab closed", reason: "Gone." }] }),
    "Resumed 1 of 3.\n1. api: Busy.\nTab closed: Gone.",
  );
});

test("an offer whose pane has no live row says Tab closed, and no offer renders nothing", () => {
  const entry = (index) => ({ tabId: "t", index, kind: "codex", conversationId: U1, configFolder: null, lastSeen: 0 });
  const offer = (paneId, index) => ({ entry: entry(index), paneId, resumable: false, reason: "Why.", command: null });
  const container = fakeContainer();
  renderOffers(fakeDocument(), container, [offer("p1", 0), offer(null, 1)], [{ ...row(null), paneId: "p2" }]);
  const table = container.nodes.find((node) => node.tag === "table");
  assert.deepEqual(table.children.slice(1).map((line) => line.children[1].textContent), ["Tab closed", "Tab closed"]);
  renderOffers(fakeDocument(), container, [], []);
  assert.deepEqual(container.nodes, []);
});

test("the live check refuses an offer whose pane's row has the tab-mismatch or not-saved note, with that note", () => {
  const offer = (paneId) => ({ entry: { tabId: "t", index: 0, conversationId: U1 }, paneId, resumable: true, reason: null, command: "x" });
  const rowOf = (paneId, note) => ({ ...row(null), paneId, note });
  const rows = [rowOf("p1", NOTES.tabMismatch), rowOf("p2", NOTES.notSaved), rowOf("p3", NOTES.noAgent), rowOf("p4", null)];
  const checked = liveChecked([offer("p1"), offer("p2"), offer("p3"), offer("p4"), offer("p5"), offer(null)], rows);
  assert.deepEqual(checked.map((item) => [item.paneId, item.resumable, item.reason, item.command]), [
    ["p1", false, NOTES.tabMismatch, null],
    ["p2", false, NOTES.notSaved, null],
    ["p3", true, null, "x"],
    ["p4", true, null, "x"],
    ["p5", true, null, "x"],
    [null, true, null, "x"],
  ]);
  // A refused offer keeps its entry, and the input is not changed.
  assert.deepEqual(checked[0].entry, offer("p1").entry);
  const input = [offer("p1")];
  liveChecked(input, rows);
  assert.equal(input[0].resumable, true);
});

test("the resume summary says when a typed agent could not be removed from the saved list", () => {
  assert.equal(
    resumeSummary({ resumed: [{}], skipped: [{ tab: "1. api", reason: "Busy." }], removalFailed: true }),
    "Resumed 1 of 2.\n1. api: Busy.\nA resumed agent could not be removed from the saved list, so it can show again. Select Dismiss to remove it.",
  );
  assert.equal(resumeSummary({ resumed: [{}], skipped: [], removalFailed: false }), "Resumed 1 of 1.");
});
