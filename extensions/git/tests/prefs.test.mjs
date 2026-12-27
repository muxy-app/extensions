import { test } from "node:test";
import assert from "node:assert/strict";

const store = new Map();
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => void store.set(key, String(value)),
  removeItem: (key) => void store.delete(key),
  key: (i) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
};

const { boundedMap } = await import("@/shared/prefs");

test("boundedMap survives a reload and keeps only the newest entries", () => {
  const first = boundedMap("muxy.test.cache", 2);
  first.set("a", { runs: [1] });
  first.set("b", { pr: null });
  first.set("c", { pr: { number: 3 } });
  const reloaded = boundedMap("muxy.test.cache", 2);
  assert.equal(reloaded.get("a"), undefined);
  assert.deepEqual(reloaded.get("b"), { pr: null });
  assert.deepEqual(reloaded.get("c"), { pr: { number: 3 } });
  reloaded.set("b", { pr: { number: 2 } });
  reloaded.set("d", { runs: [] });
  assert.equal(boundedMap("muxy.test.cache", 2).get("c"), undefined);
  assert.deepEqual(boundedMap("muxy.test.cache", 2).get("b"), { pr: { number: 2 } });
});
