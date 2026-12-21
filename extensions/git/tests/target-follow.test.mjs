import test from "node:test";
import assert from "node:assert/strict";
import { pin, repoInfo } from "@/core/target";
import { savedDir } from "@/core/target-path";

test("savedDir reuses the saved target only for the same terminal dir", () => {
  const saved = { cwd: "/a", root: "/a", forDir: "/a/src" };
  assert.equal(savedDir(saved, "/a/src"), "/a");
  assert.equal(savedDir(saved, "/b"), "/b");
  assert.equal(savedDir(saved, ""), "/a");
  assert.equal(savedDir({ cwd: "/a", root: "/a" }, "/b"), "/b");
  assert.equal(savedDir(null, "/b"), "/b");
  assert.equal(savedDir(null, ""), "");
});

function mockMuxy() {
  const store = new Map();
  const env = { dir: "" };
  globalThis.muxy = {
    panes: { list: async () => [{ worktreeID: "w", isFocused: true, workingDirectory: env.dir }] },
    worktrees: { list: async () => [{ id: "w", isActive: true, path: env.dir }] },
    exec: async (_argv, { cwd }) => (cwd ? { exitCode: 0, stdout: `${cwd}\n${cwd}/.git\n` } : { exitCode: 128, stdout: "" }),
    storage: { get: async (key) => store.get(key), set: async (key, value) => void store.set(key, value) },
  };
  return env;
}

test("repoInfo focused resolves the terminal's repo, not a stale saved one", async () => {
  const env = mockMuxy();
  env.dir = "/a";
  assert.equal((await repoInfo({ follow: true })).root, "/a");
  env.dir = "/b";
  assert.equal((await repoInfo({ focused: true })).root, "/b");
  assert.equal((await repoInfo()).root, "/a");
});

test("repoInfo falls back to the terminal without a saved target", async () => {
  const env = mockMuxy();
  env.dir = "/c";
  assert.equal((await repoInfo()).root, "/c");
  assert.equal((await repoInfo({ focused: true })).root, "/c");
});

test("repoInfo keeps a pinned repo while the terminal stays put", async () => {
  const env = mockMuxy();
  env.dir = "/a";
  await repoInfo({ follow: true });
  pin("/a-wt");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await repoInfo({ focused: true })).root, "/a-wt");
  assert.equal((await repoInfo({ follow: true })).root, "/a-wt");
  env.dir = "/b";
  assert.equal((await repoInfo({ focused: true })).root, "/b");
  assert.equal((await repoInfo()).root, "/a-wt");
});

test("pin from a focused page keeps the repo for that terminal", async () => {
  const env = mockMuxy();
  env.dir = "/d";
  await repoInfo({ focused: true });
  pin("/d-wt");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await repoInfo({ focused: true })).root, "/d-wt");
});
