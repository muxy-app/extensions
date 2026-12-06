import test from "node:test";
import assert from "node:assert/strict";
import { interfaceScale, watchInterfaceSize } from "@/shared/interface-size";

function fakeRoot() {
  const values = {};
  return { values, style: { setProperty: (k, v) => (values[k] = v) } };
}

function fakeApi(size) {
  const handlers = [];
  return {
    handlers,
    preferences: { get: async () => ({ interfaceSize: size }) },
    events: {
      subscribe: (name, fn) => {
        handlers.push({ name, fn });
        return () => {};
      },
    },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("interfaceScale maps the app interface sizes", () => {
  assert.equal(interfaceScale("regular"), 1);
  assert.equal(interfaceScale("large"), 1.12);
  assert.equal(interfaceScale("extraLarge"), 1.24);
  assert.equal(interfaceScale("huge"), 1.4);
  assert.equal(interfaceScale("unknown"), 1);
  assert.equal(interfaceScale(undefined), 1);
});

test("watchInterfaceSize applies the current size and follows changes", async () => {
  const api = fakeApi("large");
  const root = fakeRoot();
  watchInterfaceSize(api, root);
  await tick();
  assert.equal(root.values["--ui-scale"], "1.12");
  assert.equal(api.handlers[0].name, "preferences.changed");
  api.handlers[0].fn({ key: "terminal.fontSize", value: "20" });
  assert.equal(root.values["--ui-scale"], "1.12");
  api.handlers[0].fn({ key: "interfaceSize", value: "huge" });
  assert.equal(root.values["--ui-scale"], "1.4");
});

test("watchInterfaceSize is a no-op without the preferences API", () => {
  const root = fakeRoot();
  const stop = watchInterfaceSize({}, root);
  assert.equal(typeof stop, "function");
  assert.deepEqual(root.values, {});
});
