import assert from "node:assert/strict";
import test from "node:test";
import { DONE_MS, applyStatus, byUrgency, copiesFor, describe, dropFinished } from "../src/shared/agents.js";

const status = (worktreeID, value) => ({
  projectID: "p",
  worktreeID,
  paneID: `pane-${worktreeID}`,
  providerID: "claude",
  status: value,
});

test("a finished agent is reported once and then dropped", () => {
  const agents = new Map();
  assert.equal(applyStatus(agents, status("a", "idle"), 0), false);
  applyStatus(agents, status("a", "working"), 0);
  assert.equal(applyStatus(agents, status("a", "idle"), 10), true);
  assert.equal(applyStatus(agents, status("a", "idle"), 11), false);
  assert.equal(agents.get("a").paneID, "pane-a");
  dropFinished(agents, 10 + DONE_MS);
  assert.equal(agents.size, 0);
});

test("waiting outranks done and working; copies skip the main pet", () => {
  const agents = new Map();
  applyStatus(agents, status("a", "working"), 0);
  applyStatus(agents, status("b", "working"), 1);
  applyStatus(agents, status("c", "waiting"), 2);
  applyStatus(agents, status("b", "idle"), 3);
  assert.deepEqual(byUrgency(agents.values()).map((a) => a.worktreeID), ["c", "b", "a"]);
  assert.deepEqual(copiesFor(agents.values()).map((a) => a.worktreeID), ["a"]);
});

test("labels name the agent and place", () => {
  assert.deepEqual(describe({ provider: "other", status: "waiting" }, "ext"), {
    title: "agent needs you",
    place: "ext",
  });
});
