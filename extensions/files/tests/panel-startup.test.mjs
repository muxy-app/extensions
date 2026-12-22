import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { FilesPanel } from "@/panel/panel";
import { take_early } from "@/panel/startup";
import { in_tree_order } from "@/shared/paths";
import { parse_prompt } from "@/shared/remote";

const ROOT = "/work/app";
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const item = (path, isDirectory = false) => ({ name: path.split("/").at(-1), path, isDirectory });
const ok = (stdout) => ({ exitCode: 0, stdout, stderr: "" });

/** A panel without a page: only its loading runs. `calls` lists the host calls made. */
function headless({ listings, memory = null, panes = [], follow = false }) {
  const calls = [];
  const store = new Map(memory ? [[`muxy.files.tree:${ROOT}`, JSON.stringify(memory)]] : []);
  globalThis.localStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
    key: (i) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  };
  const reply = (name, value) => {
    calls.push(name);
    return Promise.resolve(value);
  };
  globalThis.muxy = {
    files: { list: (path) => reply(`list ${path}`).then(tick).then(() => listings[path] ?? Promise.reject(new Error("gone"))) },
    exec: (argv) => reply(argv.join(" "), ok(`${ROOT}\n`)),
    git: { status: () => reply("status", { stagedFiles: [], unstagedFiles: [] }) },
    panes: { list: () => reply("panes", panes) },
    settings: { get: (key) => reply(`setting ${key}`, key === "followTerminal" ? follow : false) },
  };
  const panel = new FilesPanel(null);
  const shown = [];
  panel.refreshRows = () => shown.push(panel.status === "ready" ? panel.model.flatten(null, panel.base).map((row) => row.path) : []);
  panel.requestRows = panel.refreshRows;
  panel.renderBaseBar = panel.focusTree = panel.cancelEdit = () => {};
  panel.list = { render() {}, scrollToIndex() {} };
  return { panel, calls, shown };
}

const LISTINGS = {
  "": [item("docs", true), item("src", true), item("a.txt")],
  docs: [item("docs/guide.md")],
  src: [item("src/lib", true), item("src/main.js")],
  "src/lib": [item("src/lib/x.js")],
};

const early_calls = () => ({
  panes: Promise.resolve([]),
  root: Promise.resolve(ok(`${ROOT}\n`)),
  follow: Promise.resolve(false),
  listing: Promise.resolve(LISTINGS[""]),
  git: Promise.resolve({ stagedFiles: [], unstagedFiles: [{ path: "a.txt", status: "M" }] }),
});

test("the page's early calls are handed over once, unless something changed since", () => {
  globalThis.window = {};
  assert.equal(take_early(), null);
  let stopped = 0;
  const calls = early_calls();
  window.__early = { outdated: false, stops: [() => (stopped += 1)], ...calls };
  assert.equal(take_early().listing, calls.listing);
  assert.equal(stopped, 1);
  assert.equal(take_early(), null);
  window.__early = { outdated: true, stops: [() => (stopped += 1)], ...early_calls() };
  assert.equal(take_early(), null);
  assert.equal(stopped, 2);
  delete globalThis.window;
});

test("the page asks for the hostname only for titles SSH detection reads", async () => {
  const html = await readFile(new URL("../panel/index.html", import.meta.url), "utf8");
  const [, script] = html.match(/<script>([\s\S]*?)<\/script>/);
  for (const title of ["dev@box: ~/app", "dev@box:/var/log", " box: ~", "zsh", "", undefined, "make all: /tmp", "npm run dev: ~/x", "a: b: ~/c"]) {
    const asked = [];
    const answer = async () => null;
    const page = {};
    const muxy = {
      events: { subscribe: () => () => {} },
      panes: { list: async () => [{ isFocused: true, title }] },
      exec: async (argv) => void asked.push(argv[0]),
      settings: { get: answer },
      files: { list: answer },
      git: { status: answer },
    };
    runInNewContext(script, { window: page, muxy });
    await page.__early.hostname;
    assert.equal(asked.includes("hostname"), parse_prompt(title) !== null, `title ${title}`);
  }
});

test("a start with early calls repeats none of them", async () => {
  const { panel, calls, shown } = headless({ listings: LISTINGS });
  await panel.followRemote({ force: true, early: early_calls() });
  await tick();
  assert.equal(panel.status, "ready");
  assert.equal(panel.root, ROOT);
  assert.deepEqual(shown.at(-1), ["docs/", "src/", "a.txt"]);
  assert.equal(panel.git.changedFiles.get("a.txt"), "M");
  assert.deepEqual(calls.filter((call) => !call.startsWith("setting")), []);
});

test("a later reload asks the host again", async () => {
  const { panel, calls } = headless({ listings: LISTINGS });
  await panel.followRemote({ force: true, early: early_calls() });
  await panel.followRemote({ force: true });
  assert.ok(["panes", "pwd", "status", "list ", "setting followTerminal"].every((call) => calls.includes(call)), calls.join());
});

test("remembered folders open from the top and vanished ones are forgotten", async () => {
  const memory = { expanded: ["src/", "gone/", "src/lib/", "docs/"], selected: "a.txt" };
  const { panel, calls, shown } = headless({ listings: LISTINGS, memory });
  await panel.followRemote({ force: true });
  assert.deepEqual(shown.at(-1), ["docs/", "docs/guide.md", "src/", "src/lib/", "src/lib/x.js", "src/main.js", "a.txt"]);
  assert.deepEqual([...panel.model.expanded].sort(), ["docs/", "src/", "src/lib/"]);
  assert.deepEqual(calls.filter((call) => call.startsWith("list") && call !== "list "), ["list docs", "list gone", "list src", "list src/lib"]);
  assert.equal(panel.cursor, "a.txt");
});

test("a file changed while the folders load gets its folder listed again", async () => {
  const { panel, calls } = headless({ listings: LISTINGS, memory: { expanded: ["src/", "docs/"] } });
  const loading = panel.followRemote({ force: true });
  while (!calls.includes("list src")) await Promise.resolve();
  assert.equal(panel.status, "loading");
  panel.onFileChanged({ path: `${ROOT}/src/main.js`, projectPath: ROOT });
  await loading;
  assert.deepEqual([...panel.pendingDirs], ["src/"]);
  await panel.flushChanges();
  clearTimeout(panel.flushTimer);
  assert.equal(calls.filter((call) => call === "list src").length, 2);
  assert.equal(calls.filter((call) => call === "list docs").length, 1);
});

test("a flush while a remembered folder is still loading keeps the changes missed before it", async () => {
  const { panel, calls } = headless({ listings: LISTINGS, memory: { expanded: ["docs/", "src/"] } });
  const list = muxy.files.list;
  let finish_docs;
  muxy.files.list = (path) => (path === "docs" ? new Promise((resolve) => (finish_docs = () => resolve(list(path)))) : list(path));
  const loading = panel.followRemote({ force: true });
  while (!calls.includes("list src")) await Promise.resolve();
  assert.equal(panel.status, "loading");
  panel.onFileChanged({ path: `${ROOT}/src/main.js`, projectPath: ROOT });
  while (panel.status === "loading") await tick();
  panel.onFileChanged({ path: `${ROOT}/a.txt`, projectPath: ROOT });
  clearTimeout(panel.flushTimer);
  await panel.flushChanges();
  assert.equal(calls.filter((call) => call === "list src").length, 1);
  finish_docs();
  await loading;
  clearTimeout(panel.flushTimer);
  await panel.flushChanges();
  assert.equal(calls.filter((call) => call === "list src").length, 2);
});

test("the tree starts at the terminal's folder with one look at the panes", async () => {
  const panes = [{ id: "t", title: "zsh", isFocused: true, workingDirectory: `${ROOT}/src` }];
  const { panel, calls, shown } = headless({ listings: LISTINGS, panes, follow: true });
  await panel.followRemote({ force: true });
  assert.equal(panel.base, "src/");
  assert.deepEqual(shown.at(-1), ["src/lib/", "src/main.js"]);
  assert.equal(calls.filter((call) => call === "panes").length, 1);
  assert.equal(calls.filter((call) => call === "list src").length, 1);
});

test("a hovered folder's listing is kept for the click", async () => {
  const { panel, calls } = headless({ listings: LISTINGS });
  await panel.load("");
  panel.listAhead("docs/");
  await tick();
  await tick();
  assert.equal(panel.model.isLoaded("docs/"), true);
  await panel.ensureLoaded("docs/");
  assert.deepEqual(calls, ["list ", "list docs"]);
  // A change inside it while closed still gets it listed again.
  panel.touch("docs/");
  await panel.ensureLoaded("docs/");
  assert.deepEqual(calls, ["list ", "list docs", "list docs"]);
});

test("the split setting is read once until a setting changes", async () => {
  const { panel, calls } = headless({ listings: LISTINGS });
  muxy.settings.get = async (key) => (calls.push(key), true);
  assert.equal(await panel.readSplitEdge(), "down");
  assert.equal(await panel.readSplitEdge(), "down");
  assert.deepEqual(calls, ["openInSplit", "splitBelow"]);
  panel.splitEdge = null;
  muxy.settings.get = async () => false;
  assert.equal(await panel.readSplitEdge(), null);
});

test("folders sort into tree order, children right after their parent", () => {
  assert.deepEqual(in_tree_order(["src/", "a-b/", "a/z/", "B/", "a/"]), ["a/", "a/z/", "a-b/", "B/", "src/"]);
});
