import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Script, createContext } from "node:vm";
import { COLLECT_SCRIPT } from "../dist/src/collect.js";
import { COMMANDS_KEY, DEFAULT_COMMANDS, collectInput } from "../dist/src/commands.js";
import { SAVED_KEY, emptySaved, scriptMark, snapshotFromScan, updateSaved } from "../dist/src/saved.js";
import { SCAN_TIMEOUT_MS, SOURCES, parseCollect } from "../dist/src/scan.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE_PATH = join(root, "dist", "src", "background.js");
const BUNDLE = readFileSync(BUNDLE_PATH, "utf8");

const MARK = scriptMark(COLLECT_SCRIPT);
const LOCAL = "a".repeat(32);
const REMOTE = "b".repeat(32);
const P = (n) => "9".repeat(30) + String(n).padStart(2, "0");
const TB = (n) => "8".repeat(30) + String(n).padStart(2, "0");
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const NOW = 1_700_000_000_000;
const DENIED = "exec: user denied consent for exec";

// ---- the collector's output ----

const output = (lines) => ["V\t6", ...lines, "Z\tend"].join("\n") + "\n";
const pane = (id, tab, session) => `M\t1\t${id}\t${tab}\t${LOCAL}\t${session}`;
// Tab 1 has a Claude agent (session 5). Tab 2 has an idle shell (session 7). `row` is the index of its config folder in the list.
const withAgent = (row = 0) =>
  output([
    "D\t1\tok", `I\t1\t${LOCAL}`, pane(P(1), TB(1), "5"), pane(P(3), TB(2), "7"),
    `A\tclaude\t10\t-\t5\t${LOCAL}\tscreen\t-`, `S\t10\tok\t${U1}`, "G\t5\tclaude", `K\t10\t${row}`, "P\t10\tyes",
    "F\t5\tbusy", "F\t7\tidle",
  ]);
// The same two tabs, no agent.
const withoutAgent = () =>
  output(["D\t1\tok", `I\t1\t${LOCAL}`, pane(P(1), TB(1), "5"), pane(P(3), TB(2), "7"), "F\t5\tidle", "F\t7\tidle"]);

// ---- saved lists ----

const entry = (over = {}) => ({
  tabId: TB(1), index: 0, paneId: P(1), session: "5", server: LOCAL, kind: "claude", conversationId: U1, idSource: SOURCES.sessionFile,
  sameFolder: "yes", configFolder: "~/.claude", state: "running", lastSeen: 1000, renewedPaneId: null, ...over,
});
// An agent of tab 2 that a restart renewed: its pane P(3) is idle now, so a scan keeps the entry on offer.
const offered = (over = {}) =>
  entry({ tabId: TB(2), paneId: P(2), session: "6", kind: "codex", conversationId: U2, state: "offered", renewedPaneId: P(3), ...over });
const listOf = (entries = [], over = {}) => ({ ...emptySaved(), profile: "1", local: LOCAL, scriptMark: MARK, entries, ...over });

// ---- a fake Muxy for the background: every call is synchronous ----

const clone = (value) => JSON.parse(JSON.stringify(value));

function fakeMuxy({ saved, commands, exec = () => ({ stdout: withoutAgent() }) } = {}) {
  const store = new Map();
  if (saved !== undefined) store.set(SAVED_KEY, clone(saved));
  if (commands !== undefined) store.set(COMMANDS_KEY, clone(commands));
  const calls = [];
  const execs = [];
  const subscribed = [];
  const handlers = new Map();
  return {
    store, calls, execs, subscribed, handlers,
    storage: {
      get(key) {
        calls.push(`get ${key}`);
        return store.has(key) ? clone(store.get(key)) : null;
      },
      set(key, value) {
        calls.push(`set ${key}`);
        store.set(key, clone(value));
      },
    },
    exec(options) {
      calls.push("exec");
      // A copy: the options come from the realm of the bundle, and the tests compare them with objects of their own realm.
      execs.push(clone(options));
      const result = exec(options);
      return { stderr: "", exitCode: 0, timedOut: false, truncated: false, ...result };
    },
    events: {
      subscribe(name, handler) {
        subscribed.push(name);
        handlers.set(name, handler);
        return () => handlers.delete(name);
      },
    },
  };
}

const reads = (muxy) => muxy.calls.filter((call) => call === `get ${SAVED_KEY}`).length;
const writes = (muxy) => muxy.calls.filter((call) => call.startsWith("set ")).length;

// ---- the bundle, run in a plain context ----

// The bundle runs as one classic script. Its top-level `const __m` is shared with the scripts that run after it in the same context,
// so the tests read the exported names of src/background.js from there.
function runBundle(sandbox) {
  const context = createContext(sandbox);
  new Script(BUNDLE, { filename: BUNDLE_PATH }).runInContext(context);
  return new Script('__m["background.js"]').runInContext(context);
}

const inert = () => fakeMuxy({ saved: emptySaved() });
// The bundle arms a check timer when it loads. These timers never fire, so that no real timer keeps the test process alive.
const noTimers = { setTimeout: () => 0, clearTimeout: () => {} };
const background = () => runBundle({ muxy: inert(), ...noTimers });

// ---- a fake clock ----

function fakeClock(start = NOW) {
  let current = start;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => current,
    setTimer(fn, delay) {
      const id = nextId++;
      timers.set(id, { fn, at: current + delay, delay });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    pending: () => [...timers.values()].map(({ at, delay }) => ({ at, delay })),
    advance(ms) {
      const target = current + ms;
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        current = Math.max(current, due[1].at);
        due[1].fn();
      }
      current = target;
    },
  };
}

function started(options) {
  const muxy = fakeMuxy(options);
  const clock = fakeClock();
  background().startBackground(muxy, { now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const fire = (name = "agent.status") => muxy.handlers.get(name)({});
  return { muxy, clock, fire };
}

// ---- backgroundScan ----

test("the exported names of the background module", () => {
  const module = background();
  assert.equal(module.MIN_GAP_MS, 30000);
  assert.equal(module.HEARTBEAT_MS, 300000);
  assert.deepEqual([...module.EVENTS], ["agent.status", "pane.created", "pane.closed"]);
  assert.deepEqual(Object.keys(module).sort(), ["EVENTS", "HEARTBEAT_MS", "MIN_GAP_MS", "backgroundScan", "startBackground"]);
});

test("no saved list, or a scriptMark for another scan command, means no exec at all", () => {
  const { backgroundScan } = background();
  const cases = {
    "nothing stored": undefined,
    "a value of the wrong shape": { version: 1, entries: "x" },
    "no profile": listOf([], { profile: null }),
    "no computer": listOf([entry()], { local: null }),
    "a computer that Muxy does not know (-)": listOf([entry()], { local: "-" }),
    "the mark was cleared": listOf([entry()], { scriptMark: null }),
    "a mark of another scan command": listOf([entry()], { scriptMark: "00000000" }),
    "a mark that differs in one digit": listOf([entry()], { scriptMark: (MARK[0] === "0" ? "1" : "0") + MARK.slice(1) }),
  };
  for (const [name, saved] of Object.entries(cases)) {
    const muxy = fakeMuxy({ saved });
    assert.equal(backgroundScan(muxy, NOW), "skipped", name);
    assert.deepEqual(muxy.execs, [], `${name}: no exec`);
    assert.equal(writes(muxy), 0, `${name}: no write`);
  }
  const control = fakeMuxy({ saved: listOf([entry()]), exec: () => ({ stdout: withAgent() }) });
  assert.equal(backgroundScan(control, NOW), "saved", "control: the same list with the right mark");
});

test("a good scan writes updateSaved of the list read again just before writing", () => {
  const { backgroundScan } = background();
  const commands = [{ folder: "/work/other", command: "other {id}" }, ...DEFAULT_COMMANDS];
  const first = listOf([entry(), offered()]);
  const muxy = fakeMuxy({
    saved: first,
    commands,
    // While the scan runs, the page dismisses the entry on offer.
    exec: () => {
      muxy.store.set(SAVED_KEY, clone(listOf([entry()])));
      return { stdout: withAgent(1) };
    },
  });
  assert.equal(backgroundScan(muxy, NOW), "saved");

  // The commands list is read once, the same list is the stdin of the scan and the folders of the snapshot, and nothing happens between the
  // second read of the saved list and the write.
  assert.deepEqual(muxy.calls, [`get ${SAVED_KEY}`, `get ${COMMANDS_KEY}`, "exec", `get ${SAVED_KEY}`, `set ${SAVED_KEY}`]);
  assert.deepEqual(muxy.execs, [{ shell: COLLECT_SCRIPT, stdin: collectInput(commands), timeoutMs: SCAN_TIMEOUT_MS }]);

  const fresh = listOf([entry()]);
  const snapshot = snapshotFromScan(parseCollect(withAgent(1)), "1", commands);
  const written = muxy.store.get(SAVED_KEY);
  assert.deepEqual(written, updateSaved(fresh, snapshot, NOW));
  assert.deepEqual(written.entries.map((one) => one.conversationId), [U1], "the dismissed entry stays dismissed");
  assert.equal(written.entries[0].lastSeen, NOW);
  assert.equal(written.entries[0].configFolder, "~/.claude", "row 1 of the list that was sent, not of the defaults");
  assert.equal(written.profile, "1");
  assert.equal(written.scriptMark, MARK);
});

test("the scan uses the default commands when none are stored, and a new list for every scan", () => {
  const { backgroundScan } = background();
  const muxy = fakeMuxy({ saved: listOf(), exec: () => ({ stdout: withAgent(0) }) });
  assert.equal(backgroundScan(muxy, NOW), "saved");
  assert.equal(muxy.execs[0].stdin, collectInput(DEFAULT_COMMANDS));
  assert.equal(muxy.store.get(SAVED_KEY).entries[0].configFolder, "~/.claude");
  // A stored list that is not a list of rows is the defaults too.
  const odd = fakeMuxy({ saved: listOf(), commands: "nonsense", exec: () => ({ stdout: withAgent(0) }) });
  assert.equal(backgroundScan(odd, NOW), "saved");
  assert.equal(odd.execs[0].stdin, collectInput(DEFAULT_COMMANDS));
});

test("a scan builds the snapshot only for the profile of the saved list", () => {
  const { backgroundScan } = background();
  // Two Muxy data files. The saved list has profile 2, which has no agent.
  const two = output([
    "D\t1\tok", `I\t1\t${LOCAL}`, pane(P(1), TB(1), "5"),
    "D\t2\tok", `I\t2\t${LOCAL}`, `M\t2\t${P(4)}\t${TB(3)}\t${LOCAL}\t9`,
    `A\tclaude\t10\t-\t5\t${LOCAL}\tscreen\t-`, `S\t10\tok\t${U1}`, "G\t5\tclaude", "K\t10\t0", "P\t10\tyes", "F\t5\tbusy", "F\t9\tidle",
  ]);
  const muxy = fakeMuxy({ saved: listOf([], { profile: "2" }), exec: () => ({ stdout: two }) });
  assert.equal(backgroundScan(muxy, NOW), "saved");
  const written = muxy.store.get(SAVED_KEY);
  assert.equal(written.profile, "2");
  assert.deepEqual(written.entries, [], "the agent of profile 1 is not saved");
  assert.deepEqual(Object.values(written.panes), [`${TB(3)}/0`]);
  // A saved profile that the scan does not have: no snapshot, nothing written.
  const gone = fakeMuxy({ saved: listOf([], { profile: "7" }), exec: () => ({ stdout: two }) });
  assert.equal(backgroundScan(gone, NOW), "skipped");
  assert.equal(writes(gone), 0);
});

test("a scan that ran on another computer is ignored: no write, and the list stays as it was", () => {
  const { backgroundScan } = background();
  // The project on screen is an SSH project whose host runs Muxy 2 too. Its Muxy data has the same profile number, its own computer ID,
  // and tabs that share nothing with the list. The snapshot of that scan is valid, but it is of another computer.
  const remote = output([
    "D\t1\tok", `I\t1\t${REMOTE}`, `M\t1\t${P(41)}\t${TB(41)}\t${REMOTE}\t5`, `M\t1\t${P(42)}\t${TB(42)}\t${REMOTE}\t7`,
    `A\tclaude\t10\t-\t5\t${REMOTE}\tscreen\t-`, `S\t10\tok\t${U2}`, "G\t5\tclaude", "K\t10\t0", "P\t10\tyes", "F\t5\tbusy", "F\t7\tidle",
  ]);
  assert.equal(snapshotFromScan(parseCollect(remote), "1", DEFAULT_COMMANDS).local, REMOTE, "control: the scan gives a snapshot");
  const saved = listOf([entry(), offered()]);
  const muxy = fakeMuxy({ saved, exec: () => ({ stdout: remote }) });
  assert.equal(backgroundScan(muxy, NOW), "skipped");
  assert.equal(writes(muxy), 0);
  assert.deepEqual(muxy.store.get(SAVED_KEY), saved);
  // Control: the same list and a scan of this computer.
  const here = fakeMuxy({ saved, exec: () => ({ stdout: withAgent() }) });
  assert.equal(backgroundScan(here, NOW), "saved");
  assert.equal(here.store.get(SAVED_KEY).local, LOCAL);
});

test("a scan that does not know this computer (I is -) is ignored", () => {
  const { backgroundScan } = background();
  const unknown = withAgent().replace(`I\t1\t${LOCAL}`, "I\t1\t-");
  assert.equal(snapshotFromScan(parseCollect(unknown), "1", DEFAULT_COMMANDS).local, "-", "control: the scan gives a snapshot");
  const saved = listOf([entry(), offered()]);
  const muxy = fakeMuxy({ saved, exec: () => ({ stdout: unknown }) });
  assert.equal(backgroundScan(muxy, NOW), "skipped");
  assert.equal(writes(muxy), 0);
  assert.deepEqual(muxy.store.get(SAVED_KEY), saved);
});

test("a change of the mark or the profile between the two reads writes nothing", () => {
  const { backgroundScan } = background();
  const changes = {
    "another mark": listOf([entry()], { scriptMark: "00000000" }),
    "the mark was cleared": listOf([entry()], { scriptMark: null }),
    "another profile": listOf([entry()], { profile: "2" }),
    "another computer": listOf([entry()], { local: REMOTE }),
    "a value of the wrong shape": { version: 1, entries: "x" },
    "the value was removed": undefined,
  };
  for (const [name, replacement] of Object.entries(changes)) {
    const muxy = fakeMuxy({
      saved: listOf([entry()]),
      exec: () => {
        if (replacement === undefined) muxy.store.delete(SAVED_KEY);
        else muxy.store.set(SAVED_KEY, clone(replacement));
        return { stdout: withAgent() };
      },
    });
    assert.equal(backgroundScan(muxy, NOW), "skipped", name);
    assert.equal(writes(muxy), 0, `${name}: nothing written`);
  }
});

test("a failed exec, a timeout, a truncated or failed run, or no snapshot leaves storage untouched", () => {
  const { backgroundScan } = background();
  const results = {
    "a plain error": () => {
      throw new Error("connection refused");
    },
    "an error that is not an Error": () => {
      throw "the server is down";
    },
    "an empty error": () => {
      throw null;
    },
    "timedOut": () => ({ stdout: withAgent(), timedOut: true }),
    "truncated": () => ({ stdout: withAgent(), truncated: true }),
    "a non-zero exit": () => ({ stdout: withAgent(), exitCode: 1 }),
    "a signal exit": () => ({ stdout: withAgent(), exitCode: null }),
    "no output": () => ({ stdout: "" }),
    "an unfinished scan": () => ({ stdout: withAgent().replace("Z\tend\n", "") }),
    "a scan of another version": () => ({ stdout: withAgent().replace("V\t6", "V\t5") }),
    "a scan with no pane": () => ({ stdout: output(["D\t1\tok", `I\t1\t${LOCAL}`]) }),
  };
  for (const [name, exec] of Object.entries(results)) {
    const saved = listOf([entry(), offered()]);
    const muxy = fakeMuxy({ saved, exec });
    assert.equal(backgroundScan(muxy, NOW), "skipped", name);
    assert.equal(writes(muxy), 0, `${name}: nothing written`);
    assert.deepEqual(muxy.store.get(SAVED_KEY), saved, `${name}: the list is as it was`);
    assert.equal(muxy.execs.length, 1, `${name}: one exec`);
  }
});

test("a refusal in the consent prompt clears the mark and nothing else, and later scans make no exec", () => {
  const { backgroundScan } = background();
  const first = listOf([entry(), offered()]);
  const muxy = fakeMuxy({
    saved: first,
    exec: () => {
      // The page changes the list while the prompt is open.
      muxy.store.set(SAVED_KEY, clone(listOf([entry({ lastSeen: 5000 })])));
      throw new Error(DENIED);
    },
  });
  assert.equal(backgroundScan(muxy, NOW), "skipped");
  assert.deepEqual(muxy.calls.slice(-2), [`get ${SAVED_KEY}`, `set ${SAVED_KEY}`], "the list is read fresh, then written");
  assert.deepEqual(muxy.store.get(SAVED_KEY), listOf([entry({ lastSeen: 5000 })], { scriptMark: null }), "the fresh list, with only the mark cleared");
  assert.equal(muxy.execs.length, 1);

  // The gate is closed now: no exec, no write.
  for (let i = 0; i < 3; i += 1) assert.equal(backgroundScan(muxy, NOW + i), "skipped");
  assert.equal(muxy.execs.length, 1, "no second exec");
  assert.equal(writes(muxy), 1, "no second write");

  // The page's next successful scan sets the mark again, and the background scans again.
  muxy.store.set(SAVED_KEY, clone(listOf([entry()])));
  muxy.execs.length = 0;
  assert.equal(backgroundScan(muxy, NOW), "skipped", "the same refusal again");
  assert.equal(muxy.execs.length, 1, "the gate was open");
});

test("a refusal with nothing to clear writes nothing", () => {
  const { backgroundScan } = background();
  // The page removed the list while the prompt was open.
  const gone = fakeMuxy({
    saved: listOf([entry()]),
    exec: () => {
      gone.store.delete(SAVED_KEY);
      throw new Error(DENIED);
    },
  });
  assert.equal(backgroundScan(gone, NOW), "skipped");
  assert.equal(writes(gone), 0);
  // A value of the wrong shape is not overwritten either.
  const odd = fakeMuxy({
    saved: listOf([entry()]),
    exec: () => {
      odd.store.set(SAVED_KEY, { version: 1, entries: "x" });
      throw new Error(DENIED);
    },
  });
  assert.equal(backgroundScan(odd, NOW), "skipped");
  assert.equal(writes(odd), 0);
  assert.deepEqual(odd.store.get(SAVED_KEY), { version: 1, entries: "x" });
});

test("only a refusal clears the mark: other errors, also with similar words, do not", () => {
  const { backgroundScan } = background();
  for (const message of ["connection refused", "exec: timed out", "exec: user cancelled", "denied", "consent", "exec: permission denied"]) {
    const saved = listOf([entry()]);
    const muxy = fakeMuxy({
      saved,
      exec: () => {
        throw new Error(message);
      },
    });
    assert.equal(backgroundScan(muxy, NOW), "skipped", message);
    assert.deepEqual(muxy.store.get(SAVED_KEY), saved, `${message}: untouched`);
    assert.equal(writes(muxy), 0, `${message}: no write`);
  }
});

// ---- startBackground ----

test("the background script subscribes to the three events of the manifest", () => {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).muxy;
  const { muxy } = started({ saved: emptySaved() });
  assert.deepEqual(muxy.subscribed, ["agent.status", "pane.created", "pane.closed"]);
  assert.deepEqual(muxy.subscribed, manifest.events);
  assert.deepEqual([...background().EVENTS], manifest.events);
});

test("events are debounced to one scan per 30 s", () => {
  const { muxy, clock, fire } = started({ saved: listOf(), exec: () => ({ stdout: withoutAgent() }) });
  assert.deepEqual(clock.pending().map((timer) => timer.delay), [300000], "one check timer at the start");
  assert.equal(muxy.execs.length, 0, "no scan at the start");

  // The first event: a scan at once, from the timer, not inside the event handler.
  fire("agent.status");
  assert.equal(muxy.execs.length, 0, "the handler does not scan");
  assert.deepEqual(clock.pending().map((timer) => timer.delay), [0]);
  clock.advance(0);
  assert.equal(muxy.execs.length, 1);
  assert.deepEqual(clock.pending().map((timer) => timer.delay), [300000], "the next check, 5 min after that scan");

  // A burst of events 1 s later: one pending scan, 30 s after the last one.
  clock.advance(1000);
  fire("pane.created");
  fire("pane.closed");
  fire("agent.status");
  assert.deepEqual(clock.pending().map((timer) => timer.delay), [29000]);
  clock.advance(28999);
  assert.equal(muxy.execs.length, 1, "not before 30 s");
  clock.advance(1);
  assert.equal(muxy.execs.length, 2, "one scan for the burst");

  // No events, nothing runs: the checks fire, and make no scan.
  clock.advance(3_600_000);
  assert.equal(muxy.execs.length, 2);
  assert.equal(clock.pending().length, 1);

  // An event after the gap: a scan at once.
  fire("pane.closed");
  assert.deepEqual(clock.pending().map((timer) => timer.delay), [0]);
  clock.advance(0);
  assert.equal(muxy.execs.length, 3);
});

test("the gap counts from the start of the last scan, and an event that arrives later still waits for it", () => {
  const { muxy, clock, fire } = started({ saved: listOf(), exec: () => ({ stdout: withoutAgent() }) });
  fire();
  clock.advance(0);
  clock.advance(20000);
  fire();
  assert.deepEqual(clock.pending().map((timer) => timer.delay), [10000]);
  clock.advance(10000);
  assert.equal(muxy.execs.length, 2);
});

test("while an entry runs, a scan is due 5 min after the last one", () => {
  const { muxy, clock, fire } = started({ saved: listOf(), exec: () => ({ stdout: withAgent() }) });
  fire();
  clock.advance(0);
  assert.equal(muxy.execs.length, 1);
  assert.equal(muxy.store.get(SAVED_KEY).entries[0].state, "running");
  assert.deepEqual(clock.pending().map((timer) => timer.delay), [300000], "the heartbeat");
  clock.advance(299999);
  assert.equal(muxy.execs.length, 1);
  clock.advance(1);
  assert.equal(muxy.execs.length, 2, "a scan with no event");
  assert.deepEqual(clock.pending().map((timer) => timer.delay), [300000], "and the next heartbeat");
  clock.advance(300000 * 3);
  assert.equal(muxy.execs.length, 5);
});

test("an event before the heartbeat replaces it, and the heartbeat follows that scan", () => {
  const { muxy, clock, fire } = started({ saved: listOf(), exec: () => ({ stdout: withAgent() }) });
  fire();
  clock.advance(0);
  clock.advance(10000);
  fire("pane.closed");
  assert.deepEqual(clock.pending().map((timer) => timer.delay), [20000], "one timer, 30 s after the last scan");
  clock.advance(20000);
  assert.equal(muxy.execs.length, 2);
  assert.deepEqual(clock.pending().map((timer) => timer.delay), [300000]);
  // An event just before the heartbeat: the scan runs at once, and the old heartbeat is gone.
  clock.advance(299000);
  fire();
  assert.deepEqual(clock.pending().map((timer) => timer.delay), [0]);
  clock.advance(0);
  assert.equal(muxy.execs.length, 3);
  clock.advance(1000);
  assert.equal(muxy.execs.length, 3, "one scan, not two");
  assert.deepEqual(clock.pending().map((timer) => timer.at - clock.now()), [299000], "the new heartbeat, 5 min after that scan");
});

test("when the last running entry ends, the checks go on and make no scan", () => {
  let live = true;
  const { muxy, clock, fire } = started({ saved: listOf(), exec: () => ({ stdout: live ? withAgent() : withoutAgent() }) });
  fire();
  clock.advance(0);
  assert.equal(clock.pending().length, 1);
  live = false;
  clock.advance(300000);
  assert.equal(muxy.execs.length, 2);
  assert.equal(muxy.store.get(SAVED_KEY).entries.length, 0, "the agent ended");
  assert.deepEqual(clock.pending().map((timer) => timer.delay), [300000], "the check is armed");
  clock.advance(300000 * 4);
  assert.equal(muxy.execs.length, 2, "four checks, no scan");
  assert.equal(clock.pending().length, 1, "and the next one is armed");
});

test("at the start no scan runs. A running entry in storage schedules one scan after 5 min", () => {
  const { muxy, clock } = started({ saved: listOf([entry()]), exec: () => ({ stdout: withAgent() }) });
  assert.equal(muxy.execs.length, 0, "never a scan at the start");
  assert.equal(writes(muxy), 0);
  assert.deepEqual(clock.pending().map((timer) => timer.delay), [300000]);
  clock.advance(299999);
  assert.equal(muxy.execs.length, 0);
  clock.advance(1);
  assert.equal(muxy.execs.length, 1);
});

test("at the start, with no running entry, a check timer exists but it makes no exec", () => {
  const cases = { "offered only": listOf([offered()]), "no entries": listOf(), "empty list": emptySaved(), "nothing stored": undefined };
  for (const [name, saved] of Object.entries(cases)) {
    const { muxy, clock } = started({ saved, exec: () => ({ stdout: withAgent() }) });
    assert.deepEqual(clock.pending().map((timer) => timer.delay), [300000], `${name}: one check timer`);
    clock.advance(300000);
    assert.equal(muxy.execs.length, 0, `${name}: the check makes no exec`);
    assert.deepEqual(clock.pending().map((timer) => timer.delay), [300000], `${name}: it arms the next check`);
    clock.advance(3_600_000);
    assert.equal(muxy.execs.length, 0, `${name}: no exec in an hour`);
    assert.equal(clock.pending().length, 1, `${name}: still one timer`);
    assert.equal(writes(muxy), 0, `${name}: no write`);
  }
});

test("a running entry that the page writes after the start gets a scan within 5 min, with no event", () => {
  // The first use: the background starts with an empty list, then the page scans and writes the mark and the entries.
  const { muxy, clock } = started({ saved: emptySaved(), exec: () => ({ stdout: withAgent() }) });
  clock.advance(100000);
  muxy.store.set(SAVED_KEY, clone(listOf([entry({ conversationId: U2 })])));
  clock.advance(300000 + 1000);
  assert.equal(muxy.execs.length, 1, "exactly one exec");
  assert.deepEqual(muxy.store.get(SAVED_KEY).entries.map((one) => one.conversationId), [U1], "the scan updated the list");
  assert.equal(clock.pending().length, 1);
  // And the scans go on, one in every 5 min.
  clock.advance(3_600_000);
  assert.equal(muxy.execs.length, 1 + 12);
});

test("a page that writes the mark but no running entry gets no scan from the check", () => {
  const { muxy, clock } = started({ saved: emptySaved(), exec: () => ({ stdout: withAgent() }) });
  muxy.store.set(SAVED_KEY, clone(listOf([offered()])));
  clock.advance(3_600_000);
  assert.equal(muxy.execs.length, 0);
});

test("there is always exactly one timer, and the scans keep their gaps", () => {
  const times = [];
  const clock = fakeClock();
  const muxy = fakeMuxy({
    saved: emptySaved(),
    exec: () => {
      times.push(clock.now());
      return { stdout: withAgent() };
    },
  });
  background().startBackground(muxy, { now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  // A fixed pseudo-random run of events and waits. The page writes a running entry with the mark early on.
  let seed = 12345;
  const random = (limit) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % limit;
  };
  const names = ["agent.status", "pane.created", "pane.closed"];
  for (let step = 0; step < 400; step += 1) {
    if (step === 5) muxy.store.set(SAVED_KEY, clone(listOf([entry()])));
    if (random(3) === 0) muxy.handlers.get(names[random(3)])({});
    clock.advance(random(4) === 0 ? random(700000) : random(40000));
    assert.equal(clock.pending().length, 1, `step ${step}: one timer`);
  }
  assert.ok(times.length > 20, `${times.length} scans`);
  for (let i = 1; i < times.length; i += 1) {
    const gap = times[i] - times[i - 1];
    assert.ok(gap >= 30000, `scan ${i} came ${gap} ms after the one before`);
    assert.ok(gap <= 300000, `scan ${i} came ${gap} ms after the one before, with an entry running`);
  }
});

test("an event soon after the start scans at once and replaces the first heartbeat", () => {
  const { muxy, clock, fire } = started({ saved: listOf([entry()]), exec: () => ({ stdout: withAgent() }) });
  clock.advance(10000);
  fire("pane.created");
  assert.deepEqual(clock.pending().map((timer) => timer.delay), [0]);
  clock.advance(0);
  assert.equal(muxy.execs.length, 1);
  assert.deepEqual(clock.pending().map((timer) => timer.delay), [300000]);
});

test("a refusal stops the scans and keeps the heartbeat quiet until the page sets the mark again", () => {
  const { muxy, clock, fire } = started({
    saved: listOf([entry()]),
    exec: () => {
      throw new Error(DENIED);
    },
  });
  fire();
  clock.advance(0);
  assert.equal(muxy.execs.length, 1);
  assert.equal(muxy.store.get(SAVED_KEY).scriptMark, null);
  for (let i = 0; i < 5; i += 1) {
    fire();
    clock.advance(30000);
    clock.advance(300000);
  }
  assert.equal(muxy.execs.length, 1, "no further exec, from events or from the heartbeat");
  assert.equal(writes(muxy), 1);
});

test("a scan that fails inside does not end the heartbeat", () => {
  const { muxy, clock, fire } = started({ saved: listOf([entry()]), exec: () => ({ stdout: withAgent() }) });
  muxy.storage.set = () => {
    throw new Error("storage is full");
  };
  fire();
  assert.throws(() => clock.advance(0), /storage is full/);
  assert.deepEqual(clock.pending().map((timer) => timer.delay), [300000], "the next scan is still due");
});

// ---- the bundle ----

test("the built bundle runs in a plain vm context, subscribes to the three events and starts no scan by itself", () => {
  for (const [name, saved] of [["a running entry", listOf([entry()])], ["no list", undefined]]) {
    const muxy = fakeMuxy({ saved, exec: () => assert.fail("the bundle must not scan by itself") });
    const timers = [];
    const sandbox = { muxy, setTimeout: (fn, delay) => timers.push([fn, delay]), clearTimeout: () => {} };
    const keys = Object.keys(sandbox);
    runBundle(sandbox);
    assert.deepEqual(muxy.subscribed, ["agent.status", "pane.created", "pane.closed"], name);
    assert.equal(muxy.execs.length, 0, `${name}: no exec`);
    assert.equal(writes(muxy), 0, `${name}: no write`);
    assert.deepEqual(Object.keys(sandbox), keys, `${name}: no global leaked`);
    // The first check is due after 5 min, from the timer that the context gave. Nothing ran it.
    // The clock is the real one, so the delay can be a few ms short.
    assert.equal(timers.length, 1, name);
    assert.ok(timers[0][1] > 299000 && timers[0][1] <= 300000, `${name}: ${timers[0][1]}`);
  }
});

test("the bundle takes its clock and its timer from the context", () => {
  const muxy = fakeMuxy({ saved: listOf([entry()]), exec: () => ({ stdout: withAgent() }) });
  const timers = [];
  runBundle({
    muxy, Date: { now: () => NOW }, setTimeout: (fn, delay) => (timers.push([fn, delay]), timers.length), clearTimeout: () => {},
  });
  assert.deepEqual(timers.map(([, delay]) => delay), [300000]);
  timers[0][0]();
  assert.equal(muxy.execs.length, 1, "the heartbeat timer scans");
  assert.equal(muxy.store.get(SAVED_KEY).entries[0].lastSeen, NOW);
  assert.deepEqual(timers.map(([, delay]) => delay), [300000, 300000], "and arms the next heartbeat");
});

test("the bundle is one classic script of function scopes in dependency order, with no import or export", () => {
  assert.doesNotMatch(BUNDLE, /^\s*(import|export)\b/m);
  assert.doesNotMatch(BUNDLE, /\bimport\.meta\b/);
  const order = [...BUNDLE.matchAll(/^__m\["([\w.-]+)"\] = \(\(\) => \{$/gm)].map((match) => match[1]);
  assert.deepEqual(order, ["collect.js", "utf8.js", "commands.js", "scan.js", "saved.js", "background.js"]);
  assert.match(BUNDLE, /^const \{ checkRow, commandText \} = __m\["commands\.js"\];$/m);
  assert.match(BUNDLE, /^const \{ NOTES, RESUMABLE_SOURCES, SOURCES, VERSION, isSessionId, paneAgent \} = __m\["scan\.js"\];$/m);
  assert.ok(BUNDLE.trimEnd().endsWith('__m["background.js"].startBackground(globalThis.muxy);'), "the last line starts the script");
  // The page's copy of the module is not shipped: the bundle takes its name.
  const manifest = JSON.parse(readFileSync(join(root, "dist", "package.json"), "utf8")).muxy;
  assert.equal(manifest.background, "src/background.js");
  assert.ok(existsSync(join(root, "dist", manifest.background)));
});

// ---- the bundler ----

// The build in a copy of the project, so that a test can change a source file. Returns the result, and the bundle if the build made one.
function buildCopy(change) {
  const dir = mkdtempSync(join(tmpdir(), "agent-ids-build-"));
  try {
    for (const name of ["scripts", "src", "page", "assets", "package.json"]) cpSync(join(root, name), join(dir, name), { recursive: true });
    change?.(dir);
    const run = spawnSync(process.execPath, [join(dir, "scripts", "build.mjs")], { encoding: "utf8" });
    const bundlePath = join(dir, "dist", "src", "background.js");
    return { status: run.status, stdout: run.stdout, stderr: run.stderr, bundle: existsSync(bundlePath) ? readFileSync(bundlePath, "utf8") : null };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the build gives the same bytes every time", () => {
  const one = buildCopy();
  const two = buildCopy();
  assert.equal(one.status, 0, one.stderr);
  assert.equal(one.bundle, two.bundle);
  assert.equal(one.bundle, BUNDLE);
});

test("an import with a rename or over several lines becomes a destructuring in the bundle", () => {
  const { status, stderr, bundle } = buildCopy((dir) => {
    const path = join(dir, "src", "background.js");
    const text = readFileSync(path, "utf8");
    writeFileSync(path, `import {\n  utf8Bytes as bytesOf,\n  utf8Bytes,\n} from "./utf8.js";\n${text}\nexport const probe = [bytesOf("\\u00e9").length, utf8Bytes("a").length];\n`);
  });
  assert.equal(status, 0, stderr);
  assert.match(bundle, /^const \{ utf8Bytes: bytesOf, utf8Bytes \} = __m\["utf8\.js"\];$/m);
  const context = createContext({ muxy: inert(), ...noTimers });
  new Script(bundle).runInContext(context);
  assert.deepEqual(Array.from(new Script('__m["background.js"].probe').runInContext(context)), [2, 1]);
});

test("the build fails, naming the file, on an import or export form that it does not bundle", () => {
  const forms = {
    "a default export": "export default 1;",
    "an export list": "export { utf8Bytes as other };",
    "an export of another module": 'export * from "./commands.js";',
    "an async function export": "export async function late() {}",
    "a generator export": "export function* gen() {}",
    "a let export": "export let counter = 1;",
    "a destructuring export": "export const { a } = { a: 1 };",
    "a default import": 'import fallback from "./scan.js";',
    "a namespace import": 'import * as scan from "./scan.js";',
    "a side-effect import": 'import "./scan.js";',
    "an import of a path": 'import { VERSION } from "./sub/scan.js";',
    "an import from a parent folder": 'import { VERSION } from "../src/scan.js";',
    "an import of a package": 'import { thing } from "thing";',
    "an import of a name that the module does not export": 'import { nothing } from "./scan.js";',
    "an import of a module that does not exist": 'import { x } from "./missing.js";',
    "an import cycle": 'import { commandText } from "./commands.js";',
    "an import.meta": "export const here = import.meta.url;",
    "a top-level await": "await Promise.resolve();",
    "a syntax error": "const = ;",
  };
  for (const [name, line] of Object.entries(forms)) {
    const { status, stderr, bundle } = buildCopy((dir) => appendFileSync(join(dir, "src", "utf8.js"), `\n${line}\n`));
    assert.notEqual(status, 0, `${name}: the build must fail`);
    assert.match(stderr, /utf8\.js/, `${name}: the message names the file`);
    assert.equal(bundle, null, `${name}: no bundle is left`);
  }
});

test("a module that the background does not import may use any form", () => {
  const { status, stderr, bundle } = buildCopy((dir) => appendFileSync(join(dir, "src", "app.js"), "\nexport default 1;\nexport { start as begin };\n"));
  assert.equal(status, 0, stderr);
  assert.equal(bundle, BUNDLE);
});
