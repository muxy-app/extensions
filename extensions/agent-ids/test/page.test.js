import { test } from "node:test";
import assert from "node:assert/strict";
import { start } from "../dist/src/app.js";
import { COLLECT_SCRIPT } from "../dist/src/collect.js";
import { COMMANDS_KEY, DEFAULT_COMMANDS, collectInput } from "../dist/src/commands.js";
import { scan } from "../dist/src/host.js";
import { RESUME_NOTES } from "../dist/src/resume.js";
import { OFFER_NOTES, SAVED_KEY, SAVED_VERSION, scriptMark } from "../dist/src/saved.js";
import { NOTES, SCAN_TIMEOUT_MS, SOURCES } from "../dist/src/scan.js";

const HOSTILE_TITLE = '<img src=x onerror="globalThis.hackedTitle=1">';
const HOSTILE_FOLDER = '<script>globalThis.hackedFolder=1</script>';
const HOSTILE_PROJECT = '<b onmouseover="globalThis.hackedProject=1">p</b>';
const SESSION = "9007199254740993";
const LOCAL = "a".repeat(32);
const REMOTE = "9".repeat(32);
const PANE = "c".repeat(32);
const PANE2 = "d".repeat(32);
const TAB = "b".repeat(32);
const TAB2 = "e".repeat(32);
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";
const MARK = scriptMark(COLLECT_SCRIPT);
const NO_COMMAND = "No resume command for this config folder.";
const KEEP_HINT = "To keep the list of running agents while this tab is closed, choose Allow & Remember when Muxy asks to run the scan.";

class FakeElement {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.listeners = {};
    this.text = "";
    this.disabled = false;
  }
  set textContent(value) {
    this.text = String(value);
    this.children = [];
  }
  get textContent() {
    return this.text + this.children.map((child) => child.textContent).join("");
  }
  set innerHTML(_value) {
    throw new Error("innerHTML is not allowed");
  }
  insertAdjacentHTML() {
    throw new Error("insertAdjacentHTML is not allowed");
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes) {
    this.children = nodes;
  }
  addEventListener(type, listener) {
    this.listeners[type] = listener;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
}

function fakePage() {
  const created = [];
  const nodes = {
    status: new FakeElement("p"),
    offers: new FakeElement("div"),
    rows: new FakeElement("div"),
    commands: new FakeElement("div"),
    refresh: new FakeElement("button"),
  };
  const doc = {
    body: new FakeElement("body"),
    getElementById: (id) => nodes[id],
    createElement: (tag) => {
      created.push(tag);
      return new FakeElement(tag);
    },
  };
  return { doc, win: {}, nodes, created };
}

const AGENT = `A\tclaude\t10\t-\t${SESSION}\t${LOCAL}\tscreen\t-`;

function collectorOutput({ agents = [AGENT], panes = [[PANE, TAB, SESSION]], sessionStatus = `ok\t${U1}`, provider = "claude" } = {}) {
  return [
    "V\t6",
    "D\t2\tok",
    `I\t2\t${LOCAL}`,
    ...panes.map(([pane, tab, session]) => `M\t2\t${pane}\t${tab}\t${LOCAL}\t${session}`),
    ...agents,
    `S\t10\t${sessionStatus}`,
    `G\t${SESSION}\t${provider}`,
    "Z\tend",
    "",
  ].join("\n");
}

const WORKSPACE = {
  projects: [{ id: "p1", name: HOSTILE_PROJECT }],
  panes: [{ id: PANE, tabID: TAB, projectID: "p1", worktreeID: "p1", title: "pane title", workingDirectory: HOSTILE_FOLDER }],
  tabs: { p1: [{ index: 0, id: TAB, kind: "terminal", title: HOSTILE_TITLE, customTitle: null, paneIDs: [PANE] }] },
};

const clone = (value) => JSON.parse(JSON.stringify(value));

// The page API. Every call goes into `calls`. storage keeps JSON copies in `store`, as Muxy does.
// focus(paneId) and send(paneId, text) replace the default handlers, which do nothing. set(key, value) runs before each storage write,
// and a write fails when it throws.
// tabs.list() without a project gives workspace.activeTabs: the tabs of the project on screen, with isActive.
function recordingApi(execBehavior, workspace = WORKSPACE, { store = new Map(), focus, send, set } = {}) {
  const calls = [];
  const allowed = {
    projects: { list: async () => workspace.projects },
    panes: {
      list: async () => workspace.panes,
      focus: async (paneId) => focus?.(paneId),
      send: async (paneId, text) => send?.(paneId, text),
    },
    tabs: {
      list: async (query) => (query === undefined ? (workspace.activeTabs ?? []) : (workspace.tabs[query.project] ?? [])),
      switchTo: async () => {},
    },
    storage: {
      get: async (key) => (store.has(key) ? clone(store.get(key)) : null),
      set: async (key, value) => {
        await set?.(key, value);
        store.set(key, clone(value));
      },
    },
  };
  let execCount = 0;
  const api = new Proxy(
    {},
    {
      get(_target, namespace) {
        if (namespace === "exec") {
          return async (...args) => {
            calls.push(["exec", ...args]);
            execCount += 1;
            return execBehavior(execCount, ...args);
          };
        }
        return new Proxy(
          {},
          {
            get(_inner, method) {
              return async (...args) => {
                calls.push([`${String(namespace)}.${String(method)}`, ...args]);
                const fn = allowed[namespace]?.[method];
                if (!fn) throw new Error(`not allowed: ${String(namespace)}.${String(method)}`);
                return fn(...args);
              };
            },
          },
        );
      },
    },
  );
  return { api, calls, store };
}

const result = (stdout, extra = {}) => ({ stdout, stderr: "", exitCode: 0, timedOut: false, truncated: false, ...extra });
const ok = async () => result(collectorOutput());
const SCAN_CALLS = [
  ["storage.get", COMMANDS_KEY],
  ["projects.list"],
  ["panes.list"],
  ["tabs.list", { project: "p1" }],
  ["exec", { shell: COLLECT_SCRIPT, stdin: collectInput(DEFAULT_COMMANDS), timeoutMs: SCAN_TIMEOUT_MS }],
];
// After a scan that worked: the saved list is read just before it is written.
const LOAD_CALLS = [...SCAN_CALLS, ["storage.get", SAVED_KEY], ["storage.set", SAVED_KEY]];
// The value of a storage write is checked apart.
const withoutValues = (calls) => calls.map((call) => (call[0] === "storage.set" ? call.slice(0, 2) : call));
const named = (calls, ...names) => calls.filter(([name]) => names.includes(name));
const TYPING = ["panes.focus", "panes.send", "panes.sendKeys", "tabs.switchTo"];

function cells(node) {
  return node.tagName === "td" ? [node.textContent] : node.children.flatMap(cells);
}

function findAll(node, match) {
  return [...(match(node) ? [node] : []), ...node.children.flatMap((child) => findAll(child, match))];
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const click = (container, target) => container.listeners.click({ target });
const boxes = (page) => findAll(page.nodes.offers, (node) => node.tagName === "input");
const box = (page, key) => boxes(page).find((node) => node.dataset.key === key);
const resumeButton = (page) => findAll(page.nodes.offers, (node) => node.id === "resume-selected")[0];
const commandButton = (page, text) => findAll(page.nodes.commands, (node) => node.tagName === "button" && node.textContent === text)[0];
const commandInputs = (page) => findAll(page.nodes.commands, (node) => node.tagName === "input");

function type(page, input, value) {
  input.value = value;
  page.nodes.commands.listeners.input({ target: input });
}

// ---- after a server restart ----
// Tab "api" had a Claude agent and tab "web" a Codex agent. The restart renewed both panes (PANE, PANE2): each runs an idle shell now.

const AGENTS_TAB = "f".repeat(32);
const OLD1 = `${"0".repeat(31)}1`;
const OLD2 = `${"0".repeat(31)}2`;
const SAVED_AT = new Date(2026, 11, 6, 14, 2).getTime();
const CLAUDE_COMMAND = `claude --resume ${U1}`;
const CODEX_COMMAND = `codex resume ${U2}`;

const terminalTab = (index, id, title, pane) => ({ index, id, kind: "terminal", title, customTitle: null, paneIDs: [pane], isActive: false });

function restartWorkspace(title = "api") {
  const tabs = [terminalTab(0, TAB, title, PANE), terminalTab(1, TAB2, "web", PANE2)];
  return {
    projects: [{ id: "p1", name: "project" }],
    panes: [
      { id: PANE, tabID: TAB, projectID: "p1", worktreeID: "p1", title, workingDirectory: "/api" },
      { id: PANE2, tabID: TAB2, projectID: "p1", worktreeID: "p1", title: "web", workingDirectory: "/web" },
    ],
    tabs: { p1: tabs },
    activeTabs: [...tabs, { index: 2, id: AGENTS_TAB, kind: "extension", title: "Agents", customTitle: null, paneIDs: [], isActive: true }],
  };
}

const output = (lines) => ["V\t6", "D\t2\tok", `I\t2\t${LOCAL}`, ...lines, "Z\tend", ""].join("\n");
const paneRecord = (pane, tab, session) => `M\t2\t${pane}\t${tab}\t${LOCAL}\t${session}`;

// The scan after the restart. `busy` holds the panes that run a program now.
const restartOutput = (busy = new Set()) =>
  output([
    paneRecord(PANE, TAB, "21"), paneRecord(PANE2, TAB2, "22"),
    `F\t21\t${busy.has(PANE) ? "busy" : "idle"}`, `F\t22\t${busy.has(PANE2) ? "busy" : "idle"}`,
  ]);

const savedEntry = (over = {}) => ({
  tabId: TAB, index: 0, paneId: OLD1, session: "11", server: LOCAL, kind: "claude", conversationId: U1, idSource: SOURCES.sessionFile,
  sameFolder: "yes", configFolder: "~/.claude", state: "running", lastSeen: SAVED_AT, renewedPaneId: null, ...over,
});
const CODEX = { tabId: TAB2, paneId: OLD2, session: "12", kind: "codex", conversationId: U2, idSource: SOURCES.lockFile, configFolder: "~/.codex" };

// The list that the last scan before the restart left: both agents running in their old panes.
const beforeRestart = (entries = [savedEntry(), savedEntry(CODEX)]) => ({
  version: SAVED_VERSION, profile: "2", local: LOCAL, scriptMark: MARK, panes: { [OLD1]: `${TAB}/0`, [OLD2]: `${TAB2}/0` }, entries,
});

async function openAfterRestart({ store = new Map([[SAVED_KEY, beforeRestart()]]), busy = new Set(), focus, send, set, title } = {}) {
  const recorded = recordingApi(async () => result(restartOutput(busy)), restartWorkspace(title), { store, focus, send, set });
  const page = fakePage();
  const settled = start(recorded.api, page.doc, page.win);
  await settled();
  return { ...recorded, page, settled };
}

// ---- version 1 behavior ----

test("load: the page reads the Resume commands, runs the fixed collector with them, then writes the saved list", async () => {
  const { api, calls } = recordingApi(ok);
  const page = fakePage();
  await start(api, page.doc, page.win)();
  assert.deepEqual(withoutValues(calls), LOAD_CALLS);
  assert.equal(page.doc.body.dataset.done, "1");
  assert.equal(page.win.agentRows.length, 1);
  assert.equal(page.win.agentRows[0].sessionId, SESSION);
  assert.equal(page.win.agentRows[0].conversationId, U1);
  assert.equal(page.nodes.status.textContent, "Terminals: 1. With an agent: 1. IDs from a session or lock file: 1. IDs that can be old: 0.");
});

test("refresh makes the same calls again, in the same order", async () => {
  const { api, calls } = recordingApi(ok);
  const page = fakePage();
  const settled = start(api, page.doc, page.win);
  await settled();
  page.nodes.refresh.listeners.click();
  await settled();
  assert.deepEqual(withoutValues(calls), [...LOAD_CALLS, ...LOAD_CALLS]);
});

test("hostile titles, folders and project names are shown as text, each in its own place", async () => {
  const { api } = recordingApi(ok);
  const page = fakePage();
  await start(api, page.doc, page.win)();
  assert.ok(!page.created.includes("img") && !page.created.includes("script") && !page.created.includes("b"));
  const [heading, table] = page.nodes.rows.children;
  assert.equal(heading.tagName, "h2");
  assert.equal(heading.textContent, HOSTILE_PROJECT);
  assert.deepEqual(cells(table).slice(0, 2), [`1. ${HOSTILE_TITLE}`, HOSTILE_FOLDER]);
  assert.equal(globalThis.hackedTitle ?? globalThis.hackedFolder ?? globalThis.hackedProject, undefined);
});

test("two projects with the same name get two headings and two tables", async () => {
  const workspace = {
    projects: [{ id: "p1", name: "Same" }, { id: "p2", name: "Same" }],
    panes: [
      { id: PANE, tabID: TAB, projectID: "p1", worktreeID: "p1", title: "a", workingDirectory: "/a" },
      { id: PANE2, tabID: TAB2, projectID: "p2", worktreeID: "p2", title: "b", workingDirectory: "/b" },
    ],
    tabs: {
      p1: [{ index: 0, id: TAB, kind: "terminal", title: "a", customTitle: null, paneIDs: [PANE] }],
      p2: [{ index: 0, id: TAB2, kind: "terminal", title: "b", customTitle: null, paneIDs: [PANE2] }],
    },
  };
  const output = collectorOutput({ panes: [[PANE, TAB, SESSION], [PANE2, TAB2, "5"]] });
  const { api } = recordingApi(async () => result(output), workspace);
  const page = fakePage();
  await start(api, page.doc, page.win)();
  assert.deepEqual(page.nodes.rows.children.map((node) => node.tagName), ["h2", "table", "h2", "table"]);
  assert.deepEqual(page.nodes.rows.children.filter((node) => node.tagName === "h2").map((node) => node.textContent), ["Same", "Same"]);
});

test("two agents in one pane: both IDs, each with its own source, and each note are shown", async () => {
  const codex = (launch) => `A\tcodex\t20\t-\t${SESSION}\t${LOCAL}\tscreen\t${launch}`;
  const text = async (options) => {
    const { api } = recordingApi(async () => result(collectorOutput(options)));
    const page = fakePage();
    await start(api, page.doc, page.win)();
    return page.nodes.rows.textContent;
  };
  const both = await text({ agents: [AGENT, codex(U2)], sessionStatus: `ok\t${U3}` });
  assert.ok(both.includes(`Claude Code (pid 10): ${U3}, from ${SOURCES.sessionFile}. Codex`), both);
  assert.ok(both.includes(`Codex (pid 20): ${U2}, from ${SOURCES.launch}.`), both);
  const notes = await text({ agents: [AGENT, codex("-")] });
  assert.ok(notes.includes(`Codex (pid 20): no ID. ${NOTES.codexNoId}`), notes);
});

test("the host scans a second time when no saved pane matches, and returns the second result", async () => {
  const empty = collectorOutput({ panes: [["f".repeat(32), TAB, SESSION]] });
  const { api, calls } = recordingApi(async (count) => result(count === 1 ? empty : collectorOutput()));
  let waited = 0;
  const outcome = await scan(api, "", async () => (waited += 1));
  assert.equal(waited, 1);
  assert.equal(calls.filter(([name]) => name === "exec").length, 2);
  assert.equal(outcome.error, null);
  assert.equal(outcome.rows[0].conversationId, U1);
});

test("the host scans a second time when the saved tab does not match", async () => {
  const moved = collectorOutput({ panes: [[PANE, TAB2, SESSION]] });
  const { api, calls } = recordingApi(async (count) => result(count === 1 ? moved : collectorOutput()));
  const outcome = await scan(api, "", async () => {});
  assert.equal(calls.filter(([name]) => name === "exec").length, 2);
  assert.equal(outcome.rows[0].conversationId, U1);
});

test("the host does not scan again after a good result", async () => {
  const { api, calls } = recordingApi(ok);
  await scan(api, "", async () => assert.fail("no wait expected"));
  assert.equal(calls.filter(([name]) => name === "exec").length, 1);
});

test("the scan passes the folder list on stdin and keeps the same shell text", async () => {
  const input = collectInput(DEFAULT_COMMANDS);
  assert.equal(input, '{"folders":["~/.claude","~/.codex"]}');
  const { api, calls } = recordingApi(async () => result(collectorOutput({ agents: [AGENT, "K\t10\t1"] })));
  const outcome = await scan(api, input, async () => assert.fail("no wait expected"));
  assert.deepEqual(calls.filter(([name]) => name === "exec"), [["exec", { shell: COLLECT_SCRIPT, stdin: input, timeoutMs: SCAN_TIMEOUT_MS }]]);
  assert.equal(calls.find(([name]) => name === "exec")[1].shell, COLLECT_SCRIPT);
  assert.equal(outcome.rows[0].configRow, 1);
  assert.equal(outcome.scan.configRows.get(10), 1);
  assert.deepEqual(outcome.workspace.panes, WORKSPACE.panes);
  assert.deepEqual(outcome.workspace.projects, WORKSPACE.projects);
  assert.deepEqual([...outcome.workspace.tabsByWorktree.keys()], ["p1"]);
});

test("the second scan of a retry passes the same stdin", async () => {
  const moved = collectorOutput({ panes: [[PANE, TAB2, SESSION]] });
  const input = collectInput([{ folder: "/a", command: "x {id}" }]);
  const { api, calls } = recordingApi(async (count) => result(count === 1 ? moved : collectorOutput()));
  await scan(api, input, async () => {});
  const execs = calls.filter(([name]) => name === "exec");
  assert.equal(execs.length, 2);
  for (const [, options] of execs) assert.deepEqual(options, { shell: COLLECT_SCRIPT, stdin: input, timeoutMs: SCAN_TIMEOUT_MS });
});

test("a scan without an input sends an empty stdin", async () => {
  const { api, calls } = recordingApi(ok);
  await scan(api);
  assert.equal(calls.find(([name]) => name === "exec")[1].stdin, "");
});

// A scan that fails says nothing about the panes, so the saved list is neither read nor written: no mark, no profile, no update.
for (const [name, behavior, message] of [
  ["denied", async () => { throw new Error(HOSTILE_TITLE); }, "Muxy did not allow it"],
  ["timed out", async () => result("", { timedOut: true }), "took too long"],
  ["truncated", async () => result("V\t6\n", { truncated: true }), "too large"],
  ["failed", async () => result("", { stderr: HOSTILE_TITLE, exitCode: 2 }), "failed"],
  ["unfinished", async () => result("V\t6\n"), "did not finish"],
  ["malformed", async () => result(`V\t6\n${HOSTILE_TITLE}\nZ\tend\n`), "not in the expected format"],
  ["partly failed", async () => result("V\t6\nX\tps\nZ\tend\n"), "Part of the scan failed"],
]) {
  test(`exec ${name}: the page shows a note, no rows and no offers, and leaves the saved list untouched`, async () => {
    const before = beforeRestart([savedEntry({ state: "offered", renewedPaneId: PANE })]);
    const store = new Map([[SAVED_KEY, before]]);
    const { api, calls } = recordingApi(behavior, WORKSPACE, { store });
    const page = fakePage();
    await start(api, page.doc, page.win)();
    assert.deepEqual(calls, SCAN_CALLS);
    assert.deepEqual(store.get(SAVED_KEY), before);
    assert.ok(page.nodes.status.textContent.includes(message), page.nodes.status.textContent);
    assert.ok(!page.nodes.status.textContent.includes(HOSTILE_TITLE));
    assert.equal(page.nodes.rows.children.length, 0);
    assert.equal(page.nodes.offers.children.length, 0);
    assert.equal(page.doc.body.dataset.done, "1");
  });
}

// ---- the saved list, the offers and the Resume commands ----

test("with no saved list the page looks like version 1, plus the Resume commands editor", async () => {
  const { api, store } = recordingApi(ok);
  const page = fakePage();
  await start(api, page.doc, page.win)();
  assert.equal(page.nodes.offers.children.length, 0, "no saved section");
  assert.deepEqual(page.nodes.rows.children.map((node) => node.tagName), ["h2", "table"]);
  assert.equal(page.nodes.status.textContent, "Terminals: 1. With an agent: 1. IDs from a session or lock file: 1. IDs that can be old: 0.");
  assert.deepEqual(commandInputs(page).map((input) => input.value), ["~/.claude", "claude --resume {id}", "~/.codex", "codex resume {id}"]);
  assert.deepEqual(findAll(page.nodes.commands, (node) => node.tagName === "button").map((node) => node.textContent), [
    "Remove", "Remove", "Add folder", "Save",
  ]);
  // The page's scan opens the background's gate: the list has this profile and the mark of this scan command, and the running agent.
  const saved = store.get(SAVED_KEY);
  assert.equal(saved.profile, "2");
  assert.equal(saved.scriptMark, MARK);
  assert.deepEqual(saved.entries.map((entry) => [entry.paneId, entry.conversationId, entry.state]), [[PANE, U1, "running"]]);
});

test("the page always shows the hint to choose Allow & Remember", async () => {
  const { api } = recordingApi(ok);
  const page = fakePage();
  await start(api, page.doc, page.win)();
  const hint = findAll(page.nodes.commands, (node) => node.textContent === KEEP_HINT);
  assert.equal(hint.length, 1);
  assert.equal(hint[0].tagName, "p");
});

test("a saved entry whose pane was renewed shows ticked, with Resume selected", async () => {
  const { page, store, calls } = await openAfterRestart();
  const [heading, time, table] = page.nodes.offers.children;
  assert.equal(heading.textContent, "Saved before the restart");
  assert.equal(time.textContent, "Saved at 2026-12-06 14:02.");
  assert.deepEqual(cells(table), [
    "", "1. api", "Claude Code", "~/.claude", U1, "", "Dismiss",
    "", "2. web", "Codex", "~/.codex", U2, "", "Dismiss",
  ]);
  assert.deepEqual(boxes(page).map((node) => [node.type, node.dataset.key, node.checked, node.disabled]), [
    ["checkbox", `${TAB}/0`, true, false],
    ["checkbox", `${TAB2}/0`, true, false],
  ]);
  assert.equal(resumeButton(page).textContent, "Resume selected");
  assert.equal(resumeButton(page).disabled, false);
  // The page's scan put both entries on offer, each with its renewed pane. Nothing was typed.
  assert.deepEqual(store.get(SAVED_KEY).entries.map((entry) => [entry.conversationId, entry.state, entry.renewedPaneId]), [
    [U1, "offered", PANE], [U2, "offered", PANE2],
  ]);
  assert.deepEqual(named(calls, ...TYPING), []);
});

test("an entry that can't be resumed shows its reason and can't be ticked, and Resume selected is off when none can", async () => {
  const store = new Map([[SAVED_KEY, beforeRestart([savedEntry({ sameFolder: "no" }), savedEntry(CODEX)])]]);
  const { page, calls, settled } = await openAfterRestart({ store });
  assert.deepEqual(boxes(page).map((node) => [node.dataset.key, node.checked, node.disabled]), [
    [`${TAB}/0`, false, true], [`${TAB2}/0`, true, false],
  ]);
  assert.equal(cells(page.nodes.offers.children[2])[5], OFFER_NOTES.folder);
  assert.equal(resumeButton(page).disabled, false);
  // Even a tick that a script forced on a line that can't be resumed makes no pick: that pane is not even brought on screen.
  box(page, `${TAB}/0`).checked = true;
  click(page.nodes.offers, resumeButton(page));
  await settled();
  assert.deepEqual(named(calls, ...TYPING), [["panes.focus", PANE2], ["panes.send", PANE2, `${CODEX_COMMAND}\r`], ["tabs.switchTo", AGENTS_TAB]]);
  const busy = await openAfterRestart({ busy: new Set([PANE, PANE2]) });
  assert.deepEqual(boxes(busy.page).map((node) => [node.checked, node.disabled]), [[false, true], [false, true]]);
  assert.equal(cells(busy.page.nodes.offers.children[2]).filter((text) => text === OFFER_NOTES.busy).length, 2);
  assert.equal(resumeButton(busy.page).disabled, true);
});

test("Resume selected types into the ticked panes only, removes them from storage and shows the summary", async () => {
  // The scan after the run still sees an idle shell in the typed pane (the agent has not started yet), so only the removal ends the offer.
  const { page, calls, store, settled } = await openAfterRestart();
  box(page, `${TAB2}/0`).checked = false;
  click(page.nodes.offers, resumeButton(page));
  await settled();
  assert.deepEqual(named(calls, ...TYPING), [
    ["panes.focus", PANE], ["panes.send", PANE, `${CLAUDE_COMMAND}\r`], ["tabs.switchTo", AGENTS_TAB],
  ]);
  // The Agents tab is the active tab before the run, and the resumed entry leaves the list before the page goes back to it.
  const order = calls.map(([name, key]) => (name.startsWith("storage") ? `${name} ${key}` : name));
  const sent = order.indexOf("panes.send");
  const activeTabs = calls.findIndex((call) => call[0] === "tabs.list" && call.length === 1);
  assert.ok(activeTabs !== -1 && activeTabs < order.indexOf("panes.focus"), "the active tab is read before the first focus");
  assert.deepEqual(order.slice(sent + 1, sent + 4), [`storage.get ${SAVED_KEY}`, `storage.set ${SAVED_KEY}`, "tabs.switchTo"]);
  assert.deepEqual(store.get(SAVED_KEY).entries.map((entry) => [entry.conversationId, entry.state]), [[U2, "offered"]]);
  assert.equal(
    page.nodes.status.textContent,
    "Resumed 1 of 1.\nTerminals: 2. With an agent: 0. IDs from a session or lock file: 0. IDs that can be old: 0.",
  );
  // The line that the owner unticked stays unticked after the refresh at the end of the run.
  assert.deepEqual(boxes(page).map((node) => [node.dataset.key, node.checked]), [[`${TAB2}/0`, false]]);
  assert.equal(page.nodes.refresh.disabled, false);
});

test("Resume selected with no tick types nothing and starts no scan", async () => {
  const { page, calls, settled } = await openAfterRestart();
  for (const node of boxes(page)) node.checked = false;
  click(page.nodes.offers, resumeButton(page));
  await settled();
  assert.deepEqual(named(calls, ...TYPING, "exec"), [named(calls, "exec")[0]]);
  assert.equal(page.nodes.status.textContent, "Tick at least one agent to resume.");
});

test("a second click or a Refresh during a run types nothing more and starts no scan", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const { page, calls, settled } = await openAfterRestart({ focus: () => gate });
  const button = resumeButton(page);
  click(page.nodes.offers, button);
  await tick();
  assert.deepEqual(named(calls, ...TYPING), [["panes.focus", PANE]], "the run waits in the first focus");
  assert.equal(page.nodes.refresh.disabled, true);
  assert.equal(button.disabled, true);
  click(page.nodes.offers, button);
  page.nodes.refresh.listeners.click();
  await tick();
  assert.deepEqual(named(calls, ...TYPING), [["panes.focus", PANE]]);
  assert.equal(named(calls, "exec").length, 1, "only the scan of the load");
  release();
  await settled();
  assert.deepEqual(named(calls, "panes.send"), [["panes.send", PANE, `${CLAUDE_COMMAND}\r`], ["panes.send", PANE2, `${CODEX_COMMAND}\r`]]);
  // The load, one recheck for each pick, and the refresh after the run.
  assert.equal(named(calls, "exec").length, 4);
  assert.equal(named(calls, "tabs.switchTo").length, 1);
  assert.ok(page.nodes.status.textContent.startsWith("Resumed 2 of 2.\n"), page.nodes.status.textContent);
  assert.equal(page.nodes.refresh.disabled, false);
});

test("a recheck that finds another conversation in the slot types nothing", async () => {
  let store;
  // While the pane is brought on screen, the saved list gets another conversation for the same slot and pane.
  const focus = () => {
    const changed = beforeRestart([savedEntry({ conversationId: U3, state: "offered", renewedPaneId: PANE }), savedEntry(CODEX)]);
    store.set(SAVED_KEY, { ...changed, panes: { [PANE]: `${TAB}/0`, [PANE2]: `${TAB2}/0` } });
  };
  store = new Map([[SAVED_KEY, beforeRestart()]]);
  const { page, calls, settled } = await openAfterRestart({ store, focus });
  box(page, `${TAB2}/0`).checked = false;
  click(page.nodes.offers, resumeButton(page));
  await settled();
  assert.deepEqual(named(calls, "panes.send"), []);
  assert.ok(page.nodes.status.textContent.startsWith(`Resumed 0 of 1.\n1. api: ${RESUME_NOTES.changed}\n`), page.nodes.status.textContent);
});

test("a pick whose pane a recheck finds busy is skipped with the changed note and its tab", async () => {
  const busy = new Set();
  const { page, calls, settled } = await openAfterRestart({ busy, focus: (paneId) => void (paneId === PANE2 && busy.add(PANE2)) });
  click(page.nodes.offers, resumeButton(page));
  await settled();
  assert.deepEqual(named(calls, "panes.send"), [["panes.send", PANE, `${CLAUDE_COMMAND}\r`]]);
  // A busy renewed pane ends the offer, so the recheck finds no offer for it.
  assert.ok(page.nodes.status.textContent.startsWith(`Resumed 1 of 2.\n2. web: ${RESUME_NOTES.changed}\n`), page.nodes.status.textContent);
});

test("Dismiss removes the entry from storage and from the page", async () => {
  const { page, calls, store, settled } = await openAfterRestart();
  box(page, `${TAB}/0`).checked = false;
  const dismiss = findAll(page.nodes.offers, (node) => node.dataset.dismiss === `${TAB2}/0`)[0];
  assert.equal(dismiss.textContent, "Dismiss");
  click(page.nodes.offers, dismiss);
  await settled();
  assert.deepEqual(store.get(SAVED_KEY).entries.map((entry) => entry.conversationId), [U1]);
  // The other line keeps the owner's choice.
  assert.deepEqual(boxes(page).map((node) => [node.dataset.key, node.checked]), [[`${TAB}/0`, false]]);
  assert.equal(named(calls, "exec").length, 1);
  assert.deepEqual(named(calls, ...TYPING), []);
});

// ---- the removal of each typed agent ----

const UNVERIFIED = "The list was not kept current before the restart.";
const REMOVAL_FAILED = "A resumed agent could not be removed from the saved list, so it can show again. Select Dismiss to remove it.";
const order = (calls) => calls.map(([name, key]) => (name.startsWith("storage") ? `${name} ${key}` : name)).filter((name) => !name.includes(COMMANDS_KEY));

test("each typed agent leaves the saved list right after its send, before the next pane is brought on screen", async () => {
  const { page, calls, store, settled } = await openAfterRestart();
  click(page.nodes.offers, resumeButton(page));
  await settled();
  const steps = order(calls);
  const first = steps.indexOf("panes.send");
  assert.deepEqual(steps.slice(first, first + 4), ["panes.send", `storage.get ${SAVED_KEY}`, `storage.set ${SAVED_KEY}`, "panes.focus"]);
  const second = steps.lastIndexOf("panes.send");
  assert.deepEqual(steps.slice(second, second + 4), ["panes.send", `storage.get ${SAVED_KEY}`, `storage.set ${SAVED_KEY}`, "tabs.switchTo"]);
  assert.deepEqual(store.get(SAVED_KEY).entries, []);
  assert.ok(page.nodes.status.textContent.startsWith("Resumed 2 of 2.\n"), page.nodes.status.textContent);
});

test("the removal after a send leaves an entry that is no longer on offer, such as one that runs again", async () => {
  const store = new Map([[SAVED_KEY, beforeRestart()]]);
  // While the command is typed, a scan of the background sees the agent run in the pane again, and so do the scans after it.
  let typed = false;
  const running = output([
    paneRecord(PANE, TAB, "21"), paneRecord(PANE2, TAB2, "22"), "F\t21\tbusy", "F\t22\tidle",
    `A\tclaude\t30\t-\t21\t${LOCAL}\tscreen\t-`, `S\t30\tok\t${U1}`, "G\t21\tclaude", "K\t30\t0", "P\t30\tyes",
  ]);
  const send = (paneId) => {
    if (paneId !== PANE) return;
    typed = true;
    const saved = store.get(SAVED_KEY);
    const now = savedEntry({ paneId: PANE, session: "21" });
    store.set(SAVED_KEY, { ...saved, entries: saved.entries.map((entry) => (entry.tabId === TAB ? now : entry)) });
  };
  const { api, calls } = recordingApi(async () => result(typed ? running : restartOutput()), restartWorkspace(), { store, send });
  const page = fakePage();
  const settled = start(api, page.doc, page.win);
  await settled();
  box(page, `${TAB2}/0`).checked = false;
  click(page.nodes.offers, resumeButton(page));
  await settled();
  const steps = order(calls);
  const sent = steps.indexOf("panes.send");
  assert.deepEqual(steps.slice(sent + 1, sent + 3), [`storage.get ${SAVED_KEY}`, "tabs.switchTo"], "read, and no write");
  assert.deepEqual(store.get(SAVED_KEY).entries.map((entry) => [entry.conversationId, entry.state]), [[U1, "running"], [U2, "offered"]]);
});

test("a failed removal after a send does not stop the run: the page goes back, scans again and says so", async () => {
  let failures = 0;
  // The first write after the first send fails.
  const set = (key) => {
    if (key === SAVED_KEY && sends === 1 && failures === 0) {
      failures += 1;
      throw new Error("storage is full");
    }
  };
  let sends = 0;
  const { page, calls, store, settled } = await openAfterRestart({ set, send: () => void (sends += 1) });
  click(page.nodes.offers, resumeButton(page));
  await settled();
  assert.equal(failures, 1);
  assert.deepEqual(named(calls, "panes.send").map(([, pane]) => pane), [PANE, PANE2], "the run went on to the next pick");
  assert.equal(named(calls, "tabs.switchTo").length, 1, "the page went back to the Agents tab");
  assert.equal(named(calls, "exec").length, 4, "the load, two rechecks, and the refresh after the run");
  assert.deepEqual(store.get(SAVED_KEY).entries.map((entry) => entry.conversationId), [U1], "only the second removal was written");
  assert.ok(page.nodes.status.textContent.startsWith(`Resumed 2 of 2.\n${REMOVAL_FAILED}\nTerminals: 2.`), page.nodes.status.textContent);
  assert.equal(page.nodes.refresh.disabled, false);
});

// ---- the computer of the list ----

test("a scan with a new computer ID starts a new saved list, with that ID", async () => {
  // Muxy made a new server identity, for example because sessions/catalog.json was missing or could not be read. The list keeps the old
  // ID. Before the change, the tab left such a list untouched for good and said "another computer".
  const before = { ...beforeRestart(), local: REMOTE };
  const store = new Map([[SAVED_KEY, before]]);
  const { page, calls } = await openAfterRestart({ store });
  const saved = store.get(SAVED_KEY);
  assert.deepEqual([saved.local, saved.profile, saved.scriptMark], [LOCAL, "2", MARK], "the list has the new ID, the profile and the mark");
  assert.deepEqual(saved.entries, [], "the agents saved with the old ID are gone, so none is offered");
  assert.deepEqual(saved.panes, { [PANE]: `${TAB}/0`, [PANE2]: `${TAB2}/0` }, "the known panes start again from this scan");
  assert.equal(named(calls, "storage.set").filter(([, key]) => key === SAVED_KEY).length, 1);
  assert.equal(page.nodes.offers.children.length, 0, "no offer, and no note");
  // The next scan keeps the new list: an agent that runs now is saved under the new ID.
  const running = output([paneRecord(PANE, TAB, "21"), paneRecord(PANE2, TAB2, "22"), "F\t21\tbusy", "F\t22\tidle",
    `A\tclaude\t30\t-\t21\t${LOCAL}\tscreen\t-`, `S\t30\tok\t${U1}`, "G\t21\tclaude", "K\t30\t0", "P\t30\tyes"]);
  const { api } = recordingApi(async () => result(running), restartWorkspace(), { store });
  await start(api, fakePage().doc, {})();
  assert.deepEqual(store.get(SAVED_KEY).entries.map((entry) => [entry.server, entry.conversationId, entry.state]), [[LOCAL, U1, "running"]]);
});

test("a scan that does not know this computer (I is -) records nothing and shows no offers; the next scan with the ID records the list", async () => {
  const unknown = (text) => text.replace(`I\t2\t${LOCAL}`, "I\t2\t-");
  // A first use: nothing is stored yet.
  const { api, calls, store } = recordingApi(async (count) => result(count === 1 ? unknown(collectorOutput()) : collectorOutput()));
  const page = fakePage();
  const settled = start(api, page.doc, page.win);
  await settled();
  assert.equal(store.has(SAVED_KEY), false, "nothing recorded");
  assert.deepEqual(named(calls, "storage.set"), []);
  assert.equal(page.nodes.rows.children.length, 2, "the table of the panes still shows");
  page.nodes.refresh.listeners.click();
  await settled();
  const saved = store.get(SAVED_KEY);
  assert.deepEqual([saved.local, saved.profile, saved.scriptMark], [LOCAL, "2", MARK]);
  assert.deepEqual(saved.entries.map((entry) => [entry.conversationId, entry.state]), [[U1, "running"]]);
  // A stored list is not touched either, and no offer and no note show.
  const before = beforeRestart();
  const kept = new Map([[SAVED_KEY, before]]);
  const { api: again } = recordingApi(async () => result(unknown(restartOutput())), restartWorkspace(), { store: kept });
  const second = fakePage();
  await start(again, second.doc, second.win)();
  assert.deepEqual(kept.get(SAVED_KEY), before);
  assert.equal(second.nodes.offers.children.length, 0);
});

test("a refused scan during a run stops the run: no send, and every pick gets the notTyped note", async () => {
  // The load scan works. Then Muxy asks again for the scan of the first recheck, and the owner selects Cancel.
  const recorded = recordingApi(async (count) => {
    if (count === 2) throw new Error("exec: user denied consent for exec");
    return result(restartOutput());
  }, restartWorkspace(), { store: new Map([[SAVED_KEY, beforeRestart()]]) });
  const page = fakePage();
  const settled = start(recorded.api, page.doc, page.win);
  await settled();
  click(page.nodes.offers, resumeButton(page));
  await settled();
  assert.deepEqual(named(recorded.calls, ...TYPING), [["panes.focus", PANE], ["tabs.switchTo", AGENTS_TAB]], "one focus, no send");
  assert.equal(named(recorded.calls, "exec").length, 3, "the load, the refused recheck, and the refresh after the run");
  assert.ok(
    page.nodes.status.textContent.startsWith(`Resumed 0 of 2.\n1. api: ${RESUME_NOTES.notTyped}\n2. web: ${RESUME_NOTES.notTyped}\n`),
    page.nodes.status.textContent,
  );
  // Control: a recheck scan that fails for another reason skips only its pick, and the run goes on.
  const other = recordingApi(async (count) => {
    if (count === 2) throw new Error("connection refused");
    return result(restartOutput());
  }, restartWorkspace(), { store: new Map([[SAVED_KEY, beforeRestart()]]) });
  const otherPage = fakePage();
  const otherSettled = start(other.api, otherPage.doc, otherPage.win);
  await otherSettled();
  click(otherPage.nodes.offers, resumeButton(otherPage));
  await otherSettled();
  assert.deepEqual(named(other.calls, "panes.send"), [["panes.send", PANE2, `${CODEX_COMMAND}\r`]]);
  assert.ok(otherPage.nodes.status.textContent.startsWith(`Resumed 1 of 2.\n1. api: ${RESUME_NOTES.changed}\n`), otherPage.nodes.status.textContent);
});

test("the page's scan gives the list its computer, and a scan of the same computer updates it", async () => {
  const { api, store } = recordingApi(ok);
  const page = fakePage();
  await start(api, page.doc, page.win)();
  assert.equal(store.get(SAVED_KEY).local, LOCAL);
  const { store: after } = await openAfterRestart();
  assert.equal(after.get(SAVED_KEY).local, LOCAL);
  assert.deepEqual(after.get(SAVED_KEY).entries.map((entry) => entry.state), ["offered", "offered"]);
});

// ---- a list that was not kept current ----

test("an agent put on offer from a list without the current mark starts unticked, with a note, and can still be ticked", async () => {
  for (const mark of ["00000000", null]) {
    const store = new Map([[SAVED_KEY, { ...beforeRestart(), scriptMark: mark }]]);
    const { page, calls, settled } = await openAfterRestart({ store });
    assert.deepEqual(boxes(page).map((node) => [node.dataset.key, node.checked, node.disabled]), [[`${TAB}/0`, false, false], [`${TAB2}/0`, false, false]], String(mark));
    assert.deepEqual(cells(page.nodes.offers.children[2]).filter((text) => text === UNVERIFIED).length, 2);
    assert.equal(resumeButton(page).disabled, false);
    const saved = store.get(SAVED_KEY);
    assert.equal(saved.scriptMark, MARK);
    assert.deepEqual(saved.entries.map((entry) => [entry.state, entry.verified]), [["offered", false], ["offered", false]]);
    // A Refresh keeps them unticked: the flag stays with the entries.
    page.nodes.refresh.listeners.click();
    await settled();
    assert.deepEqual(boxes(page).map((node) => node.checked), [false, false]);
    // The owner ticks one, and it is typed.
    box(page, `${TAB2}/0`).checked = true;
    click(page.nodes.offers, resumeButton(page));
    await settled();
    assert.deepEqual(named(calls, "panes.send"), [["panes.send", PANE2, `${CODEX_COMMAND}\r`]]);
  }
});

test("a list that was kept current gives ticked offers with no flag, and an unverified line that can't be resumed shows both notes", async () => {
  const { page, store } = await openAfterRestart();
  assert.deepEqual(boxes(page).map((node) => node.checked), [true, true]);
  assert.ok(store.get(SAVED_KEY).entries.every((entry) => !Object.hasOwn(entry, "verified")));
  const stale = new Map([[SAVED_KEY, { ...beforeRestart([savedEntry({ sameFolder: "no" })]), scriptMark: null }]]);
  const { page: refused } = await openAfterRestart({ store: stale });
  assert.equal(cells(refused.nodes.offers.children[2])[5], `${OFFER_NOTES.folder} ${UNVERIFIED}`);
  // An agent that was already on offer before this scan is not flagged: the list was kept current up to the restart.
  const already = new Map([[SAVED_KEY, { ...beforeRestart([savedEntry({ state: "offered", renewedPaneId: PANE })]), panes: { [PANE]: `${TAB}/0` }, scriptMark: null }]]);
  const { page: kept } = await openAfterRestart({ store: already });
  assert.deepEqual(boxes(kept).map((node) => node.checked), [true]);
});

// ---- the live tab check ----

// The live tabs put PANE in tab 2, but the saved Muxy data still puts it in tab 1 (slot 0). The scan reads again after one second.
function movedWorkspace() {
  const workspace = restartWorkspace();
  workspace.panes[0] = { ...workspace.panes[0], tabID: TAB2 };
  workspace.tabs.p1 = [{ ...terminalTab(0, TAB, "api", PANE), paneIDs: [] }, { ...terminalTab(1, TAB2, "web", PANE2), paneIDs: [PANE2, PANE] }];
  return workspace;
}

test("an offer whose pane the live tabs put in another tab is shown as not resumable, with the note of its row", async () => {
  const { api } = recordingApi(async () => result(restartOutput()), movedWorkspace(), { store: new Map([[SAVED_KEY, beforeRestart()]]) });
  const page = fakePage();
  await start(api, page.doc, page.win)();
  assert.deepEqual(boxes(page).map((node) => [node.dataset.key, node.checked, node.disabled]), [[`${TAB}/0`, false, true], [`${TAB2}/0`, true, false]]);
  assert.equal(cells(page.nodes.offers.children[2])[5], NOTES.tabMismatch);
});

test("a recheck whose live tabs put the pane in another tab skips it with that note, and types nothing", async () => {
  const workspace = restartWorkspace();
  const moved = movedWorkspace();
  // While the pane is brought on screen, the owner drags it into the other tab.
  const focus = (paneId) => {
    if (paneId === PANE) Object.assign(workspace, { panes: moved.panes, tabs: moved.tabs });
  };
  const { api, calls } = recordingApi(async () => result(restartOutput()), workspace, { store: new Map([[SAVED_KEY, beforeRestart()]]), focus });
  const page = fakePage();
  const settled = start(api, page.doc, page.win);
  await settled();
  box(page, `${TAB2}/0`).checked = false;
  click(page.nodes.offers, resumeButton(page));
  await settled();
  assert.deepEqual(named(calls, "panes.send"), []);
  assert.ok(page.nodes.status.textContent.startsWith(`Resumed 0 of 1.\n1. api: ${NOTES.tabMismatch}\n`), page.nodes.status.textContent);
});

test("each tick box and each editor input has a name, and no column header is empty", async () => {
  const { page } = await openAfterRestart();
  assert.deepEqual(boxes(page).map((node) => node.attributes["aria-label"]), ["Resume Claude Code in 1. api", "Resume Codex in 2. web"]);
  assert.deepEqual(commandInputs(page).map((node) => node.attributes["aria-label"]), ["Config folder 1", "Command 1", "Config folder 2", "Command 2"]);
  const headers = (node) => findAll(node, (child) => child.tagName === "th").map((child) => child.textContent);
  assert.deepEqual(headers(page.nodes.offers), ["Resume", "Tab", "Agent", "Config folder", "Conversation ID", "Note", "Action"]);
  assert.deepEqual(headers(page.nodes.commands), ["Config folder", "Command", "Action"]);
  assert.ok(headers(page.nodes.rows).every((text) => text !== ""));
});

test("saving a bad commands list shows the message and writes nothing", async () => {
  const { api, calls } = recordingApi(ok);
  const page = fakePage();
  const settled = start(api, page.doc, page.win);
  await settled();
  type(page, commandInputs(page)[1], "claude --resume");
  click(page.nodes.commands, commandButton(page, "Save"));
  await settled();
  assert.equal(findAll(page.nodes.commands, (node) => node.className === "error")[0]?.textContent, "The command must contain {id}.");
  assert.deepEqual(named(calls, "storage.set").filter(([, key]) => key === COMMANDS_KEY), []);
  assert.equal(named(calls, "exec").length, 1);
  // The owner's text stays in the editor.
  assert.equal(commandInputs(page)[1].value, "claude --resume");
});

test("saving a good commands list writes it and scans again with it", async () => {
  const { api, calls, store } = recordingApi(ok);
  const page = fakePage();
  const settled = start(api, page.doc, page.win);
  await settled();
  click(page.nodes.commands, commandButton(page, "Remove"));
  click(page.nodes.commands, commandButton(page, "Add folder"));
  const inputs = commandInputs(page);
  assert.deepEqual(inputs.map((input) => input.value), ["~/.codex", "codex resume {id}", "", ""]);
  type(page, inputs[2], "~/.claude-work");
  type(page, inputs[3], "claude --resume {id}");
  click(page.nodes.commands, commandButton(page, "Save"));
  await settled();
  const list = [{ folder: "~/.codex", command: "codex resume {id}" }, { folder: "~/.claude-work", command: "claude --resume {id}" }];
  assert.deepEqual(store.get(COMMANDS_KEY), list);
  assert.deepEqual(named(calls, "exec").map(([, options]) => options.stdin), [collectInput(DEFAULT_COMMANDS), collectInput(list)]);
  assert.equal(findAll(page.nodes.commands, (node) => node.className === "error").length, 0);
});

test("Save during a scan writes nothing and asks to save again", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const { api, calls } = recordingApi(async () => {
    await gate;
    return result(collectorOutput());
  });
  const page = fakePage();
  const settled = start(api, page.doc, page.win);
  await tick();
  click(page.nodes.commands, commandButton(page, "Save"));
  assert.equal(
    findAll(page.nodes.commands, (node) => node.className === "error")[0]?.textContent,
    "Wait until the scan or the resume ends, then select Save.",
  );
  release();
  await settled();
  assert.deepEqual(named(calls, "storage.set").filter(([, key]) => key === COMMANDS_KEY), []);
  assert.equal(named(calls, "exec").length, 1);
});

test("an agent whose config folder has no row gets the no-resume-command note", async () => {
  const note = async (agents, commands) => {
    const store = new Map(commands ? [[COMMANDS_KEY, commands]] : []);
    const { api } = recordingApi(async () => result(collectorOutput({ agents })), WORKSPACE, { store });
    const page = fakePage();
    await start(api, page.doc, page.win)();
    return cells(page.nodes.rows.children[1])[5];
  };
  assert.equal(await note([AGENT, "K\t10\t-"]), NO_COMMAND, "no row matched");
  assert.equal(await note([AGENT]), NO_COMMAND, "no config row from the scan");
  assert.equal(await note([AGENT, "K\t10\t0"]), "", "row 0 is a good row");
  assert.equal(await note([AGENT, "K\t10\t0"], [{ folder: "~/.claude", command: "claude --resume" }]), NO_COMMAND, "the row is refused");
  assert.equal(await note([AGENT, "K\t10\t1"], [{ folder: "~/.claude", command: "claude --resume {id}" }]), NO_COMMAND, "no such row");
  const codex = `A\tcodex\t10\t-\t${SESSION}\t${LOCAL}\tscreen\t-`;
  const codexOutput = collectorOutput({ agents: [codex, "K\t10\t-"], provider: "codex" }).replace(`S\t10\tok\t${U1}\n`, "");
  const { api } = recordingApi(async () => result(codexOutput));
  const page = fakePage();
  await start(api, page.doc, page.win)();
  assert.equal(cells(page.nodes.rows.children[1])[5], `${NOTES.codexNoId} ${NO_COMMAND}`, "after the agent's own note");
});

test("hostile tab titles and folders in offers render as text", async () => {
  const store = new Map([
    [SAVED_KEY, beforeRestart([savedEntry({ configFolder: HOSTILE_FOLDER })])],
    [COMMANDS_KEY, [{ folder: HOSTILE_FOLDER, command: HOSTILE_TITLE }]],
  ]);
  const { page } = await openAfterRestart({ store, title: HOSTILE_TITLE });
  assert.ok(!page.created.includes("img") && !page.created.includes("script") && !page.created.includes("b"));
  assert.deepEqual(cells(page.nodes.offers.children[2]), [
    "", `1. ${HOSTILE_TITLE}`, "Claude Code", HOSTILE_FOLDER, U1, OFFER_NOTES.noCommand, "Dismiss",
  ]);
  assert.deepEqual(commandInputs(page).map((input) => input.value), [HOSTILE_FOLDER, HOSTILE_TITLE]);
  assert.equal(globalThis.hackedTitle ?? globalThis.hackedFolder ?? globalThis.hackedProject, undefined);
});

test("a scan that picks another Muxy data file or gives another computer ID starts a new saved list", async () => {
  // The reset rule: another profile, or another computer ID, than a list that has one.
  for (const [name, change] of [["another profile", { profile: "1" }], ["another computer", { local: REMOTE }], ["both", { profile: "1", local: REMOTE }]]) {
    const store = new Map([[SAVED_KEY, { ...beforeRestart(), ...change }]]);
    const { page } = await openAfterRestart({ store });
    const saved = store.get(SAVED_KEY);
    assert.deepEqual([saved.profile, saved.local, saved.scriptMark], ["2", LOCAL, MARK], name);
    assert.deepEqual(saved.entries, [], name);
    assert.deepEqual(saved.panes, { [PANE]: `${TAB}/0`, [PANE2]: `${TAB2}/0` }, name);
    assert.equal(page.nodes.offers.children.length, 0, name);
  }
  // A list with no profile and no computer yet, or with the same ones, is kept and updated.
  for (const [name, change] of [["the same", {}], ["none yet", { profile: null, local: null }]]) {
    const store = new Map([[SAVED_KEY, { ...beforeRestart(), ...change }]]);
    await openAfterRestart({ store });
    const saved = store.get(SAVED_KEY);
    assert.deepEqual([saved.profile, saved.local], ["2", LOCAL], name);
    assert.deepEqual(saved.entries.map((entry) => entry.state), ["offered", "offered"], name);
  }
});
