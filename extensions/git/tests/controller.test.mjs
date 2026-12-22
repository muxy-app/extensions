import { test } from "node:test";
import assert from "node:assert/strict";
import { Controller } from "@/panel/controller";
import { stagePaths } from "@/panel/ops/changes";

const tick = () => new Promise((resolve) => setImmediate(resolve));

function mockRepo() {
  const repo = { staged: false, held: null, statusCalls: 0 };
  const reply = (stdout = "") => ({ exitCode: 0, stdout, stderr: "" });
  const status = () => reply(`## main...origin/main [behind 1]\0${repo.staged ? "M  a.js" : " M a.js"}\0`);
  globalThis.muxy = {
    panes: { list: async () => [{ worktreeID: "w", isFocused: true, workingDirectory: "/r" }] },
    worktrees: { list: async () => [{ id: "w", isActive: true, path: "/r" }] },
    storage: { get: async () => null, set: async () => undefined },
    exec: async (argv) => {
      if (argv[1] === "rev-parse") return reply("/r\n/r/.git\n");
      if (argv[1] === "status") {
        repo.statusCalls += 1;
        const result = status();
        if (repo.held) await repo.held;
        return result;
      }
      if (argv.includes("add")) repo.staged = true;
      return reply();
    },
  };
  return repo;
}

const lists = (ctl) => [ctl.state.status.staged.length, ctl.state.status.unstaged.length];

test("load reads the status once and takes the upstream from it", async () => {
  const repo = mockRepo();
  const ctl = new Controller();
  ctl.maybeFetch = async () => undefined;
  await ctl.load();
  assert.equal(repo.statusCalls, 1);
  assert.equal(ctl.state.phase, "ready");
  assert.deepEqual(ctl.state.upstream, { hasUpstream: true, ahead: 0, behind: 1 });
});

test("a status read before staging doesn't undo the staged file", async () => {
  const repo = mockRepo();
  const ctl = new Controller();
  ctl.maybeFetch = async () => undefined;
  await ctl.load();
  let release;
  repo.held = new Promise((resolve) => (release = resolve));
  void ctl.refreshStatus();
  await tick();
  const seen = [];
  ctl.store.subscribe(() => seen.push(lists(ctl).join()));
  const staging = stagePaths(ctl, ["a.js"]);
  repo.held = null;
  release();
  await staging;
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual([...new Set(seen)], ["1,0"]);
  assert.deepEqual(lists(ctl), [1, 0]);
});

test("a status dropped during a write is read again once the write settles", async () => {
  mockRepo();
  const ctl = new Controller();
  ctl.maybeFetch = async () => undefined;
  await ctl.load();
  ctl.patchStatus({ ...ctl.state.status, staged: ctl.state.status.unstaged, unstaged: [] });
  await ctl.refreshStatus();
  assert.deepEqual(lists(ctl), [1, 0]);
  ctl.settle();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(lists(ctl), [0, 1]);
});
