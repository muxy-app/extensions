import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../public/background.js", import.meta.url), "utf8");

function startBackground() {
  const handlers = new Map();
  const responses = [];
  const events = {
    subscribe(name, handler) { handlers.set(name, handler); },
    emit(name, payload) {
      if (name === "extension.ssh-manager.session-response") responses.push(payload);
      else handlers.get(name)?.(payload);
    }
  };
  runInNewContext(source, { muxy: { events } });
  return { events, responses };
}

describe("in-memory vault session", () => {
  it("remembers unlocks, clears on Lock, and starts empty after restart", () => {
    const first = startBackground();
    first.events.emit("extension.ssh-manager.session-set", { password: "vault-secret" });
    first.events.emit("extension.ssh-manager.session-request", { requestId: "one" });
    assert.deepEqual(JSON.parse(JSON.stringify(first.responses.at(-1))), { requestId: "one", password: "vault-secret" });
    first.events.emit("extension.ssh-manager.session-clear", {});
    first.events.emit("extension.ssh-manager.session-request", { requestId: "two" });
    assert.equal(first.responses.at(-1).password, "");
    const restarted = startBackground();
    restarted.events.emit("extension.ssh-manager.session-request", { requestId: "three" });
    assert.equal(restarted.responses.at(-1).password, "");
  });
});
