import { test } from "node:test";
import assert from "node:assert/strict";
import { SOURCES } from "../src/scan.js";
import { renderRows, summary } from "../src/view.js";

const U1 = "11111111-1111-4111-8111-111111111111";

function row(idSource) {
  return {
    group: "tabs", projectId: "p", projectName: "p", worktreeId: "p", tabIndex: 0, tabTitle: "t", paneIndex: 0, paneCount: 1,
    folder: "/f", provider: idSource ? "claude" : null, conversationId: idSource ? U1 : null, idSource, note: null, candidates: [],
  };
}

function fakeDocument() {
  const create = (tag) => ({ tag, children: [], textContent: "", className: "", append(...nodes) { this.children.push(...nodes); } });
  return { createElement: create };
}

function idCells(rows) {
  const container = { nodes: [], replaceChildren(...nodes) { this.nodes = nodes; } };
  renderRows(fakeDocument(), container, rows);
  const lines = container.nodes.filter((node) => node.tag === "table").flatMap((table) => table.children.slice(1));
  return lines.map((line) => line.children[3]);
}

test("the summary counts each ID of a pane with more than one agent", () => {
  const item = (idSource, conversationId = U1) => ({ provider: "claude", pid: 1, conversationId, idSource, note: null });
  const many = { ...row(null), candidates: [item(SOURCES.sessionFile), item(SOURCES.launch), item(null, null)] };
  assert.equal(summary([many, row(SOURCES.launch)]), "Terminals: 2. With an agent: 2. IDs from a session file: 1. IDs that can be old: 2.");
});

test("the summary counts an ID from a session file apart from an ID that can be old", () => {
  const rows = [row(SOURCES.sessionFile), row(SOURCES.sessionFile), row(SOURCES.launch), row(null)];
  assert.equal(summary(rows), "Terminals: 4. With an agent: 3. IDs from a session file: 2. IDs that can be old: 1.");
});

test("an ID that can be old looks different from an ID from a session file, and its text is only the ID", () => {
  const cells = idCells([row(SOURCES.sessionFile), row(SOURCES.launch), row(null)]);
  assert.deepEqual(cells.map((cell) => cell.className), ["id", "id muted", "id"]);
  assert.deepEqual(cells.map((cell) => cell.textContent), [U1, U1, ""]);
});
