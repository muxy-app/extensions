import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { closeOpenSession, forgetOpenSession, listOpenSshSessions, rememberOpenSession } from "../src/lib/sessions.js";

describe("open SSH terminal list", () => {
  it("finds SSH Manager panes across projects and ignores other terminals", () => {
    const panes = [
      { id: "other", tabID: "other-tab", title: "ssh production", projectID: "a" },
      { id: "second", tabID: "second-tab", title: "🔐 SSH · Staging", projectID: "b" },
      { id: "first", tabID: "first-tab", title: "🔐 SSH · Production", projectID: "a" },
      { id: "browser", tabID: "browser-tab", title: "Browser", projectID: "b" }
    ];
    const projects = [{ id: "a", name: "Acme" }, { id: "b", name: "Beta" }];
    assert.deepEqual(listOpenSshSessions(panes, projects), [
      { id: "first", tabId: "first-tab", label: "Production", project: "Acme", canSendExit: true },
      { id: "second", tabId: "second-tab", label: "Staging", project: "Beta", canSendExit: true }
    ]);
  });

  it("shows tracked tabs even when Muxy does not return the renamed pane title", () => {
    const vault = { openSessions: [] };
    rememberOpenSession(vault, "tab-1", "Production");
    const panes = [
      { id: "pane-1", tabID: "tab-1", title: "ssh", projectID: "a" },
      { id: "pane-2", tabID: "tab-1", title: "shell", projectID: "a" },
      { id: "pane-3", tabID: "tab-2", title: "shell", projectID: "a" }
    ];
    assert.deepEqual(listOpenSshSessions(panes, [{ id: "a", name: "Acme" }], vault.openSessions), [
      { id: "pane-1", tabId: "tab-1", label: "Production", project: "Acme", canSendExit: false }
    ]);
    rememberOpenSession(vault, "tab-1", "Production", "pane-2");
    assert.deepEqual(listOpenSshSessions(panes, [{ id: "a", name: "Acme" }], vault.openSessions), [
      { id: "pane-2", tabId: "tab-1", label: "Production", project: "Acme", canSendExit: true }
    ]);
    forgetOpenSession(vault, "tab-1");
    assert.deepEqual(vault.openSessions, []);
  });

  it("sends exit before closing the tab and keeps the session if closing is cancelled", async () => {
    const vault = { openSessions: [{ tabId: "tab-1", label: "Production" }] };
    const session = { id: "pane-1", tabId: "tab-1" };
    const calls = [];
    const panes = {
      focus: async (id) => calls.push(`focus:${id}`),
      send: async (id, text) => calls.push(`send:${id}:${text}`),
      list: async () => [{ id: "pane-1", tabID: "tab-1" }]
    };
    await assert.rejects(closeOpenSession({ panes, tabs: { close: async () => { calls.push("close:tab-1"); throw new Error("Cancelled"); } } }, vault, session, 0), /Cancelled/);
    assert.equal(vault.openSessions.length, 1);
    assert.deepEqual(calls, ["focus:pane-1", "send:pane-1:exit\n", "close:tab-1"]);
    await closeOpenSession({ panes, tabs: { close: async (id) => calls.push(`close:${id}`) } }, vault, session, 0);
    assert.equal(calls.at(-1), "close:tab-1");
    assert.deepEqual(vault.openSessions, []);
  });

  it("forgets the session if exit already closed the terminal tab", async () => {
    const vault = { openSessions: [{ tabId: "tab-1", label: "Production" }] };
    const muxy = {
      panes: { focus: async () => {}, send: async () => {}, list: async () => [] },
      tabs: { close: async () => { throw new Error("Tab already closed"); } }
    };
    await closeOpenSession(muxy, vault, { id: "pane-1", tabId: "tab-1" }, 0);
    assert.deepEqual(vault.openSessions, []);
  });
});
