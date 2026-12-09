import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FILE_NOTES, LOCK_NOTES, NOTES, RESUMABLE_SOURCES, SOURCES, buildRows, isSessionId, paneAgent, parseCollect, parseJsonLossless, resolveSession,
} from "../src/scan.js";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-7333-8333-333333333333";
const U4 = "44444444-4444-7444-8444-444444444444";
const BIG = "9007199254740993";
const BIG_NEXT = "9007199254740994";
const H = (c) => c.repeat(32);
const LOCAL = H("a");
const REMOTE = H("b");
const P = { p1: H("1"), p2: H("2"), w2: H("3") };
const T = { t1: H("4"), t2: H("5"), t3: H("6"), t4: H("7"), t5: H("8"), t9: H("9"), tx: H("0") };
const N = { a: H("c"), b: H("d"), c: H("e"), d: H("f"), e: "e".repeat(31) + "0", f: "f".repeat(31) + "0", g: "a".repeat(31) + "1", s: "a".repeat(31) + "2", u: "a".repeat(31) + "3", h: "a".repeat(31) + "4", zz: "a".repeat(31) + "5" };

test("lossless JSON keeps two adjacent session IDs above 2^53 different", () => {
  const value = parseJsonLossless(`{"a":${BIG},"b":${BIG_NEXT},"c":null,"d":42,"e":"${BIG}0","f":[-1.5e3,${BIG}]}`);
  assert.equal(value.a, BIG);
  assert.equal(value.b, BIG_NEXT);
  assert.equal(value.c, null);
  assert.equal(value.d, 42);
  assert.equal(value.e, `${BIG}0`);
  assert.deepEqual(value.f, [-1500, BIG]);
  assert.notEqual(String(JSON.parse(BIG)), BIG, "control: plain JSON.parse loses digits");
});

test("session IDs must be canonical u64 values", () => {
  assert.deepEqual(
    ["1", BIG, "18446744073709551615", "0", "01", "18446744073709551616", "1a", ""].map(isSessionId),
    [true, true, true, false, false, false, false, false],
  );
});

test("the record parser accepts a valid stream", () => {
  const scan = parseCollect(
    [
      "V\t6", "D\t1\tok", `I\t1\t${LOCAL}`, `M\t1\t${N.a}\t${T.t1}\t${LOCAL}\t5`, "D\t2\ttoo-large",
      `A\tclaude\t10\t-\t5\t${LOCAL}\tscreen\t-`, `A\tcodex\t20\t-\t6\t${LOCAL}\tscreen\t${U1}`, `S\t10\tok\t${U2}`,
      "G\t5\tclaude", "W\t10", "R\t10", "X\tps", "Z\tend",
    ].join("\n") + "\n",
  );
  assert.equal(scan.unknownLines, 0);
  assert.equal(scan.profiles.get("1").panes.get(N.a).session, "5");
  assert.equal(scan.agents[0].launch, null);
  assert.equal(scan.agents[1].launch, U1);
  assert.deepEqual([...scan.activity], [["5", "claude"]]);
  assert.deepEqual(scan.sessionFiles.get(10), { status: "ok", id: U2 });
  assert.deepEqual([...scan.changed], [10]);
  assert.deepEqual([...scan.conflicts], [10]);
  assert.deepEqual(scan.errors, ["ps"]);
});

test("the parser accepts K and F records, and rejects K for a pid that is not an agent", () => {
  const agent = `A\tclaude\t10\t-\t5\t${LOCAL}\tscreen\t-`;
  const codex = `A\tcodex\t20\t-\t6\t${LOCAL}\tscreen\t-`;
  const scan = parseCollect(["V\t6", agent, codex, "K\t10\t1", "K\t20\t-", "F\t5\tbusy", "F\t6\tidle", "F\t7\tidle", "Z\tend"].join("\n") + "\n");
  assert.equal(scan.unknownLines, 0);
  assert.deepEqual([...scan.configRows], [[10, 1], [20, null]]);
  assert.deepEqual([...scan.terminals], [["5", "busy"], ["6", "idle"], ["7", "idle"]]);
  const none = parseCollect("V\t6\nZ\tend\n");
  assert.deepEqual([none.unknownLines, none.configRows.size, none.terminals.size], [0, 0, 0]);
  // The list holds at most 64 folders, so the rows are 0 to 63.
  for (const row of ["0", "9", "10", "63"]) assert.equal(parseCollect(`V\t6\n${agent}\nK\t10\t${row}\nZ\tend\n`).configRows.get(10), Number(row));
  const head = ["V\t6", agent];
  // The last line is the defect: the lines before it are a valid stream.
  const last = {
    "a duplicate K": [...head, "K\t10\t1", "K\t10\t2"],
    "a K for a process that is not an agent": [...head, "K\t40\t1"],
    "a K with a row that is not a number": [...head, "K\t10\tx"],
    "a K with a leading zero row": [...head, "K\t10\t01"],
    "a K with a negative row": [...head, "K\t10\t-1"],
    "a K with a row above the list limit": [...head, "K\t10\t64"],
    "a K with an empty row": [...head, "K\t10\t"],
    "a K with a bad pid": [...head, "K\t010\t1"],
    "a short K": [...head, "K\t10"],
    "a long K": [...head, "K\t10\t1\textra"],
    "a duplicate F": [...head, "F\t5\tidle", "F\t5\tbusy"],
    "an F with a bad session": [...head, "F\t05\tidle"],
    "an F with a session above u64": [...head, "F\t18446744073709551616\tidle"],
    "an F with an unknown state": [...head, "F\t5\tsleeping"],
    "an F with an inherited key as state": [...head, "F\t5\ttoString"],
    "a short F": [...head, "F\t5"],
    "a long F": [...head, "F\t5\tidle\textra"],
    "a K after Z": [...head, "Z\tend", "K\t10\t1"],
  };
  const accepts = (lines) => parseCollect(lines.join("\n") + "\n").unknownLines === 0;
  for (const [name, lines] of Object.entries(last)) {
    assert.ok(accepts(lines.slice(0, -1)), `control for ${name}`);
    assert.ok(!accepts(lines), name);
  }
});

test("the parser accepts L and P records, and rejects L for a Claude pid", () => {
  const claude = `A\tclaude\t10\t-\t5\t${LOCAL}\tscreen\t-`;
  const codex = `A\tcodex\t20\t-\t6\t${LOCAL}\tscreen\t-`;
  const fork = `A\tcodex\t30\t-\t7\t${LOCAL}\tfork\t-`;
  const head = ["V\t6", claude, codex, fork];
  const scan = parseCollect([...head, `L\t20\tok\t${U3}`, `L\t30\tnone`, "P\t10\tyes", "P\t20\tno", "P\t30\tunknown", "Z\tend"].join("\n") + "\n");
  assert.equal(scan.unknownLines, 0);
  assert.deepEqual([...scan.codexLocks], [[20, { status: "ok", id: U3 }], [30, { status: "none" }]]);
  assert.deepEqual([...scan.sameFolder], [[10, "yes"], [20, "no"], [30, "unknown"]]);
  for (const status of ["none", "many", "unknown-home", "failed"]) {
    const result = parseCollect([...head, `L\t20\t${status}`, "Z\tend"].join("\n") + "\n");
    assert.deepEqual([result.unknownLines, result.codexLocks.get(20)], [0, { status }], status);
  }
  const none = parseCollect("V\t6\nZ\tend\n");
  assert.deepEqual([none.unknownLines, none.codexLocks.size, none.sameFolder.size], [0, 0, 0]);
  // The last line is the defect: the lines before it are a valid stream.
  const last = {
    "an L for a Claude agent": [...head, "L\t10\tnone"],
    "an L for a process that is not an agent": [...head, "L\t40\tnone"],
    "a duplicate L": [...head, "L\t20\tnone", "L\t20\tmany"],
    "an L ok without an ID": [...head, "L\t20\tok"],
    "an L ok with a bad ID": [...head, "L\t20\tok\tx"],
    "an L ok with an upper-case ID": [...head, "L\t20\tok\tABCDEF12-3333-7333-8333-333333333333"],
    "an L ok with a path": [...head, "L\t20\tok\t/tmp/x"],
    "an L ok with a long field": [...head, `L\t20\tok\t${U3}\textra`],
    "an L with an ID that is not ok": [...head, `L\t20\tnone\t${U3}`],
    "an L with an unknown status": [...head, "L\t20\tsomething"],
    "an L with an inherited key as status": [...head, "L\t20\ttoString"],
    "an L with the status of an S record": [...head, "L\t20\tmissing"],
    "a short L": [...head, "L\t20"],
    "an L with a bad pid": [...head, "L\t020\tnone"],
    "an L after Z": [...head, "Z\tend", "L\t20\tnone"],
    "a P for a process that is not an agent": [...head, "P\t40\tyes"],
    "a duplicate P": [...head, "P\t10\tyes", "P\t10\tno"],
    "a P with a value that is not yes, no or unknown": [...head, "P\t10\tmaybe"],
    "a P with a number, as in version 3": [...head, "P\t10\t9"],
    "a P with an inherited key as value": [...head, "P\t10\ttoString"],
    "a P with an upper-case value": [...head, "P\t10\tYES"],
    "a short P": [...head, "P\t10"],
    "a long P": [...head, "P\t10\tyes\textra"],
    "a P with a bad pid": [...head, "P\t010\tyes"],
    "a P after Z": [...head, "Z\tend", "P\t10\tyes"],
  };
  const accepts = (lines) => parseCollect(lines.join("\n") + "\n").unknownLines === 0;
  for (const [name, lines] of Object.entries(last)) {
    assert.ok(accepts(lines.slice(0, -1)), `control for ${name}`);
    assert.ok(!accepts(lines), name);
  }
});

test("a Claude ID keeps its spelling, because the transcript file has the same spelling", () => {
  const upper = "A1234567-B123-4123-8123-C123456789AB";
  const scan = parseCollect(["V\t6", `A\tclaude\t10\t-\t5\t${LOCAL}\tscreen\t-`, `S\t10\tok\t${upper}`, "Z\tend"].join("\n") + "\n");
  assert.equal(scan.unknownLines, 0);
  assert.deepEqual(scan.sessionFiles.get(10), { status: "ok", id: upper });
});

test("the record parser rejects bad, duplicate, missing and out-of-order records", () => {
  const head = ["V\t6", "D\t1\tok", `I\t1\t${LOCAL}`];
  const agent = `A\tclaude\t10\t-\t5\t${LOCAL}\tscreen\t-`;
  const codex = `A\tcodex\t20\t-\t5\t${LOCAL}\tscreen\t-`;
  // The last line is the defect: the lines before it are a valid stream.
  const last = {
    "two V records": ["V\t6", "V\t6"],
    "a record after Z": ["V\t6", "Z\tend", "X\tps"],
    "a duplicate D": [...head, "D\t1\tok"],
    "an I without D ok": ["V\t6", "D\t1\tbad-json", `I\t1\t${LOCAL}`],
    "a duplicate I": [...head, `I\t1\t${LOCAL}`],
    "a duplicate M": [...head, `M\t1\t${N.a}\t${T.t1}\t${LOCAL}\t5`, `M\t1\t${N.a}\t${T.t1}\t${LOCAL}\t6`],
    "an M with session 0": [...head, `M\t1\t${N.a}\t${T.t1}\t${LOCAL}\t0`],
    "an M with a short pane ID": [...head, `M\t1\tabc\t${T.t1}\t${LOCAL}\t5`],
    "a duplicate A": ["V\t6", agent, agent],
    "an A with a leading zero session": ["V\t6", `A\tclaude\t10\t-\t05\t${LOCAL}\tscreen\t-`],
    "an A with a session above u64": ["V\t6", `A\tclaude\t10\t-\t18446744073709551616\t${LOCAL}\tscreen\t-`],
    "an A with an ID for Claude": ["V\t6", `A\tclaude\t10\t-\t5\t${LOCAL}\tscreen\t${U1}`],
    "an A with a bad launch ID": ["V\t6", `A\tcodex\t20\t-\t5\t${LOCAL}\tscreen\tgggggggg-BBBB-4CCC-8DDD-EEEEEEEEEEEE`],
    "an A with an upper-case launch ID for Codex": ["V\t6", `A\tcodex\t20\t-\t5\t${LOCAL}\tscreen\tAAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE`],
    "an A with a Codex role for Claude": ["V\t6", `A\tclaude\t10\t-\t5\t${LOCAL}\tfork\t-`],
    "an A with the batch role for Claude": ["V\t6", `A\tclaude\t10\t-\t5\t${LOCAL}\tbatch\t-`],
    "an A with the batch role for Codex": ["V\t6", `A\tcodex\t20\t-\t5\t${LOCAL}\tbatch\t-`],
    "an A with a role that no agent has": ["V\t6", `A\tcodex\t20\t-\t5\t${LOCAL}\tapp-server\t-`],
    "an A with a bad server": ["V\t6", `A\tclaude\t10\t-\t5\tabc\tscreen\t-`],
    "an A with an inherited key as kind": ["V\t6", `A\tconstructor\t10\t-\t5\t${LOCAL}\tscreen\t-`],
    "an A with __proto__ as kind": ["V\t6", `A\t__proto__\t10\t-\t5\t${LOCAL}\tscreen\t-`],
    "a D with an unknown status": ["V\t6", "D\t1\tsomething"],
    "an X with an unknown reason": ["V\t6", "X\tsomething"],
    "a short A": ["V\t6", "A\tclaude\t1\t2"],
    "a duplicate S": ["V\t6", agent, "S\t10\tmissing", "S\t10\tmissing"],
    "an S with an inherited key as status": ["V\t6", agent, "S\t10\ttoString"],
    "an S ok without an ID": ["V\t6", agent, "S\t10\tok"],
    "an S ok with a bad ID": ["V\t6", agent, "S\t10\tok\tx"],
    "an S with an unknown status": ["V\t6", agent, "S\t10\tsomething"],
    "an S for a process that is not an agent": ["V\t6", agent, `S\t40\tok\t${U1}`],
    "an S for a Codex agent": ["V\t6", codex, `S\t20\tok\t${U1}`],
    "a duplicate R": ["V\t6", agent, "R\t10", "R\t10"],
    "an R for a process that is not an agent": ["V\t6", agent, "R\t40"],
    "a duplicate W": ["V\t6", agent, "W\t10", "W\t10"],
    "a W for a process that is not an agent": ["V\t6", agent, "W\t40"],
    "an A with a parent that is not an agent": ["V\t6", `A\tclaude\t10\t8\t5\t${LOCAL}\tscreen\t-`],
    "a Q record of version 3": ["V\t6", codex, "Q\t20\tscreen"],
    "a C record of version 3": ["V\t6", codex, `C\t20\t${U1}`],
    "a duplicate G": ["V\t6", agent, "G\t5\tclaude", "G\t5\tcodex"],
    "a G with an unknown provider": ["V\t6", agent, "G\t5\tPi"],
    "a G with a bad session": ["V\t6", agent, "G\t05\tclaude"],
    "a G for a session without an agent": ["V\t6", agent, "G\t7\tclaude"],
    "an unknown record": ["V\t6", "garbage"],
  };
  const accepts = (lines) => parseCollect(lines.join("\n") + "\n").unknownLines === 0;
  for (const [name, lines] of Object.entries(last)) {
    assert.ok(accepts(lines.slice(0, -1)), `control for ${name}`);
    assert.ok(!accepts(lines), name);
  }
  const other = {
    "a record before V": ["D\t1\tbad-json", "V\t6"],
    "a D ok without I": ["V\t6", "D\t1\tok"],
    "an M before I": ["V\t6", "D\t1\tok", `M\t1\t${N.a}\t${T.t1}\t${LOCAL}\t5`, `I\t1\t${LOCAL}`],
  };
  for (const [name, lines] of Object.entries(other)) assert.ok(!accepts(lines), name);
});

function stream({
  profiles, agents = [], files = [], locks = [], configRows = [], sameFolder = [], changed = [], conflicts = [], errors = [], activity, version = "6", end = true,
}) {
  const lines = [`V\t${version}`];
  for (const p of profiles) {
    lines.push(`D\t${p.index}\tok`, `I\t${p.index}\t${p.local}`);
    for (const [pane, tab, server, session] of p.panes) lines.push(`M\t${p.index}\t${N[pane]}\t${T[tab]}\t${server}\t${session ?? "-"}`);
  }
  for (const a of agents) {
    lines.push(["A", a.kind, a.pid, agents.some((other) => other.pid === a.ppid) ? a.ppid : "-", a.session, a.server ?? LOCAL, a.role ?? "screen", a.launch ?? "-"].join("\t"));
  }
  for (const f of files) lines.push(["S", ...f].join("\t"));
  for (const l of locks) lines.push(["L", ...l].join("\t"));
  for (const [pid, row] of configRows) lines.push(`K\t${pid}\t${row ?? "-"}`);
  for (const [pid, value] of sameFolder) lines.push(`P\t${pid}\t${value}`);
  // By default, the Muxy server sees the first agent of each session.
  const seen = activity ?? [...new Map([...agents].reverse().map((a) => [a.session, a.kind]))];
  for (const [session, provider] of seen) lines.push(`G\t${session}\t${provider}`);
  for (const pid of conflicts) lines.push(`W\t${pid}`);
  for (const pid of changed) lines.push(`R\t${pid}`);
  for (const error of errors) lines.push(`X\t${error}`);
  if (end) lines.push("Z\tend");
  return parseCollect(lines.join("\n") + "\n");
}

function pane(id, tab, worktree = "p1", project = "p1") {
  return { id: N[id], tabID: T[tab], projectID: P[project], worktreeID: P[worktree], title: `title ${id}`, workingDirectory: `/work/${id}` };
}

function apiTab(index, tab, paneIDs) {
  return { index, id: T[tab], kind: "terminal", title: `tab ${index}`, customTitle: null, paneIDs: paneIDs.map((id) => N[id] ?? id) };
}

const SAVED = [
  ["a", "t1", LOCAL, BIG],
  ["b", "t1", LOCAL, BIG_NEXT],
  ["c", "t2", LOCAL, "100"],
  ["d", "t3", LOCAL, "200"],
  ["e", "t4", REMOTE, "300"],
  ["f", "t4", LOCAL, null],
  ["g", "t5", LOCAL, "400"],
  ["s", "t5", LOCAL, "500"],
  ["u", "t5", "-", "600"],
];

const AGENTS = () => [
  { kind: "claude", pid: 10, ppid: 9, session: BIG },
  { kind: "claude", pid: 11, ppid: 10, session: BIG },
  { kind: "claude", pid: 20, ppid: 19, session: BIG_NEXT },
  { kind: "codex", pid: 30, ppid: 29, session: "100" },
  { kind: "claude", pid: 60, ppid: 59, session: "300", server: REMOTE },
  { kind: "claude", pid: 70, ppid: 69, session: "400", server: REMOTE },
  { kind: "claude", pid: 80, ppid: 79, session: "600" },
];

function world(extra = {}) {
  const projects = [{ id: P.p1, name: "Alpha" }, { id: P.p2, name: "Beta" }];
  const panes = [
    pane("e", "t4", "p2", "p2"),
    pane("a", "t1"),
    pane("b", "t1"),
    pane("c", "t2"),
    pane("d", "t3", "w2", "p1"),
    pane("f", "t4", "p2", "p2"),
    pane("g", "t5", "p2", "p2"),
    pane("s", "t5", "p2", "p2"),
    pane("u", "t5", "p2", "p2"),
    pane("h", "t9", "p2", "p2"),
  ];
  const tabsByWorktree = new Map([
    [P.p1, [apiTab(1, "t2", ["c"]), apiTab(0, "t1", ["a", "browser-pane", "b"])]],
    [P.w2, [apiTab(0, "t3", ["d"])]],
    [P.p2, [apiTab(0, "t4", ["e", "f"]), apiTab(1, "t5", ["g", "s", "u"])]],
  ]);
  const scan = stream({
    profiles: [
      { index: "1", local: LOCAL, panes: [["zz", "tx", LOCAL, "1"]] },
      { index: "2", local: LOCAL, panes: SAVED },
    ],
    agents: extra.agents ?? AGENTS(),
    files: [["10", "missing"], ["11", "ok", U1], ["20", "ok", U2]],
    ...extra,
  });
  return { projects, panes, tabsByWorktree, scan };
}

const rowOf = (input, id) => buildRows(input).rows.find((row) => row.paneId === N[id]);
const withAgents = (change) => {
  const agents = AGENTS();
  change(agents);
  return agents;
};

test("rows follow project order, root worktree first, then tab index and pane order", () => {
  const { rows, error, profile } = buildRows(world());
  assert.equal(error, null);
  assert.equal(profile, "2");
  assert.deepEqual(rows.map((row) => row.paneId), ["a", "b", "c", "d", "e", "f", "g", "s", "u", "h"].map((id) => N[id]));
  assert.equal(rows.at(-1).group, "other");
  assert.deepEqual(rows.slice(0, 4).map((row) => row.tabIndex), [0, 0, 1, 0]);
  assert.equal(rows[1].paneIndex, 1, "the browser pane between a and b is not counted");
  assert.equal(rows[1].paneCount, 2);
});

test("a Claude process without a session file is not an agent next to one with a session file", () => {
  const a = rowOf(world(), "a");
  assert.equal(a.provider, "claude");
  assert.equal(a.conversationId, U1);
  assert.equal(a.idSource, SOURCES.sessionFile);
  assert.equal(a.note, null);
  const wrapper = rowOf(world({ files: [["10", "ok", U2], ["11", "not-interactive"]] }), "a");
  assert.deepEqual([wrapper.conversationId, wrapper.note, wrapper.candidates], [U2, null, []]);
});

test("a Claude process without a session file is not an agent next to a Codex agent", () => {
  const agents = withAgents((list) => list.push({ kind: "claude", pid: 31, ppid: 30, session: "100" }));
  for (const files of [[["31", "missing"]], [["31", "not-interactive"]]]) {
    const c = rowOf(world({ agents, files }), "c");
    assert.deepEqual([c.provider, c.note, c.candidates], ["codex", NOTES.codexNoId, []]);
  }
  const both = rowOf(world({ agents, files: [["31", "ok", U2]] }), "c");
  assert.deepEqual(both.candidates.map((item) => [item.provider, item.conversationId]), [["codex", null], ["claude", U2]]);
});

test("a Claude process and its child with two different session files give no ID", () => {
  const files = rowOf(world({ files: [["10", "ok", U3], ["11", "ok", U2]] }), "a");
  assert.equal(files.conversationId, null);
  assert.equal(files.note, NOTES.manyIds);
  const same = rowOf(world({ files: [["10", "ok", U3], ["11", "ok", U3]] }), "a");
  assert.equal(same.conversationId, U3);
  // Two spellings of one ID are two conversations on a case-sensitive volume.
  const spelling = rowOf(world({ files: [["10", "ok", "A1234567-B123-4123-8123-C123456789AB"], ["11", "ok", "a1234567-b123-4123-8123-c123456789ab"]] }), "a");
  assert.equal(spelling.conversationId, null);
  assert.equal(spelling.note, NOTES.manyIds);
});

test("a session file that the collector did not accept gives no ID and says why", () => {
  for (const status of ["missing", "other-process", "not-interactive", "bad-id", "bad-json", "symlink", "unknown-config", "folder-changed", "stale"]) {
    const b = rowOf(world({ files: [["20", status]] }), "b");
    assert.deepEqual([b.provider, b.conversationId, b.idSource, b.note], ["claude", null, null, FILE_NOTES[status]], status);
  }
  assert.equal(rowOf(world({ files: [] }), "b").note, FILE_NOTES.missing);
});

test("an agent is shown only if the Muxy server sees the same agent in the terminal", () => {
  for (const activity of [[], [[BIG_NEXT, "other"]], [[BIG_NEXT, "codex"]], [[BIG, "claude"]]]) {
    const b = rowOf(world({ activity }), "b");
    assert.deepEqual([b.provider, b.conversationId, b.candidates, b.note], [null, null, [], NOTES.unconfirmed]);
    assert.ok(!/suspended/.test(b.note), "a suspended agent is not in the list, so its row says No agent");
  }
  const silent = rowOf(world({ activity: [[BIG_NEXT, "unknown"]] }), "b");
  assert.deepEqual([silent.provider, silent.conversationId, silent.note], [null, null, NOTES.noAnswer]);
  assert.equal(rowOf(world({ activity: [[BIG_NEXT, "claude"]] }), "b").conversationId, U2);
  const codex = (provider) => rowOf(world({ agents: withAgents((list) => (list[3].launch = U4)), activity: [["100", provider]] }), "c");
  assert.equal(codex("codex").conversationId, U4);
  assert.deepEqual([codex("claude").provider, codex("claude").conversationId, codex("claude").note], [null, null, NOTES.unconfirmed]);
});

test("with two agents in one terminal, the Muxy server must see one of them", () => {
  const agents = withAgents((list) => list.push({ kind: "codex", pid: 50, ppid: 9, session: BIG, launch: U4 }));
  for (const provider of ["claude", "codex"]) assert.equal(rowOf(world({ agents, activity: [[BIG, provider]] }), "a").candidates.length, 2);
  const none = rowOf(world({ agents, activity: [[BIG, "other"]] }), "a");
  assert.deepEqual([none.candidates, none.note], [[], NOTES.unconfirmed]);
  // A process that is not used does not confirm the others.
  const hidden = rowOf(world({ agents: withAgents((list) => list.push({ kind: "claude", pid: 31, ppid: 30, session: "100" })), activity: [["100", "claude"]], files: [["31", "missing"]] }), "c");
  assert.deepEqual([hidden.provider, hidden.note], [null, NOTES.unconfirmed]);
  const gone = rowOf(world({ changed: [20], activity: [[BIG_NEXT, "claude"]] }), "b");
  assert.equal(gone.note, NOTES.changed);
});

test("Codex without a lock ID gets the launch-time ID", () => {
  const launch = rowOf(world({ agents: withAgents((list) => (list[3].launch = U4)) }), "c");
  assert.equal(launch.provider, "codex");
  assert.equal(launch.conversationId, U4);
  assert.equal(launch.idSource, SOURCES.launch);
  assert.equal(launch.note, null);
  const none = rowOf(world(), "c");
  assert.equal(none.provider, "codex");
  assert.equal(none.conversationId, null);
  assert.equal(none.idSource, null);
  assert.equal(none.note, NOTES.codexNoId);
});

test("a Codex lock ID wins over the command-line ID, with source lock file", () => {
  assert.equal(SOURCES.lockFile, "lock file");
  const launched = withAgents((list) => (list[3].launch = U1));
  const c = rowOf(world({ agents: launched, locks: [[30, "ok", U3]] }), "c");
  assert.deepEqual([c.provider, c.conversationId, c.idSource, c.note], ["codex", U3, SOURCES.lockFile, null]);
  const control = rowOf(world({ agents: launched }), "c");
  assert.deepEqual([control.conversationId, control.idSource], [U1, SOURCES.launch], "control: no lock, so the launch ID shows");
  // The lock also beats the launch ID when the two are in a Codex agent and its child.
  const chain = (parent, child) =>
    withAgents((list) => {
      Object.assign(list[3], parent);
      list.push({ kind: "codex", pid: 31, ppid: 30, session: "100", ...child });
    });
  const shown = (agents, locks) => {
    const c = rowOf(world({ agents, locks }), "c");
    return [c.conversationId, c.idSource, c.note, c.pid];
  };
  assert.deepEqual(shown(chain({ launch: U1 }, {}), [[31, "ok", U3]]), [U3, SOURCES.lockFile, null, 31]);
  assert.deepEqual(shown(chain({}, { launch: U1 }), [[30, "ok", U3]]), [U3, SOURCES.lockFile, null, 30]);
  assert.deepEqual(shown(chain({ launch: U1 }, { launch: U4 }), [[31, "ok", U3]]), [U3, SOURCES.lockFile, null, 31]);
  assert.deepEqual(shown(chain({ launch: U1 }, { launch: U4 }), []), [null, null, NOTES.manyIds, 30], "control: two launch IDs tie");
  // Two lock IDs tie, as two session files do.
  assert.deepEqual(shown(chain({}, {}), [[30, "ok", U3], [31, "ok", U4]]), [null, null, NOTES.manyIds, 30]);
  assert.deepEqual(shown(chain({}, {}), [[30, "ok", U3], [31, "ok", U3]]), [U3, SOURCES.lockFile, null, 30]);
  assert.deepEqual(shown(chain({}, {}), [[30, "ok", U3], [31, "many"]]), [U3, SOURCES.lockFile, null, 30]);
  // With two independent agents in one terminal, each candidate keeps its own source.
  const both = withAgents((list) => list.push({ kind: "codex", pid: 50, ppid: 9, session: BIG, launch: U4 }));
  const a = rowOf(world({ agents: both, locks: [[50, "ok", U3]], files: [["10", "missing"], ["11", "ok", U2]] }), "a");
  assert.deepEqual(
    a.candidates.map((item) => [item.pid, item.conversationId, item.idSource]).sort(),
    [[11, U2, SOURCES.sessionFile], [50, U3, SOURCES.lockFile]],
  );
});

test("a Codex lock ID wins over the fork note: a fork with a lock gives the lock ID, with no note", () => {
  const fork = withAgents((list) => (list[3].role = "fork"));
  const c = rowOf(world({ agents: fork, locks: [[30, "ok", U3]] }), "c");
  assert.deepEqual([c.provider, c.conversationId, c.idSource, c.note], ["codex", U3, SOURCES.lockFile, null]);
  // Also when the fork has an ID on its command line, which is not its conversation.
  const launched = rowOf(world({ agents: withAgents((list) => Object.assign(list[3], { role: "fork", launch: U1 })), locks: [[30, "ok", U3]] }), "c");
  assert.deepEqual([launched.conversationId, launched.idSource, launched.note], [U3, SOURCES.lockFile, null]);
  // Control: without a lock ID the fork note shows.
  const control = rowOf(world({ agents: fork }), "c");
  assert.deepEqual([control.conversationId, control.note], [null, NOTES.codexFork]);
});

test("only an ID from a session file or a lock file is a resumable source", () => {
  assert.deepEqual([...RESUMABLE_SOURCES].sort(), [SOURCES.lockFile, SOURCES.sessionFile].sort());
  assert.ok(!RESUMABLE_SOURCES.has(SOURCES.launch));
});

test("a Codex agent with a lock status other than ok and no launch ID shows that status's note", () => {
  const statuses = ["none", "many", "unknown-home", "failed"];
  assert.deepEqual(Object.keys(LOCK_NOTES).sort(), [...statuses].sort());
  assert.equal(LOCK_NOTES.none, NOTES.codexNoId, "none keeps the /status hint");
  assert.equal(new Set(Object.values(LOCK_NOTES)).size, 4);
  for (const status of statuses.filter((name) => name !== "none")) assert.match(LOCK_NOTES[status], /^[^.!?]+\.$/, `${status} is one sentence`);
  for (const status of statuses) {
    const c = rowOf(world({ locks: [[30, status]] }), "c");
    assert.deepEqual([c.provider, c.conversationId, c.idSource, c.note, c.candidates], ["codex", null, null, LOCK_NOTES[status], []], status);
    // A launch ID still shows, with its own source, which is not a resumable one.
    const launched = rowOf(world({ agents: withAgents((list) => (list[3].launch = U4)), locks: [[30, status]] }), "c");
    assert.deepEqual([launched.conversationId, launched.idSource, launched.note], [U4, SOURCES.launch, null], status);
    const fork = rowOf(world({ agents: withAgents((list) => (list[3].role = "fork")), locks: [[30, status]] }), "c");
    assert.deepEqual([fork.conversationId, fork.note], [null, NOTES.codexFork], `fork, ${status}`);
  }
});

test("paneAgent gives the same result as buildRows for every existing note case", () => {
  const both = withAgents((list) => list.push({ kind: "codex", pid: 50, ppid: 9, session: BIG, launch: U4 }));
  const variants = [
    world(),
    world({ conflicts: [20] }),
    world({ changed: [20] }),
    world({ activity: [] }),
    world({ activity: [[BIG_NEXT, "unknown"]] }),
    world({ files: [["20", "missing"]] }),
    world({ files: [["10", "ok", U3], ["11", "ok", U2]] }),
    world({ profiles: [{ index: "2", local: "-", panes: SAVED }] }),
    world({ agents: both }),
    world({ agents: both, activity: [[BIG, "other"]] }),
    world({ agents: withAgents((list) => (list[3].role = "fork")) }),
    world({ agents: withAgents((list) => (list[3].launch = U1)), locks: [[30, "ok", U3]] }),
    world({ locks: [[30, "many"]] }),
  ];
  const notes = new Set();
  let compared = 0;
  for (const input of variants) {
    const result = buildRows(input);
    assert.equal(result.error, null);
    const profile = input.scan.profiles.get(result.profile);
    for (const row of result.rows) {
      // These three come from the page's own checks, before paneAgent.
      if ([NOTES.notSaved, NOTES.paneConflict, NOTES.tabMismatch].includes(row.note)) continue;
      const saved = profile.panes.get(row.paneId);
      const { note, provider, conversationId, idSource, pid, candidates } = row;
      assert.deepEqual(paneAgent({ saved, local: profile.local, scan: input.scan }), { note, provider, conversationId, idSource, pid, candidates });
      notes.add(note);
      compared += 1;
    }
  }
  assert.ok(compared > 100, `compared ${compared} rows`);
  for (const key of [
    "starting", "unknownServer", "remote", "noAgent", "changed", "conflict", "noAnswer", "unconfirmed", "manyAgents", "manyIds", "codexNoId", "codexFork",
  ]) assert.ok(notes.has(NOTES[key]), `a case for ${key}`);
  assert.ok(notes.has(null), "a case with an agent and no note");
  assert.ok(notes.has(LOCK_NOTES.many), "a case for a lock note");
  // It needs only the saved pane, the local computer and the scan.
  const b = paneAgent({ saved: { tabId: T.t1, server: LOCAL, session: BIG_NEXT }, local: LOCAL, scan: world().scan });
  assert.deepEqual(b, { note: null, provider: "claude", conversationId: U2, idSource: SOURCES.sessionFile, pid: 20, candidates: [] });
});

test("rows carry pid, configRow and sameFolder of their agent", () => {
  const input = world({
    configRows: [[11, 0], [20, 3], [30, null], [10, 5], [60, 1], [70, 2], [80, 4]],
    sameFolder: [[11, "yes"], [20, "no"], [30, "unknown"], [60, "yes"], [70, "yes"], [80, "yes"]],
  });
  const fields = (id) => {
    const row = rowOf(input, id);
    return [row.pid, row.configRow, row.sameFolder];
  };
  // Agent 11 gave the ID of pane a, not its wrapper 10, so the values are the ones of 11. Row 0 is a row, not "none".
  assert.deepEqual(fields("a"), [11, 0, "yes"]);
  assert.deepEqual(fields("b"), [20, 3, "no"]);
  assert.deepEqual(fields("c"), [30, null, "unknown"], "a K of - is null");
  // An agent without a K or a P record has null for it.
  const bare = world({ configRows: [], sameFolder: [] });
  assert.deepEqual([rowOf(bare, "b").pid, rowOf(bare, "b").configRow, rowOf(bare, "b").sameFolder], [20, null, null]);
  // A row with no single agent has null for all three, also when its agents have K and P records.
  const both = withAgents((list) => list.push({ kind: "codex", pid: 50, ppid: 9, session: BIG, launch: U4 }));
  const many = rowOf(world({ agents: both, configRows: [[10, 5], [11, 0], [50, 7]], sameFolder: [[11, "yes"], [50, "yes"]] }), "a");
  assert.equal(many.note, NOTES.manyAgents);
  assert.deepEqual([many.pid, many.configRow, many.sameFolder], [null, null, null]);
  for (const id of ["d", "e", "f", "g", "s", "u", "h"]) assert.deepEqual(fields(id), [null, null, null], id);
  const conflict = rowOf(world({ conflicts: [20], configRows: [[20, 3]], sameFolder: [[20, "yes"]] }), "b");
  assert.deepEqual([conflict.note, conflict.pid, conflict.configRow, conflict.sameFolder], [NOTES.conflict, null, null, null]);
});

test("a Muxy data file that matches fewer panes but disagrees on a pane withholds that pane", () => {
  const input = world({
    profiles: [
      { index: "1", local: LOCAL, panes: SAVED },
      { index: "2", local: LOCAL, panes: [["a", "t1", LOCAL, "999"]] },
    ],
  });
  const result = buildRows(input);
  assert.equal(result.error, null);
  const a = result.rows.find((row) => row.paneId === N.a);
  assert.equal(a.conversationId, null);
  assert.equal(a.note, NOTES.paneConflict);
  assert.equal(result.rows.find((row) => row.paneId === N.b).conversationId, U2);
});

test("a cycle in the process records does not hang the page", () => {
  const scan = stream({
    profiles: [],
    agents: [
      { kind: "claude", pid: 90, ppid: 91, session: "700" },
      { kind: "claude", pid: 91, ppid: 90, session: "700" },
      { kind: "claude", pid: 92, ppid: 1, session: "700" },
    ],
  });
  for (const pid of [90, 91, 92]) scan.sessionFiles.set(pid, { status: "ok", id: U1 });
  const { chains } = resolveSession(scan.agents, scan);
  assert.deepEqual(chains.map((item) => item.agent.pid), [92]);
});

test("Codex fork gives no ID", () => {
  const c = rowOf(world({ agents: withAgents((list) => (list[3].role = "fork")) }), "c");
  assert.equal(c.provider, "codex");
  assert.equal(c.conversationId, null);
  assert.equal(c.note, NOTES.codexFork);
});

test("a pane with no agent record says No agent", () => {
  assert.equal(rowOf(world(), "d").note, NOTES.noAgent);
});

test("a local pane with only a shell says No agent", () => {
  const s = rowOf(world(), "s");
  assert.equal(s.provider, null);
  assert.equal(s.note, NOTES.noAgent);
});

test("a remote pane is never joined to a local process", () => {
  const e = rowOf(world(), "e");
  assert.equal(e.note, NOTES.remote);
  assert.equal(e.conversationId, null);
});

test("an agent of another computer with the same session ID is not used", () => {
  const g = rowOf(world(), "g");
  assert.equal(g.provider, null);
  assert.equal(g.note, NOTES.noAgent);
});

test("a pane with an unknown computer is not joined, even when a local agent has its session ID", () => {
  const u = rowOf(world(), "u");
  assert.equal(u.provider, null);
  assert.equal(u.conversationId, null);
  assert.equal(u.note, NOTES.unknownServer);
});

test("an agent with no computer ID is not joined", () => {
  const b = rowOf(world({ agents: withAgents((list) => (list[2].server = "-")) }), "b");
  assert.equal(b.provider, null);
  assert.equal(b.note, NOTES.noAgent);
});

test("an unknown local computer ID gives no join", () => {
  const input = world({ profiles: [{ index: "2", local: "-", panes: SAVED }] });
  const a = rowOf(input, "a");
  assert.equal(a.conversationId, null);
  assert.equal(a.note, NOTES.unknownServer);
});

test("saved data that puts a pane in another tab is not used", () => {
  const moved = SAVED.map((row) => (row[0] === "b" ? ["b", "t2", LOCAL, BIG_NEXT] : row));
  const b = rowOf(world({ profiles: [{ index: "2", local: LOCAL, panes: moved }] }), "b");
  assert.equal(b.conversationId, null);
  assert.equal(b.sessionId, null);
  assert.equal(b.note, NOTES.tabMismatch);
});

test("panes with no session or no saved state get a note", () => {
  assert.equal(rowOf(world(), "f").note, NOTES.starting);
  assert.equal(rowOf(world(), "h").note, NOTES.notSaved);
});

test("an agent that changed during the scan is not used", () => {
  const b = rowOf(world({ changed: [20] }), "b");
  assert.equal(b.provider, null);
  assert.equal(b.note, NOTES.changed);
});

test("an agent whose Muxy values disagree with its terminal is not used", () => {
  const b = rowOf(world({ conflicts: [20] }), "b");
  assert.equal(b.provider, null);
  assert.equal(b.conversationId, null);
  assert.equal(b.note, NOTES.conflict);
  const both = withAgents((list) => list.push({ kind: "codex", pid: 50, ppid: 9, session: BIG, launch: U4 }));
  const a = rowOf(world({ agents: both, conflicts: [10, 11] }), "a");
  assert.equal(a.provider, null, "no other agent of that pane is shown either");
  assert.equal(a.note, NOTES.conflict);
});

test("two independent agents in one terminal are both listed with their sources and notes", () => {
  const agents = withAgents((list) => list.push({ kind: "codex", pid: 50, ppid: 9, session: BIG, launch: U4 }));
  const a = rowOf(world({ agents, files: [["10", "missing"], ["11", "ok", U2]] }), "a");
  assert.equal(a.note, NOTES.manyAgents);
  assert.equal(a.conversationId, null);
  assert.deepEqual(
    a.candidates.map((item) => [item.pid, item.conversationId, item.idSource, item.note]).sort(),
    [[11, U2, SOURCES.sessionFile, null], [50, U4, SOURCES.launch, null]],
  );
  const noId = withAgents((list) => list.push({ kind: "codex", pid: 50, ppid: 9, session: BIG }));
  const noted = rowOf(world({ agents: noId }), "a");
  assert.equal(noted.candidates.find((item) => item.pid === 50).note, NOTES.codexNoId);
});

test("a Codex screen program inside a Claude agent is a second agent, not part of the Claude agent", () => {
  const agents = withAgents((list) => list.push({ kind: "codex", pid: 12, ppid: 11, session: BIG, launch: U4 }));
  const a = rowOf(world({ agents }), "a");
  assert.equal(a.note, NOTES.manyAgents);
  assert.deepEqual(a.candidates.map((item) => [item.provider, item.conversationId]).sort(), [["claude", U1], ["codex", U4]]);
});

test("whole-scan failures give no rows", () => {
  const cases = [
    [world({ end: false }), NOTES.incomplete],
    [world({ version: "2" }), NOTES.badOutput],
    [world({ errors: ["ps"] }), NOTES.scanError],
    [{ ...world(), panes: [] }, NOTES.noPanes],
    [world({ profiles: [{ index: "1", local: LOCAL, panes: [["zz", "tx", LOCAL, "1"]] }] }), NOTES.noProfile],
    [
      world({
        profiles: [
          { index: "1", local: LOCAL, panes: SAVED },
          { index: "2", local: LOCAL, panes: SAVED.map(([p, t, s, n]) => [p, t, s, p === "a" ? "999" : n]) },
        ],
      }),
      NOTES.ambiguousProfile,
    ],
    [
      world({ profiles: [{ index: "1", local: LOCAL, panes: SAVED }, { index: "2", local: REMOTE, panes: SAVED }] }),
      NOTES.ambiguousProfile,
    ],
  ];
  for (const [input, error] of cases) {
    const result = buildRows(input);
    assert.deepEqual(result.rows, []);
    assert.equal(result.error, error);
  }
});

test("a conflict between two tied profiles is found when the first profile lacks the pane", () => {
  const first = SAVED.filter(([p]) => p !== "a").concat([["h", "t9", LOCAL, "1"]]);
  const second = SAVED;
  const third = SAVED.map(([p, t, s, n]) => [p, t, s, p === "a" ? "999" : n]);
  const input = world({ profiles: [{ index: "1", local: LOCAL, panes: first }, { index: "2", local: LOCAL, panes: second }, { index: "3", local: LOCAL, panes: third }] });
  assert.equal(buildRows(input).error, NOTES.ambiguousProfile);
});

test("two equal copies of the same Muxy data are not ambiguous", () => {
  const input = world({ profiles: [{ index: "1", local: LOCAL, panes: SAVED }, { index: "2", local: LOCAL, panes: SAVED }] });
  assert.equal(buildRows(input).error, null);
});
