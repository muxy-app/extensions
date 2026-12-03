import { test } from "node:test";
import assert from "node:assert/strict";
import { start } from "../dist/src/app.js";
import { COLLECT_SCRIPT } from "../dist/src/collect.js";
import { SCAN_TIMEOUT_MS, scan } from "../dist/src/host.js";
import { FILE_NOTES, NOTES, SOURCES } from "../dist/src/scan.js";

const HOSTILE_TITLE = '<img src=x onerror="globalThis.hackedTitle=1">';
const HOSTILE_FOLDER = '<script>globalThis.hackedFolder=1</script>';
const HOSTILE_PROJECT = '<b onmouseover="globalThis.hackedProject=1">p</b>';
const SESSION = "9007199254740993";
const LOCAL = "a".repeat(32);
const PANE = "c".repeat(32);
const PANE2 = "d".repeat(32);
const TAB = "b".repeat(32);
const TAB2 = "e".repeat(32);
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";

class FakeElement {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.dataset = {};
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
}

function fakePage() {
  const created = [];
  const nodes = { status: new FakeElement("p"), rows: new FakeElement("div"), refresh: new FakeElement("button") };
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
    "V\t5",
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

function recordingApi(execBehavior, workspace = WORKSPACE) {
  const calls = [];
  const allowed = {
    projects: { list: async () => workspace.projects },
    panes: { list: async () => workspace.panes },
    tabs: { list: async ({ project }) => workspace.tabs[project] ?? [] },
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
  return { api, calls };
}

const result = (stdout, extra = {}) => ({ stdout, stderr: "", exitCode: 0, timedOut: false, truncated: false, ...extra });
const ok = async () => result(collectorOutput());
const EXPECTED_CALLS = [
  ["projects.list"],
  ["panes.list"],
  ["tabs.list", { project: "p1" }],
  ["exec", { shell: COLLECT_SCRIPT, timeoutMs: SCAN_TIMEOUT_MS }],
];

function cells(node) {
  return node.tagName === "td" ? [node.textContent] : node.children.flatMap(cells);
}

test("load: the page makes exactly the allowed read calls and the fixed collector call", async () => {
  const { api, calls } = recordingApi(ok);
  const page = fakePage();
  await start(api, page.doc, page.win)();
  assert.deepEqual(calls, EXPECTED_CALLS);
  assert.equal(page.doc.body.dataset.done, "1");
  assert.equal(page.win.agentRows.length, 1);
  assert.equal(page.win.agentRows[0].sessionId, SESSION);
  assert.equal(page.win.agentRows[0].conversationId, U1);
  assert.equal(page.nodes.status.textContent, "Terminals: 1. With an agent: 1. IDs from a session file: 1. IDs that can be old: 0.");
});

test("refresh makes the same calls again, in the same order", async () => {
  const { api, calls } = recordingApi(ok);
  const page = fakePage();
  await start(api, page.doc, page.win)();
  page.nodes.refresh.listeners.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(calls, [...EXPECTED_CALLS, ...EXPECTED_CALLS]);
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
  const outcome = await scan(api, async () => (waited += 1));
  assert.equal(waited, 1);
  assert.equal(calls.filter(([name]) => name === "exec").length, 2);
  assert.equal(outcome.error, null);
  assert.equal(outcome.rows[0].conversationId, U1);
});

test("the host scans a second time when the saved tab does not match", async () => {
  const moved = collectorOutput({ panes: [[PANE, TAB2, SESSION]] });
  const { api, calls } = recordingApi(async (count) => result(count === 1 ? moved : collectorOutput()));
  const outcome = await scan(api, async () => {});
  assert.equal(calls.filter(([name]) => name === "exec").length, 2);
  assert.equal(outcome.rows[0].conversationId, U1);
});

test("the host does not scan again after a good result", async () => {
  const { api, calls } = recordingApi(ok);
  await scan(api, async () => assert.fail("no wait expected"));
  assert.equal(calls.filter(([name]) => name === "exec").length, 1);
});

for (const [name, behavior, message] of [
  ["denied", async () => { throw new Error(HOSTILE_TITLE); }, "Muxy did not allow it"],
  ["timed out", async () => result("", { timedOut: true }), "took too long"],
  ["truncated", async () => result("V\t5\n", { truncated: true }), "too large"],
  ["failed", async () => result("", { stderr: HOSTILE_TITLE, exitCode: 2 }), "failed"],
  ["unfinished", async () => result("V\t5\n"), "did not finish"],
  ["malformed", async () => result(`V\t5\n${HOSTILE_TITLE}\nZ\tend\n`), "not in the expected format"],
  ["partly failed", async () => result("V\t5\nX\tps\nZ\tend\n"), "Part of the scan failed"],
]) {
  test(`exec ${name}: the page shows a note, no rows and no raw output`, async () => {
    const { api, calls } = recordingApi(behavior);
    const page = fakePage();
    await start(api, page.doc, page.win)();
    for (const call of calls) assert.ok(EXPECTED_CALLS.some((expected) => JSON.stringify(expected) === JSON.stringify(call)));
    assert.ok(page.nodes.status.textContent.includes(message), page.nodes.status.textContent);
    assert.ok(!page.nodes.status.textContent.includes(HOSTILE_TITLE));
    assert.equal(page.nodes.rows.children.length, 0);
    assert.equal(page.doc.body.dataset.done, "1");
  });
}
