import assert from "node:assert/strict";
import test from "node:test";
import { FilesPanel } from "@/panel/panel";

const item = (path, isDirectory = false) => ({ name: path.split("/").at(-1), path, isDirectory });

function following({ cwd = "/work/app/src", follow = true } = {}) {
  const listings = new Map([
    ["", [item("src", true), item("README.md")]],
    ["src", [item("src/lib", true), item("src/main.js")]],
    ["src/lib", [item("src/lib/a.js")]],
  ]);
  const state = { cwd, pane: "p1", focused: true };
  globalThis.muxy = {
    settings: { get: async (key) => (key === "followTerminal" ? follow : false) },
    panes: {
      list: async () => [{ id: state.pane, workingDirectory: state.cwd, isFocused: state.focused }],
    },
    files: {
      list: async (path) => {
        if (!listings.has(path)) throw new Error(`No such folder: ${path}`);
        return listings.get(path);
      },
    },
  };
  const panel = new FilesPanel(null);
  panel.root = "/work/app";
  return { panel, state, listings };
}

async function sync(panel) {
  await panel.readFollowSetting();
  await panel.syncFollow({ render: false });
}

test("the tree starts at the focused terminal's folder and follows cd", async () => {
  const { panel, state } = following();
  await panel.load("");
  await sync(panel);
  assert.equal(panel.base, "src/");
  assert.deepEqual(panel.model.flatten(null, panel.base).map((row) => [row.path, panel.depth(row)]), [
    ["src/lib/", 0],
    ["src/main.js", 0],
  ]);

  state.cwd = "/work/app/src/lib";
  await sync(panel);
  assert.equal(panel.base, "src/lib/");

  state.cwd = "/work/app";
  await sync(panel);
  assert.equal(panel.base, "");
});

test("a terminal outside the project, or turning the setting off, shows the project root", async () => {
  const { panel, state } = following();
  await sync(panel);
  assert.equal(panel.base, "src/");

  state.cwd = "/home/me";
  await sync(panel);
  assert.equal(panel.base, "");
  assert.equal(panel.outside, true);

  state.cwd = "/work/app/src";
  await sync(panel);
  assert.equal(panel.base, "src/");
  globalThis.muxy.settings.get = async () => false;
  await sync(panel);
  assert.equal(panel.base, "");
  assert.equal(panel.outside, false);
});

test("focusing a non-terminal tab keeps the current folder", async () => {
  const { panel, state } = following();
  await sync(panel);
  state.focused = false;
  await sync(panel);
  assert.equal(panel.base, "src/");
});

test("Project Root stays until the terminal changes folder", async () => {
  const { panel, state } = following();
  await sync(panel);
  panel.pausedKey = panel.followKey;
  await sync(panel);
  assert.equal(panel.base, "");
  await sync(panel);
  assert.equal(panel.base, "");

  state.cwd = "/work/app/src/lib";
  await sync(panel);
  assert.equal(panel.base, "src/lib/");
  assert.equal(panel.pausedKey, null);
});

test("a terminal folder that can't be listed falls back to the project root", async () => {
  const { panel, state } = following({ cwd: "/work/app/build" });
  await sync(panel);
  assert.equal(panel.base, "");

  state.cwd = "/work/app/src";
  await sync(panel);
  assert.equal(panel.base, "src/");
});

test("deleting the terminal's folder returns the tree to the project root", async () => {
  const { panel, listings } = following();
  await sync(panel);
  listings.delete("src");
  assert.equal(await panel.load("src/"), true);
  assert.equal(panel.base, "");
});

test("file events refresh folders on screen under the terminal's folder only", async () => {
  const { panel } = following();
  await sync(panel);
  assert.equal(panel.isOnScreen("src/"), true);
  assert.equal(panel.isOnScreen("src/lib/"), false);
  panel.model.expanded.add("src/lib/");
  assert.equal(panel.isOnScreen("src/lib/"), true);
  assert.equal(panel.isOnScreen(""), false);
});

test("folders that changed while off screen are re-listed when the tree moves back to them", async () => {
  const { panel, state, listings } = following();
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  panel.list = { setItems() {}, render() {} };
  panel.refreshRows = () => {};
  await panel.load("");
  await sync(panel);
  listings.set("", [item("src", true), item("CHANGELOG.md")]);
  panel.touch("");
  assert.equal(panel.stale.has(""), true);

  state.cwd = "/work/app";
  await sync(panel);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(panel.model.children.get("").map((entry) => entry.path), ["src/", "CHANGELOG.md"]);
});
