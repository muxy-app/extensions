import { test } from "node:test";
import assert from "node:assert/strict";
import { RESUME_NOTES, resumeSelected, returnTo } from "../src/resume.js";
import { OFFER_NOTES } from "../src/saved.js";

// Pane IDs and tab IDs: 32 hex digits, as in saved.test.js.
const P = (n) => "9".repeat(30) + String(n).padStart(2, "0");
const TB = (n) => "8".repeat(30) + String(n).padStart(2, "0");
const U = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const CLAUDE = (n) => `claude --resume ${U(n)}`;

// An offer as offers() makes it. Pane n holds the agent of slot n of tab 1.
const offerOf = (n, over = {}) => ({
  entry: { tabId: TB(1), index: n, conversationId: U(n) },
  paneId: P(n),
  resumable: true,
  reason: null,
  command: CLAUDE(n),
  ...over,
});
const refused = (pick, note) => ({ ...pick, resumable: false, reason: OFFER_NOTES[note], command: null });

const NOT_READY = (pane) => new Error(`pane surface not ready ${pane} (waited 0.0s)`);

// A fake page API. Every call goes into one log, in the order that it started, so a test sees the whole sequence.
// Each call is asynchronous, as on the page, so a run that overlapped two picks would show in the log.
// handlers: focus(paneId), send(paneId, text), switchTo(id) replace the default (resolve with nothing).
function fakeApi(handlers = {}) {
  const log = [];
  const call = (name, fn) => async (...args) => {
    log.push([name, ...args]);
    await Promise.resolve();
    return fn ? fn(...args) : undefined;
  };
  const api = {
    panes: {
      focus: call("focus", handlers.focus),
      send: call("send", handlers.send),
      // The extension must never use it: it is a separate permission gate.
      sendKeys: call("sendKeys", () => assert.fail("sendKeys was called")),
    },
    tabs: { switchTo: call("switchTo", handlers.switchTo) },
  };
  return { api, log };
}

// A fake wait that records the delays and does not wait.
function fakeWait() {
  const delays = [];
  return { delays, wait: async (ms) => void delays.push(ms) };
}

// recheck: gives the pick back as it is, and records each call. over(pick) changes the result for one pick.
function fakeRecheck(log, over = (pick) => pick) {
  return async (pick) => {
    log.push(["recheck", pick.paneId]);
    await Promise.resolve();
    return over(pick);
  };
}

const names = (log) => log.map((entry) => entry[0]);

test("the notes are exact", () => {
  assert.deepEqual(RESUME_NOTES, { changed: "The pane changed. Select Refresh.", notTyped: "Muxy could not type into this pane." });
});

test("focus, recheck, then one send of the command plus \\r per pick, in order", async () => {
  const { api, log } = fakeApi();
  const { wait, delays } = fakeWait();
  const picks = [offerOf(1), offerOf(2), offerOf(3)];
  const result = await resumeSelected(api, picks, { recheck: fakeRecheck(log), wait });
  assert.deepEqual(log, [
    ["focus", P(1)], ["recheck", P(1)], ["send", P(1), `${CLAUDE(1)}\r`],
    ["focus", P(2)], ["recheck", P(2)], ["send", P(2), `${CLAUDE(2)}\r`],
    ["focus", P(3)], ["recheck", P(3)], ["send", P(3), `${CLAUDE(3)}\r`],
  ]);
  assert.deepEqual(result, { resumed: picks, skipped: [] });
  assert.deepEqual(delays, [], "no wait when every send works at once");
});

test("the command that is typed is the fresh offer's, not the pick's", async () => {
  const { api, log } = fakeApi();
  const pick = offerOf(1);
  const fresh = { ...pick, command: "claude --resume from-the-fresh-scan" };
  await resumeSelected(api, [pick], { recheck: async () => fresh, wait: fakeWait().wait });
  assert.deepEqual(log, [["focus", P(1)], ["send", P(1), "claude --resume from-the-fresh-scan\r"]]);
});

test("no picks: nothing is called and the result is empty", async () => {
  const { api, log } = fakeApi();
  assert.deepEqual(await resumeSelected(api, [], { recheck: fakeRecheck(log), wait: fakeWait().wait }), { resumed: [], skipped: [] });
  assert.deepEqual(log, []);
});

test("a pick that is no longer resumable or moved to another pane is skipped with its reason, unsent", async () => {
  const { api, log } = fakeApi();
  const [a, b, c, d] = [offerOf(1), offerOf(2), offerOf(3), offerOf(4)];
  const fresh = new Map([
    [a, refused(a, "busy")],
    [b, { ...b, paneId: P(9) }],
    [c, c],
    // A refusal that reaches the page with no text still skips, with the changed note.
    [d, { ...d, resumable: false, reason: null, command: null }],
  ]);
  const result = await resumeSelected(api, [a, b, c, d], { recheck: fakeRecheck(log, (pick) => fresh.get(pick)), wait: fakeWait().wait });
  assert.deepEqual(result.resumed, [c]);
  assert.deepEqual(result.skipped, [
    { offer: a, reason: OFFER_NOTES.busy },
    { offer: b, reason: RESUME_NOTES.changed },
    { offer: d, reason: RESUME_NOTES.changed },
  ]);
  assert.deepEqual(log.filter((entry) => entry[0] === "send"), [["send", P(3), `${CLAUDE(3)}\r`]], "only the third pane got text");
});

test("a fresh offer that cannot be typed is skipped with the changed note, unsent", async () => {
  const { api, log } = fakeApi();
  const picks = [offerOf(1), offerOf(2), offerOf(3), offerOf(4), offerOf(5)];
  const fresh = [
    undefined,
    null,
    { ...picks[2], command: null },
    { ...picks[3], command: "" },
    // A truthy but not true flag is not a yes.
    { ...picks[4], resumable: "yes" },
  ];
  const result = await resumeSelected(api, picks, { recheck: fakeRecheck(log, (pick) => fresh[picks.indexOf(pick)]), wait: fakeWait().wait });
  assert.deepEqual(result.resumed, []);
  assert.deepEqual(result.skipped, picks.map((offer) => ({ offer, reason: RESUME_NOTES.changed })));
  assert.deepEqual(log.filter((entry) => entry[0] === "send"), []);
});

test("'not ready' is retried 10 times 300 ms apart, then skipped; nothing is sent after the skip", async () => {
  const sends = [];
  const { api, log } = fakeApi({
    send: (pane, text) => {
      sends.push([pane, text]);
      if (pane === P(1)) throw NOT_READY(pane);
    },
  });
  const { wait, delays } = fakeWait();
  const [a, b] = [offerOf(1), offerOf(2)];
  const result = await resumeSelected(api, [a, b], { recheck: fakeRecheck(log), wait });
  // 10 send attempts in all: the first and 9 retries, with 9 waits between them.
  assert.equal(sends.filter(([pane]) => pane === P(1)).length, 10);
  assert.deepEqual(delays, Array(9).fill(300));
  assert.ok(sends.every(([pane, text]) => (pane === P(1) ? text === `${CLAUDE(1)}\r` : true)), "each retry sends the same text");
  assert.deepEqual(result.skipped, [{ offer: a, reason: RESUME_NOTES.notTyped }]);
  assert.deepEqual(result.resumed, [b], "the run goes on to the next pick");
  // The retries do not rescan: one recheck per pick.
  assert.equal(log.filter((entry) => entry[0] === "recheck").length, 2);
  // After the skip of the first pane nothing more goes to it: its 10 sends come before the first focus of the next pick.
  const nextFocus = log.findIndex((entry) => entry[0] === "focus" && entry[1] === P(2));
  assert.equal(log.slice(nextFocus).filter((entry) => entry[0] === "send" && entry[1] === P(1)).length, 0);
});

test("'not ready' that clears on a later try is typed once, with the same text, to the same pane, without a new recheck", async () => {
  let failures = 3;
  const { api, log } = fakeApi({
    send: (pane) => {
      if (failures-- > 0) throw NOT_READY(pane);
    },
  });
  const { wait, delays } = fakeWait();
  const pick = offerOf(1);
  const result = await resumeSelected(api, [pick], { recheck: fakeRecheck(log), wait });
  assert.deepEqual(result, { resumed: [pick], skipped: [] });
  assert.deepEqual(delays, [300, 300, 300]);
  assert.deepEqual(log, [
    ["focus", P(1)], ["recheck", P(1)],
    ["send", P(1), `${CLAUDE(1)}\r`], ["send", P(1), `${CLAUDE(1)}\r`], ["send", P(1), `${CLAUDE(1)}\r`], ["send", P(1), `${CLAUDE(1)}\r`],
  ]);
});

test("readyTries and readyDelayMs set the number of tries and the delay", async () => {
  const { api, log } = fakeApi({ send: (pane) => { throw NOT_READY(pane); } });
  const { wait, delays } = fakeWait();
  const pick = offerOf(1);
  const result = await resumeSelected(api, [pick], { recheck: fakeRecheck(log), wait, readyTries: 3, readyDelayMs: 50 });
  assert.equal(log.filter((entry) => entry[0] === "send").length, 3);
  assert.deepEqual(delays, [50, 50]);
  assert.deepEqual(result.skipped, [{ offer: pick, reason: RESUME_NOTES.notTyped }]);
});

test("one try means one send and no wait", async () => {
  const { api, log } = fakeApi({ send: (pane) => { throw NOT_READY(pane); } });
  const { wait, delays } = fakeWait();
  await resumeSelected(api, [offerOf(1)], { recheck: fakeRecheck(log), wait, readyTries: 1 });
  assert.equal(log.filter((entry) => entry[0] === "send").length, 1);
  assert.deepEqual(delays, []);
});

test("without a wait function the retries wait on a real timer", async () => {
  let failures = 1;
  const { api, log } = fakeApi({
    send: (pane) => {
      if (failures-- > 0) throw NOT_READY(pane);
    },
  });
  const pick = offerOf(1);
  const started = Date.now();
  const result = await resumeSelected(api, [pick], { recheck: fakeRecheck(log), readyDelayMs: 20 });
  assert.deepEqual(result, { resumed: [pick], skipped: [] });
  assert.ok(Date.now() - started >= 15, "it waited about readyDelayMs");
});

test("any other send error skips with notTyped, is not retried, and the run goes on", async () => {
  const { api, log } = fakeApi({
    send: (pane) => {
      if (pane === P(1)) throw new Error("permission denied");
      if (pane === P(2)) return Promise.reject("a plain string");
    },
  });
  const { wait, delays } = fakeWait();
  const [a, b, c] = [offerOf(1), offerOf(2), offerOf(3)];
  const result = await resumeSelected(api, [a, b, c], { recheck: fakeRecheck(log), wait });
  assert.deepEqual(result.skipped, [{ offer: a, reason: RESUME_NOTES.notTyped }, { offer: b, reason: RESUME_NOTES.notTyped }]);
  assert.deepEqual(result.resumed, [c]);
  assert.deepEqual(log.filter((entry) => entry[0] === "send").map((entry) => entry[1]), [P(1), P(2), P(3)], "one send each");
  assert.deepEqual(delays, []);
});

test("a send error that only mentions the pane is not a 'not ready' error", async () => {
  const { api, log } = fakeApi({ send: () => { throw new Error("pane not found"); } });
  const { wait, delays } = fakeWait();
  const pick = offerOf(1);
  const result = await resumeSelected(api, [pick], { recheck: fakeRecheck(log), wait });
  assert.deepEqual(result.skipped, [{ offer: pick, reason: RESUME_NOTES.notTyped }]);
  assert.equal(log.filter((entry) => entry[0] === "send").length, 1);
  assert.deepEqual(delays, []);
});

test("a 'not ready' error that is not an Error object is still retried", async () => {
  let failures = 1;
  const { api, log } = fakeApi({
    send: (pane) => {
      if (failures-- > 0) return Promise.reject(`pane surface not ready ${pane} (waited 0.0s)`);
    },
  });
  const pick = offerOf(1);
  const result = await resumeSelected(api, [pick], { recheck: fakeRecheck(log), wait: fakeWait().wait });
  assert.deepEqual(result, { resumed: [pick], skipped: [] });
});

test("if focus fails, the pick is skipped with the changed note, nothing is sent, and the run goes on", async () => {
  const { api, log } = fakeApi({
    focus: (pane) => {
      if (pane === P(1)) throw new Error("no such pane");
      if (pane === P(2)) return Promise.reject(new Error("no such pane"));
    },
  });
  const [a, b, c] = [offerOf(1), offerOf(2), offerOf(3)];
  const result = await resumeSelected(api, [a, b, c], { recheck: fakeRecheck(log), wait: fakeWait().wait });
  assert.deepEqual(result.skipped, [{ offer: a, reason: RESUME_NOTES.changed }, { offer: b, reason: RESUME_NOTES.changed }]);
  assert.deepEqual(result.resumed, [c]);
  assert.deepEqual(log.filter((entry) => entry[0] === "send"), [["send", P(3), `${CLAUDE(3)}\r`]]);
});

test("if recheck fails, the pick is skipped with the changed note, is not rechecked again, nothing is sent, and the run goes on", async () => {
  const { api, log } = fakeApi();
  const rechecked = [];
  const recheck = async (pick) => {
    rechecked.push(pick.paneId);
    if (pick.paneId === P(1)) throw new Error("scan failed");
    if (pick.paneId === P(2)) return Promise.reject(new Error("scan failed"));
    return pick;
  };
  const [a, b, c] = [offerOf(1), offerOf(2), offerOf(3)];
  const result = await resumeSelected(api, [a, b, c], { recheck, wait: fakeWait().wait });
  assert.deepEqual(result.skipped, [{ offer: a, reason: RESUME_NOTES.changed }, { offer: b, reason: RESUME_NOTES.changed }]);
  assert.deepEqual(result.resumed, [c]);
  assert.deepEqual(rechecked, [P(1), P(2), P(3)], "one recheck each");
  assert.deepEqual(log.filter((entry) => entry[0] === "send"), [["send", P(3), `${CLAUDE(3)}\r`]]);
});

test("a pane is never typed into twice in one run, even if the same pick is listed twice", async () => {
  const { api, log } = fakeApi();
  const pick = offerOf(1);
  const result = await resumeSelected(api, [pick, pick, offerOf(1)], { recheck: fakeRecheck(log), wait: fakeWait().wait });
  assert.equal(log.filter((entry) => entry[0] === "send").length, 1);
  assert.deepEqual(result.resumed, [pick]);
  assert.equal(result.skipped.length, 2);
  assert.ok(result.skipped.every((skip) => skip.reason === RESUME_NOTES.changed));
});

test("a pane whose send failed is not typed into again by a later duplicate pick", async () => {
  const { api, log } = fakeApi({ send: () => { throw new Error("broken"); } });
  const result = await resumeSelected(api, [offerOf(1), offerOf(1)], { recheck: fakeRecheck(log), wait: fakeWait().wait });
  assert.equal(log.filter((entry) => entry[0] === "send").length, 1);
  assert.equal(result.resumed.length, 0);
  assert.equal(result.skipped.length, 2);
});

test("picks are handled one at a time: a pick starts only after the one before it has ended", async () => {
  const log = [];
  const gate = [];
  const api = {
    panes: {
      focus: async (pane) => void log.push(`focus ${pane}`),
      send: (pane) => {
        log.push(`send ${pane}`);
        return new Promise((resolve) => gate.push(() => (log.push(`done ${pane}`), resolve())));
      },
    },
  };
  const run = resumeSelected(api, [offerOf(1), offerOf(2)], { recheck: async (pick) => pick, wait: fakeWait().wait });
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  assert.deepEqual(log, [`focus ${P(1)}`, `send ${P(1)}`], "the second pick waits for the first send to end");
  gate.shift()();
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  assert.deepEqual(log.slice(2), [`done ${P(1)}`, `focus ${P(2)}`, `send ${P(2)}`]);
  gate.shift()();
  assert.equal((await run).resumed.length, 2);
});

test("sendKeys is never called, and resumeSelected never switches tabs", async () => {
  const { api, log } = fakeApi({
    send: (pane) => {
      if (pane === P(2)) throw NOT_READY(pane);
      if (pane === P(3)) throw new Error("other");
    },
  });
  const picks = [offerOf(1), offerOf(2), offerOf(3), offerOf(4)];
  await resumeSelected(api, picks, { recheck: fakeRecheck(log, (pick) => (pick === picks[3] ? refused(pick, "busy") : pick)), wait: fakeWait().wait });
  assert.ok(!names(log).includes("sendKeys"));
  assert.ok(!names(log).includes("switchTo"));
});

test("a fresh offer of another saved agent is skipped with the changed note, unsent, even when it is resumable in the same pane", async () => {
  const { api, log } = fakeApi();
  const pick = offerOf(1);
  const others = {
    "another conversation": { ...pick, entry: { ...pick.entry, conversationId: U(7) } },
    "another tab": { ...pick, entry: { ...pick.entry, tabId: TB(2) } },
    "another place in the tab": { ...pick, entry: { ...pick.entry, index: 5 } },
    "no entry": { ...pick, entry: undefined },
    "an entry without a conversation ID": { ...pick, entry: { tabId: TB(1), index: 1 } },
  };
  for (const [name, fresh] of Object.entries(others)) {
    const result = await resumeSelected(api, [pick], { recheck: async () => fresh, wait: fakeWait().wait });
    assert.deepEqual(result, { resumed: [], skipped: [{ offer: pick, reason: RESUME_NOTES.changed }] }, name);
  }
  // A pick without a conversation ID matches no fresh offer, also one without an ID.
  const bare = { ...pick, entry: { tabId: TB(1), index: 1 } };
  assert.deepEqual((await resumeSelected(api, [bare], { recheck: async () => bare, wait: fakeWait().wait })).resumed, []);
  assert.deepEqual(log.filter((entry) => entry[0] === "send"), []);
  // Control: the same saved agent is typed.
  assert.deepEqual((await resumeSelected(api, [pick], { recheck: async () => ({ ...pick }), wait: fakeWait().wait })).resumed, [pick]);
});

test("only an error that starts with 'pane surface not ready' is retried", async () => {
  for (const message of ["the pane is not ready", "not ready", "panes.send: pane surface not ready x", "Pane surface not ready x"]) {
    const { api, log } = fakeApi({ send: () => { throw new Error(message); } });
    const { wait, delays } = fakeWait();
    const pick = offerOf(1);
    const result = await resumeSelected(api, [pick], { recheck: fakeRecheck(log), wait });
    assert.deepEqual(result.skipped, [{ offer: pick, reason: RESUME_NOTES.notTyped }], message);
    assert.equal(log.filter((entry) => entry[0] === "send").length, 1, `${message}: one send`);
    assert.deepEqual(delays, [], `${message}: no wait`);
  }
});

test("a wait that fails ends the tries of that pick with notTyped, and the run goes on", async () => {
  for (const fail of [() => Promise.reject(new Error("no timer")), () => { throw new Error("no timer"); }]) {
    const { api, log } = fakeApi({ send: (pane) => { if (pane === P(1)) throw NOT_READY(pane); } });
    const [a, b] = [offerOf(1), offerOf(2)];
    const result = await resumeSelected(api, [a, b], { recheck: fakeRecheck(log), wait: fail });
    assert.deepEqual(result, { resumed: [b], skipped: [{ offer: a, reason: RESUME_NOTES.notTyped }] });
    assert.deepEqual(log.filter((entry) => entry[0] === "send").map((entry) => entry[1]), [P(1), P(2)], "one send to the first pane, no retry");
  }
});

test("a refused scan in the check stops the run as a refused send does", async () => {
  for (const refusal of [new Error("exec: user denied consent for exec"), "exec: user denied consent for exec"]) {
    const { api, log } = fakeApi();
    const picks = [offerOf(1), offerOf(2), offerOf(3)];
    const recheck = async (pick) => {
      log.push(["recheck", pick.paneId]);
      if (pick.paneId === P(2)) return Promise.reject(refusal);
      return pick;
    };
    const result = await resumeSelected(api, picks, { recheck, wait: fakeWait().wait });
    assert.deepEqual(result.resumed, [picks[0]]);
    assert.deepEqual(result.skipped, picks.slice(1).map((offer) => ({ offer, reason: RESUME_NOTES.notTyped })));
    assert.deepEqual(log, [
      ["focus", P(1)], ["recheck", P(1)], ["send", P(1), `${CLAUDE(1)}\r`],
      ["focus", P(2)], ["recheck", P(2)],
    ]);
  }
  // A focus error with the same words is not a refused scan: focus has no prompt. The pick gets the changed note and the run goes on.
  const { api, log } = fakeApi({ focus: (pane) => { if (pane === P(1)) throw new Error("user denied consent"); } });
  const result = await resumeSelected(api, [offerOf(1), offerOf(2)], { recheck: fakeRecheck(log), wait: fakeWait().wait });
  assert.deepEqual(result.skipped, [{ offer: offerOf(1), reason: RESUME_NOTES.changed }]);
  assert.deepEqual(log.filter((entry) => entry[0] === "send").map((entry) => entry[1]), [P(2)]);
});

test("a refusal in Muxy's typing prompt skips that pick and every later one, with no focus, check or send", async () => {
  for (const refusal of [new Error("user denied consent for panes.send"), "user denied consent for panes.send"]) {
    const { api, log } = fakeApi({ send: (pane) => { if (pane === P(2)) return Promise.reject(refusal); } });
    const { wait, delays } = fakeWait();
    const picks = [offerOf(1), offerOf(2), offerOf(3), offerOf(4)];
    const typed = [];
    const result = await resumeSelected(api, picks, { recheck: fakeRecheck(log), wait, onTyped: async (pick) => void typed.push(pick) });
    assert.deepEqual(result.resumed, [picks[0]]);
    assert.deepEqual(result.skipped, picks.slice(1).map((offer) => ({ offer, reason: RESUME_NOTES.notTyped })));
    assert.deepEqual(log, [
      ["focus", P(1)], ["recheck", P(1)], ["send", P(1), `${CLAUDE(1)}\r`],
      ["focus", P(2)], ["recheck", P(2)], ["send", P(2), `${CLAUDE(2)}\r`],
    ]);
    assert.deepEqual(delays, [], "a refusal is not retried");
    assert.deepEqual(typed, [picks[0]]);
  }
  // A refusal while Muxy also says "not ready" stops the run too: the refusal wins.
  const { api, log } = fakeApi({ send: () => { throw new Error("pane surface not ready: user denied consent"); } });
  await resumeSelected(api, [offerOf(1), offerOf(2)], { recheck: fakeRecheck(log), wait: fakeWait().wait });
  assert.deepEqual(log.map((entry) => entry[0]), ["focus", "recheck", "send"]);
});

test("onTyped is called once for each typed pick, right after its send and before the next pick", async () => {
  const { api, log } = fakeApi({ send: (pane) => { if (pane === P(2)) throw new Error("broken"); } });
  const picks = [offerOf(1), offerOf(2), offerOf(3), offerOf(3)];
  const onTyped = async (pick) => {
    log.push(["onTyped", pick.paneId]);
    await Promise.resolve();
  };
  const result = await resumeSelected(api, picks, { recheck: fakeRecheck(log), wait: fakeWait().wait, onTyped });
  assert.deepEqual(result.resumed, [picks[0], picks[2]]);
  assert.deepEqual(log.filter((entry) => entry[0] !== "recheck"), [
    ["focus", P(1)], ["send", P(1), `${CLAUDE(1)}\r`], ["onTyped", P(1)],
    ["focus", P(2)], ["send", P(2), `${CLAUDE(2)}\r`],
    ["focus", P(3)], ["send", P(3), `${CLAUDE(3)}\r`], ["onTyped", P(3)],
  ]);
});

test("an onTyped that fails does not stop the run, and the pick still counts as typed", async () => {
  for (const fail of [() => Promise.reject(new Error("storage is full")), () => { throw new Error("storage is full"); }]) {
    const { api, log } = fakeApi();
    const picks = [offerOf(1), offerOf(2)];
    const result = await resumeSelected(api, picks, { recheck: fakeRecheck(log), wait: fakeWait().wait, onTyped: fail });
    assert.deepEqual(result, { resumed: picks, skipped: [] });
    assert.equal(log.filter((entry) => entry[0] === "send").length, 2);
  }
});

test("returnTo switches to the tab once", async () => {
  const { api, log } = fakeApi();
  await returnTo(api, TB(5));
  assert.deepEqual(log, [["switchTo", TB(5)]]);
});

test("returnTo ignores an error, whether it is thrown or rejected", async () => {
  for (const fail of [() => { throw new Error("no such tab"); }, () => Promise.reject(new Error("no such tab"))]) {
    const { api, log } = fakeApi({ switchTo: fail });
    await returnTo(api, TB(5));
    assert.deepEqual(log, [["switchTo", TB(5)]], "one try, and no error reaches the caller");
  }
});

test("returnTo without a tab ID does nothing", async () => {
  const { api, log } = fakeApi();
  await returnTo(api, undefined);
  await returnTo(api, null);
  await returnTo(api, "");
  assert.deepEqual(log, []);
});
