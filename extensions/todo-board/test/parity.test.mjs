import assert from "node:assert/strict";
import { test } from "node:test";
import {
  add_card,
  add_lane,
  body_text,
  move_lane,
  move_subtask,
  remove_card,
  remove_lane,
  set_card_meta,
  set_complete,
  set_notes,
} from "../src/board/edit.js";
import { matches, read_meta, replace_meta } from "../src/board/meta.js";
import { done_lane, parse_board, subtasks, write_board } from "../src/board/parse.js";
import { BoardStore } from "../src/store.js";
import * as fixtures from "./fixtures.mjs";

const FILE = `# Plan

## Todo

- [ ] One #web 📅 2026-12-01
  Why it matters.
  - [ ] first
  - [x] second
- [ ] Two

## Doing

- [ ] Three

## Done

- [x] Four
`;

const board = () => parse_board(FILE);
const titles = (b) => b.lanes.map((lane) => lane.title);
const texts = (b) => b.lanes.map((lane) => lane.cards.map((card) => card.text));
const id = (b, l, c) => b.lanes[l].cards[c].id;

test("tags, due dates and spans are read from a card's text", () => {
  const meta = read_meta("Fix **bug** `#no` #123 [the #x](u) #web #web @{2026-10-09} due:2027-01-01");
  assert.deepEqual(meta.tags, ["web"]);
  assert.equal(meta.due, "2026-10-09");
  assert.deepEqual(meta.spans.map((span) => span.type), ["text", "code", "text", "link"]);
  assert.equal(read_meta("x 📅 2026-02-30").due, null);
  assert.equal(read_meta("x DUE:2028-02-29").due, "2028-02-29");
});

test("replacing metadata keeps the rest of the text", () => {
  const text = "Ship `#not` it #a 📅 2026-12-01";
  assert.equal(replace_meta(text, { due: null }), "Ship `#not` it #a");
  assert.equal(replace_meta(text, { due: "2027-01-02" }), "Ship `#not` it #a due:2027-01-02");
  assert.equal(replace_meta(text, { tags: ["b"] }), "Ship `#not` it 📅 2026-12-01 #b");
  assert.equal(replace_meta(text, {}), text);
});

test("the filter matches words and tag prefixes", () => {
  const [card] = board().lanes[0].cards;
  assert.ok(matches(card, "one #we"));
  assert.ok(matches(card, "matters"));
  assert.ok(!matches(card, "#eb"));
});

test("metadata edits touch only the card's line", () => {
  const b = board();
  const next = set_card_meta(b, id(b, 0, 1), { due: "2027-03-04" });
  assert.equal(write_board(next), FILE.replace("- [ ] Two", "- [ ] Two due:2027-03-04"));
});

test("notes are replaced, indented under their card", () => {
  const b = board();
  const card = id(b, 0, 1);
  const next = set_notes(b, card, "Line\n\n- [ ] sub\n");
  assert.equal(write_board(next), FILE.replace("- [ ] Two\n", "- [ ] Two\n  Line\n\n  - [ ] sub\n"));
  assert.equal(body_text(next.lanes[0].cards[1]), "Line\n\n- [ ] sub");
  assert.equal(write_board(set_notes(next, card, "")), FILE);
});

test("subtasks can be reordered", () => {
  const b = board();
  const next = move_subtask(b, id(b, 0, 0), 1, 0);
  assert.deepEqual(subtasks(next.lanes[0].cards[0]).map((task) => task.text), ["second", "first"]);
  assert.equal(body_text(next.lanes[0].cards[0]), "Why it matters.\n- [x] second\n- [ ] first");
});

test("a removed card takes its notes, and nothing else", () => {
  const b = board();
  const next = remove_card(b, id(b, 0, 0));
  assert.equal(write_board(next), FILE.replace(/- \[ \] One[^]*?(?=- \[ \] Two)/, ""));
});

test("lanes move and keep the file's spacing", () => {
  const b = board();
  const next = move_lane(b, b.lanes[2].id, 0);
  assert.deepEqual(titles(next), ["Done", "Todo", "Doing"]);
  assert.ok(write_board(next).startsWith("# Plan\n\n## Done\n\n- [x] Four\n\n## Todo\n"));
  assert.ok(write_board(next).endsWith("- [ ] Three\n"));
  assert.equal(write_board(move_lane(next, next.lanes[0].id, 2)), FILE);
});

test("lanes are removed and inserted", () => {
  const b = board();
  const without = remove_lane(b, b.lanes[1].id);
  assert.equal(write_board(without), FILE.replace("## Doing\n\n- [ ] Three\n\n", ""));
  const with_one = add_lane(b, "Review", 2);
  assert.deepEqual(titles(with_one), ["Todo", "Doing", "Review", "Done"]);
  assert.equal(write_board(with_one), FILE.replace("## Done", "## Review\n\n## Done"));
});

test("a lane is marked and unmarked as the done lane", () => {
  const b = board();
  const next = set_complete(b, b.lanes[1].id, true);
  assert.equal(done_lane(next).title, "Doing");
  assert.ok(write_board(next).includes("## Doing\n\n**Complete**\n\n- [ ] Three"));
  assert.equal(done_lane(set_complete(next, next.lanes[1].id, false)).title, "Done");
});

test("a card can be added at a place in its lane", () => {
  const b = board();
  assert.deepEqual(texts(add_card(b, b.lanes[0].id, "New", 1))[0][1], "New");
  assert.equal(texts(add_card(b, b.lanes[0].id, "Top", 0))[0][0], "Top");
});

test("every fixture survives lane moves and removals, or refuses them", () => {
  for (const [name, source] of Object.entries(fixtures)) {
    if (typeof source !== "string") continue;
    const b = parse_board(source);
    for (const lane of b.lanes) {
      for (const edit of [() => remove_lane(b, lane.id), () => move_lane(b, lane.id, 0), () => move_lane(b, lane.id, b.lanes.length - 1)]) {
        let next;
        try {
          next = edit();
        } catch (error) {
          assert.equal(error.name, "Error", name);
          continue;
        }
        // A moved line can gain or lose the BOM and the final line ending.
        const lines = (text) => text.replace(/\uFEFF/g, "").split(/\r?\n/).map((line) => line.replace(/\r$/, ""));
        assert.ok(lines(write_board(next)).every((line) => lines(source).includes(line) || line === ""), name);
      }
    }
  }
});

test("undo and redo rewrite the file, and an outside change forgets them", async () => {
  let disk = FILE;
  const store = new BoardStore({ read: async () => disk, write: async (_, text) => void (disk = text) }, "TODO.md");
  await store.refresh();
  await store.apply((b) => remove_card(b, id(b, 0, 1)));
  const edited = disk;
  await store.undo();
  assert.equal(disk, FILE);
  await store.redo();
  assert.equal(disk, edited);
  disk = `${edited}- [ ] outside\n`;
  await store.refresh();
  await store.undo();
  assert.ok(disk.endsWith("outside\n"));
});
