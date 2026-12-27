import assert from "node:assert/strict";
import { test } from "node:test";
import { add_card, set_done } from "../src/board/edit.js";
import { BoardStore } from "../src/store.js";

const START = "## Todo\n- [ ] a\n- [ ] b\n\n## Done\n- [x] c\n";
const TICKED = "## Todo\n- [ ] b\n\n## Done\n- [x] a\n- [x] c\n";
const AGENT = START.replace("- [ ] b", "- [ ] b by agent");

/** An in-memory file whose reads and writes can be held up or made to fail. */
function disk(text) {
  const file = { text, writes: 0, on_read: null, on_write: null };
  file.files = {
    read: async () => {
      const read = file.text;
      await file.on_read?.();
      return read;
    },
    write: async (_, next) => {
      await file.on_write?.();
      file.text = next;
      file.writes += 1;
    },
  };
  return file;
}

async function open(text) {
  const file = disk(text);
  const reasons = [];
  const store = new BoardStore(file.files, "TODO.md", (reason) => reasons.push(reason));
  await store.refresh();
  return { file, store, reasons };
}

const card = (store, text) => store.board.lanes.flatMap((lane) => lane.cards).find((c) => c.text === text);
const tick = (text) => (board) =>
  set_done(board, board.lanes.flatMap((lane) => lane.cards).find((c) => c.text === text).id, true);
const add = (text) => (board) => add_card(board, board.lanes[0].id, text);

test("an edit is written, and its own change event is not an external change", async () => {
  const { file, store, reasons } = await open(START);
  await store.apply(tick("a"));
  assert.equal(file.text, TICKED);
  assert.equal(store.dirty, false);
  reasons.length = 0;
  await store.refresh();
  assert.deepEqual(reasons, []);
});

test("opening and refreshing never writes", async () => {
  const { file, store } = await open("odd \r\n\n- [ ] \n");
  await store.refresh();
  await store.apply((board) => board);
  assert.equal(file.writes, 0);
});

test("an external change is shown and cards keep their identity", async () => {
  const { file, store, reasons } = await open(START);
  const { id } = card(store, "a");
  file.text = `# Title\n\n${AGENT}`;
  await store.refresh();
  assert.equal(reasons.at(-1), "external");
  assert.equal(card(store, "a").id, id);
  assert.ok(card(store, "b by agent"));
});

test("an edit on an outdated board does not overwrite the file", async () => {
  const { file, store } = await open(START);
  file.text = AGENT;
  await store.apply(tick("a"));
  assert.equal(file.text, AGENT);
  assert.deepEqual(store.conflict, { theirs: AGENT, overwritten: false });
  await store.apply(tick("b"));
  assert.equal(file.writes, 0, "nothing is written until the conflict is settled");
});

test("a conflict is settled either way", async () => {
  for (const [choice, expected] of [["keep_mine", TICKED], ["take_theirs", AGENT]]) {
    const { file, store } = await open(START);
    file.text = AGENT;
    await store.apply(tick("a"));
    await store[choice]();
    assert.equal(file.text, expected);
    assert.equal(store.text, expected);
    assert.equal(store.dirty, false);
  }
});

test("keeping mine still notices a newer change", async () => {
  const { file, store } = await open(START);
  file.text = AGENT;
  await store.apply(tick("a"));
  file.text = `${AGENT}\nmore\n`;
  await store.keep_mine();
  assert.equal(store.conflict.theirs, `${AGENT}\nmore\n`);
  assert.equal(file.writes, 0);
});

test("a conflict ends when the file changes back", async () => {
  const { file, store } = await open(START);
  file.text = AGENT;
  await store.apply(tick("a"));
  file.text = START;
  await store.refresh();
  assert.equal(store.conflict, null);
  assert.equal(file.text, TICKED);
});

test("a refused write keeps the edit, and it can be retried or dropped", async () => {
  const { file, store } = await open(START);
  file.on_write = () => {
    throw new Error("denied");
  };
  await store.apply(tick("a"));
  assert.equal(store.save_error, "denied");
  assert.equal(store.text, TICKED);
  assert.equal(file.text, START);
  file.on_write = null;
  await store.save();
  assert.equal(file.text, TICKED);
  assert.equal(store.save_error, null);

  file.on_write = () => {
    throw new Error("denied");
  };
  await store.apply(add("d"));
  await store.take_theirs();
  assert.equal(store.text, TICKED);
  assert.equal(store.dirty, false);
});

test("an external change while an edit is unsaved is a conflict", async () => {
  const { file, store } = await open(START);
  file.on_write = () => {
    throw new Error("denied");
  };
  await store.apply(tick("a"));
  file.text = AGENT;
  await store.refresh();
  assert.equal(store.conflict.theirs, AGENT);
  assert.equal(store.text, TICKED);
});

test("a change made while a write waits for permission can be restored", async () => {
  const { file, store } = await open(START);
  file.on_write = async () => {
    file.text = AGENT;
    await store.refresh();
  };
  await store.apply(tick("a"));
  file.on_write = null;
  assert.equal(file.text, TICKED);
  assert.deepEqual(store.conflict, { theirs: AGENT, overwritten: true });
  await store.take_theirs();
  assert.equal(file.text, AGENT);
  assert.equal(store.dirty, false);
});

test("edits made during a write are written after it", async () => {
  const { file, store } = await open(START);
  let release;
  file.on_write = () => new Promise((resolve) => (release = resolve));
  const saving = store.apply(tick("a"));
  await new Promise(setImmediate);
  const later = store.apply(add("d"));
  file.on_write = null;
  release();
  await Promise.all([saving, later]);
  assert.equal(file.text, TICKED.replace("- [ ] b\n", "- [ ] b\n- [ ] d\n"));
  assert.equal(file.writes, 2);
  assert.equal(store.dirty, false);
});

test("a read that a write overtook is not taken for an external change", async () => {
  const { file, store, reasons } = await open(START);
  let release;
  file.on_read = () => new Promise((resolve) => (release = resolve));
  const slow = store.refresh();
  file.on_read = null;
  await store.apply(tick("a"));
  release();
  await slow;
  assert.equal(store.text, TICKED);
  assert.ok(!reasons.slice(1).includes("external"));
});

test("a missing file is created only while it is missing", async () => {
  const { file, store } = await open(null);
  assert.equal(store.status, "missing");
  await store.create("## Todo\n");
  assert.equal(file.text, "## Todo\n");

  const other = await open(null);
  other.file.text = START;
  await other.store.create("## Todo\n");
  assert.equal(other.file.text, START);
  assert.equal(other.store.text, START);
});

test("a deleted file is not brought back by an edit", async () => {
  const { file, store } = await open(START);
  file.text = null;
  await store.apply(tick("a"));
  assert.equal(file.text, null);
  assert.equal(store.conflict.theirs, null);
  await store.keep_mine();
  assert.equal(file.text, TICKED);
});

test("a file that can't be read is an error until it can", async () => {
  const file = disk(START);
  file.on_read = () => {
    throw new Error("File is not valid UTF-8");
  };
  const store = new BoardStore(file.files, "TODO.md");
  await store.refresh();
  assert.equal(store.status, "error");
  assert.equal(store.error, "File is not valid UTF-8");
  file.on_read = null;
  await store.refresh();
  assert.equal(store.status, "ready");
});
