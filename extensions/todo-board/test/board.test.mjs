import assert from "node:assert/strict";
import { test } from "node:test";
import {
  add_card,
  add_lane,
  add_subtask,
  BoardError,
  keep_ids,
  move_card,
  remove_subtask,
  rename_lane,
  set_card_text,
  set_done,
  set_subtask_text,
  toggle_subtask,
} from "../src/board/edit.js";
import { counts, done_lane, find_card, notes, parse_board, subtasks, write_board } from "../src/board/parse.js";
import { CRLF, FENCES, FIXTURES, LOOSE, NO_LANES, OBSIDIAN, TODO } from "./fixtures.mjs";

const shape = (board) => board.lanes.map((lane) => [lane.title, lane.cards.map((card) => card.text)]);
const cards = (board) => board.lanes.flatMap((lane) => lane.cards);
const card = (board, text) => cards(board).find((candidate) => candidate.text.startsWith(text));
const id = (board, text) => card(board, text).id;
const lane = (board, title) => board.lanes.find((candidate) => candidate.title === title).id;

/** Runs `edit` on `text` and returns the file it writes. */
const edited = (text, edit) => write_board(edit(parse_board(text)));

/** The lines only in `before` and only in `after`, in order. */
function diff(before, after) {
  const left = before.split("\n");
  const right = after.split("\n");
  const removed = left.filter((line) => {
    const at = right.indexOf(line);
    if (at !== -1) right.splice(at, 1);
    return at === -1;
  });
  return { removed, added: right };
}

// ---- Round trip -------------------------------------------------------------

for (const [name, text] of Object.entries(FIXTURES)) {
  test(`round trip: ${name} in every line ending and file end`, () => {
    const crlf = text.replace(/\r?\n/g, "\r\n");
    for (const variant of [text, crlf, text.trimEnd(), crlf.trimEnd(), `${text}\n\n`, `\uFEFF${text}`]) {
      assert.equal(write_board(parse_board(variant)), variant);
    }
  });
}

test("round trip: every prefix of every fixture", () => {
  for (const text of Object.values(FIXTURES)) {
    for (let end = 0; end <= text.length; end += 1) {
      const prefix = text.slice(0, end);
      assert.equal(write_board(parse_board(prefix)), prefix);
    }
  }
});

// ---- Reading ----------------------------------------------------------------

test("reads a repo's TODO.md", () => {
  const board = parse_board(TODO);
  assert.deepEqual(shape(board), [
    [null, ["Untitled first task", "Untitled done task"]],
    ["Now", ["Refactor the parser", "Document the format", "Plain item card"]],
    ["Later", ["Ordered card", "Another ordered card"]],
  ]);
  assert.equal(notes(card(board, "Untitled done")), "with a lazy note");
  assert.deepEqual(subtasks(card(board, "Refactor")), [
    { done: true, text: "Split line classification" },
    { done: false, text: "Write the scanner" },
    { done: false, text: "Nested deeper" },
  ]);
  assert.equal(card(board, "Plain").mark, null);
  assert.equal(done_lane(board), null);
});

test("reads an Obsidian Kanban file", () => {
  const board = parse_board(OBSIDIAN);
  assert.deepEqual(
    board.lanes.map((candidate) => candidate.title),
    ["Backlog", "Doing", "Finally", "Archive"],
  );
  assert.equal(done_lane(board).title, "Finally");
  assert.deepEqual(counts(board), { open: 4, done: 3 });
  assert.equal(notes(card(board, "Write the docs")), "Mention the done lane.");
  assert.equal(board.epilogue[0].text, "%% kanban:settings");
});

test("code fences and prose are opaque", () => {
  const board = parse_board(FENCES);
  assert.deepEqual(shape(board), [
    ["Todo", ["Has code", "Next card"]],
    ["Done", ["Last"]],
  ]);
  assert.deepEqual(subtasks(card(board, "Has code")), [{ done: false, text: "real subtask" }]);
});

test("a leading frontmatter is opaque, an unclosed one is not a frontmatter", () => {
  const inside = "## Not a lane\n- [ ] not a card\n";
  for (const close of ["---", "..."]) {
    const text = `---\n${inside}${close}\n## A\n- [ ] a\n`;
    for (const variant of [text, text.replaceAll("\n", "\r\n"), `\uFEFF${text}`]) {
      const board = parse_board(variant);
      assert.deepEqual(shape(board), [["A", ["a"]]]);
      const after = write_board(set_done(board, id(board, "a"), true));
      assert.equal(after, variant.replace("- [ ] a", "- [x] a"));
    }
  }
  assert.deepEqual(shape(parse_board(`---\n${inside}`)), [["Not a lane", ["not a card"]]]);
  assert.deepEqual(shape(parse_board(`\n---\n${inside}---\n`)), [["Not a lane", ["not a card"]]]);
});

test("a fence closes only with its own marker, at least as long", () => {
  const text = "## A\n````\n```\n~~~~\n## B\n- [ ] no\n`````\n- [ ] yes\n```a`b\n- [ ] too\n";
  assert.deepEqual(shape(parse_board(text)), [["A", ["yes", "too"]]]);
});

test("only a fenced settings block at the end of the file is set apart", () => {
  const settings = "%% kanban:settings\n```\n{}\n```\n%%\n";
  const epilogue = (text) => parse_board(text).epilogue.map((line) => line.text).join("\n");
  assert.ok(epilogue(`## A\n- a\n\n***\n\n${settings}\n`).startsWith("***\n\n%% kanban:settings"));
  assert.equal(epilogue(`## A\n- a\n\n${settings}\n## B\n`), "");
  assert.equal(epilogue("## A\n- a\n\n%% kanban:settings\n{}\n%%\n"), "");
});

test("only checkbox items are cards before the first lane", () => {
  assert.deepEqual(shape(parse_board(NO_LANES)), [[null, ["milk", "bread"]]]);
});

test("the done lane is the marked one, else the first titled like Done", () => {
  const title = (text) => done_lane(parse_board(text))?.title;
  assert.equal(title("## Shipped!\n\n## Done\n"), "Shipped!");
  assert.equal(title("## ✅ DONE\n"), "✅ DONE");
  assert.equal(title("## Done\n\n## Archive\n**Complete**\n"), "Archive");
  assert.equal(title("## Not done\n"), undefined);
  assert.equal(title("## Todo\n- a\n\n**Complete**\n"), undefined, "the marker goes above the cards");
});

// ---- Done and moving --------------------------------------------------------

test("marking done moves to the done lane's top and reopening moves out", () => {
  let board = parse_board("## Todo\n- [ ] a\n- [ ] b\n\n## Done\n- [x] c\n");
  board = set_done(board, id(board, "a"), true);
  assert.equal(write_board(board), "## Todo\n- [ ] b\n\n## Done\n- [x] a\n- [x] c\n");
  board = set_done(board, id(board, "c"), false);
  assert.equal(write_board(board), "## Todo\n- [ ] c\n- [ ] b\n\n## Done\n- [x] a\n");
});

test("without a done lane, done only changes the mark", () => {
  let board = parse_board("## Ideas\n- [/] a\n- [-] b\n- c\n");
  board = set_done(board, id(board, "a"), true);
  board = set_done(board, id(board, "b"), false);
  board = set_done(board, id(board, "c"), true);
  assert.equal(write_board(board), "## Ideas\n- [x] a\n- [ ] b\n- [x] c\n");
});

test("dragging marks by the done lane and reorders within a lane", () => {
  let board = parse_board("## Todo\n- [ ] a\n- [ ] b\n- [ ] c\n\n## Done\n- [x] d\n");
  const a = id(board, "a");
  board = move_card(board, a, lane(board, "Todo"), 2);
  assert.equal(write_board(board), "## Todo\n- [ ] b\n- [ ] c\n- [ ] a\n\n## Done\n- [x] d\n");
  board = move_card(board, a, lane(board, "Done"), 1);
  board = move_card(board, id(board, "d"), lane(board, "Todo"), 0);
  assert.equal(write_board(board), "## Todo\n- [ ] d\n- [ ] b\n- [ ] c\n\n## Done\n- [x] a\n");
  assert.equal(find_card(board, a).card.text, "a", "a card keeps its id");
});

test("dropping a card where it is changes nothing", () => {
  const board = parse_board(LOOSE);
  assert.equal(move_card(board, id(board, "Two"), lane(board, "Todo"), 1), board);
  assert.equal(move_card(board, id(board, "Three"), lane(board, "Todo"), 9), board);
  const alone = parse_board("Text.\n- [ ] a\n\nMore.\n");
  assert.equal(move_card(alone, id(alone, "a"), alone.lanes[0].id, 1), alone);
});

test("prose between two cards moves with the card above it", () => {
  assert.equal(
    edited("## A\r\n- [ ] a\r\n\r\nAbout a.\r\n\r\n- [ ] b\r\n\r\nEnd.\r\n\r\n## B\r\n- [ ] c\r\n", (board) =>
      move_card(board, id(board, "a"), lane(board, "B"), 0),
    ),
    "## A\r\n- [ ] b\r\n\r\nEnd.\r\n\r\n## B\r\n- [ ] a\r\n\r\nAbout a.\r\n- [ ] c\r\n",
  );
});

test("a card moved to the last lane stays above the Obsidian settings", () => {
  for (const text of [OBSIDIAN, OBSIDIAN.replaceAll("\n", "\r\n")]) {
    const after = edited(text, (board) => move_card(board, id(board, "Ship"), lane(board, "Archive"), 9));
    assert.ok(after.endsWith(text.slice(text.indexOf("%% kanban"))));
    assert.deepEqual(shape(parse_board(after)).at(-1)[1], ["2026-01-01 Old card", "Ship the board block #muxy @{2026-10-09}"]);
  }
});

test("an edit can't turn a marker below the cards into the done lane's", () => {
  const board = parse_board("## Todo\n- [ ] a\n\n**Complete**\n\n## Done\n");
  assert.throws(() => set_done(board, id(board, "a"), true), BoardError);
});

test("a moved card takes its body, and a loose lane stays loose", () => {
  assert.equal(
    edited(LOOSE, (board) => move_card(board, id(board, "Two"), lane(board, "Done"), 2)),
    "## Todo\n\n- [ ] One\n\n- [ ] Three\n\n## Done\n\n- [x] Four\n\n- [x] Five\n\n- [x] Two\n  with notes\n",
  );
});

test("a card keeps its bytes besides the mark, and so does everything else", () => {
  const after = edited(OBSIDIAN, (board) => set_done(board, id(board, "Fix"), true));
  assert.deepEqual(diff(OBSIDIAN, after), {
    removed: ["- [ ] Fix `#123` regression [issue](https://example.com/123) ^block-id"],
    added: ["- [x] Fix `#123` regression [issue](https://example.com/123) ^block-id"],
  });
  assert.ok(after.endsWith(OBSIDIAN.slice(OBSIDIAN.indexOf("%% kanban"))));
});

test("emptying and refilling a lane returns the same file", () => {
  for (const text of ["## A\n\n- [ ] a\n\n## B\n\n- [ ] b\n", "## A\n- [ ] a\n\n## B\n- [ ] b\n"]) {
    let board = parse_board(text);
    const a = id(board, "a");
    board = move_card(board, a, lane(board, "B"), 0);
    assert.equal(write_board(move_card(board, a, lane(board, "A"), 0)), text);
  }
});

test("CRLF and a missing final newline survive moves of the last line", () => {
  let board = parse_board(CRLF);
  board = set_done(board, id(board, "three"), false);
  const text = write_board(board);
  assert.equal(text, "# Tasks\r\n\r\n## A\r\n- [ ] three\r\n- [ ] one\r\n  note\r\n- [ ] two\r\n\r\n## Done");
  board = add_card(board, lane(board, "Done"), "four");
  assert.equal(write_board(board), `${text}\r\n- [x] four`);
});

test("a card moved between differently indented lists stays a card", () => {
  const text = "## A\n- [ ] a\n  - [ ] sub\n- [ ] c\n\n## B\n  - [ ] b\n    note\n";
  assert.equal(
    edited(text, (board) => move_card(board, id(board, "a"), lane(board, "B"), 0)),
    "## A\n- [ ] c\n\n## B\n  - [ ] a\n    - [ ] sub\n  - [ ] b\n    note\n",
  );
  assert.equal(
    edited(text, (board) => move_card(board, id(board, "b"), lane(board, "A"), 1)),
    "## A\n- [ ] a\n  - [ ] sub\n- [ ] b\n  note\n- [ ] c\n\n## B\n",
  );
});

test("an unclosed code block can't swallow other cards", () => {
  const board = parse_board("## A\n- [ ] a\n- [ ] b\n  ```\n  code\n");
  assert.throws(() => move_card(board, id(board, "b"), lane(board, "A"), 0), BoardError);
});

test("a plain bullet gains a checkbox where only tasks are cards", () => {
  const text = "- [ ] a\n\n## B\n- b\n";
  assert.equal(
    edited(text, (board) => move_card(board, id(board, "b"), board.lanes[0].id, 1)),
    "- [ ] a\n- [ ] b\n\n## B\n",
  );
});

// ---- Card text --------------------------------------------------------------

test("a new card is written like its neighbours", () => {
  let board = parse_board("## A\n* [ ] a\n\n## B\n1. [ ] b\n\n## C\n-\n\n## Done\n");
  board = add_card(board, lane(board, "A"), "x\ny");
  board = add_card(board, lane(board, "B"), "z");
  board = add_card(board, lane(board, "C"), "w");
  board = add_card(board, lane(board, "Done"), "v");
  assert.equal(
    write_board(board),
    "## A\n* [ ] a\n* [ ] x y\n\n## B\n1. [ ] b\n1. [ ] z\n\n## C\n-\n- [ ] w\n\n## Done\n* [x] v\n",
  );
});

test("a first card is set apart from the text above it", () => {
  assert.equal(
    edited("## Todo\n\n## Done\n", (board) => add_card(board, lane(board, "Todo"), "a")),
    "## Todo\n\n- [ ] a\n\n## Done\n",
  );
  assert.equal(
    edited("# Notes\n\nNothing yet.\n", (board) => add_card(board, null, "first")),
    "# Notes\n\nNothing yet.\n\n- [ ] first\n",
  );
  assert.equal(edited("", (board) => add_card(board, null, "first")), "- [ ] first\n");
});

test("editing a card's text touches only that line", () => {
  const after = edited(TODO, (board) => set_card_text(board, id(board, "Refactor"), " New\ntext "));
  assert.deepEqual(diff(TODO, after), { removed: ["* [ ] Refactor the parser"], added: ["* [ ] New text"] });
  const board = parse_board("## A\n- [ ] kept  \n");
  assert.equal(set_card_text(board, id(board, "kept"), "kept"), board, "trailing spaces are not an edit");
  assert.equal(set_card_text(board, id(board, "kept"), "  "), board);
});

test("text that would stop being a card is refused", () => {
  const board = parse_board("## A\n- a\n");
  for (const text of ["- -", "[x] b"]) assert.throws(() => set_card_text(board, id(board, "a"), text), BoardError);
});

// ---- Subtasks ---------------------------------------------------------------

test("subtasks toggle, change and go one line at a time", () => {
  const change = (edit) => diff(TODO, edited(TODO, (board) => edit(board, id(board, "Refactor"))));
  assert.deepEqual(change((board, card_id) => toggle_subtask(board, card_id, 2)), {
    removed: ["    - [ ] Nested deeper"],
    added: ["    - [x] Nested deeper"],
  });
  assert.deepEqual(change((board, card_id) => set_subtask_text(board, card_id, 0, "Split")), {
    removed: ["  - [x] Split line classification"],
    added: ["  - [x] Split"],
  });
  assert.deepEqual(change((board, card_id) => remove_subtask(board, card_id, 1)), {
    removed: ["  - [ ] Write the scanner"],
    added: [],
  });
});

test("a new subtask follows the last one and what is nested under it", () => {
  const after = edited(TODO, (board) => add_subtask(board, id(board, "Refactor"), "Then this"));
  assert.ok(after.includes("    - [ ] Nested deeper\n  - [ ] Then this\n\n  The scanner keeps"));
});

test("a first subtask is indented like the file", () => {
  assert.equal(
    edited("## A\n10. [ ] a\n- b\n  note\n", (board) => add_subtask(board, id(board, "a"), "s")),
    "## A\n10. [ ] a\n    - [ ] s\n- b\n  note\n",
  );
  const tabs = edited(OBSIDIAN, (board) => add_subtask(board, id(board, "Ship"), "s"));
  assert.ok(tabs.includes("@{2026-10-09}\n\t- [ ] s\n- [ ] Write the docs"));
  for (const wide of ["100. [ ] a", "   - [ ] a"]) {
    const text = `## A\n${wide}\n- b\n\tnote\n`;
    assert.equal(
      edited(text, (board) => add_subtask(board, id(board, "a"), "s")),
      text.replace(wide, `${wide}\n${/^ */.exec(wide)[0]}\t\t- [ ] s`),
    );
  }
});

test("removing the only subtask restores the card", () => {
  const text = "## A\n- [ ] a\n- [ ] b\n";
  let board = parse_board(text);
  board = add_subtask(board, id(board, "a"), "s");
  assert.equal(write_board(remove_subtask(board, id(board, "a"), 0)), text);
});

// ---- Lanes ------------------------------------------------------------------

test("renaming a lane changes only its title", () => {
  const after = edited(FENCES, (board) => rename_lane(board, lane(board, "Todo"), "Next up"));
  assert.deepEqual(diff(FENCES, after), { removed: ["## Todo ##"], added: ["## Next up ##"] });
  assert.equal(edited("##\n- a\n", (board) => rename_lane(board, lane(board, ""), "A")), "## A\n- a\n");
  const board = parse_board("## A\n");
  assert.throws(() => rename_lane(board, lane(board, "A"), "C #"), BoardError);
});

test("naming the untitled lane gives it a heading", () => {
  const after = edited("# T\n- [ ] a\n", (board) => rename_lane(board, board.lanes[0].id, "Inbox"));
  assert.equal(after, "# T\n\n## Inbox\n- [ ] a\n");
});

test("a new lane goes last, above the Obsidian settings", () => {
  const add = (text) => edited(text, (board) => add_lane(board, "New"));
  assert.equal(add("## A\n- a\n"), "## A\n- a\n\n## New\n");
  assert.equal(add("## A\n- a"), "## A\n- a\n\n## New");
  assert.equal(add(""), "## New\n");
  const settings = OBSIDIAN.slice(OBSIDIAN.indexOf("%% kanban"));
  assert.ok(add(OBSIDIAN).endsWith(`- [x] 2026-01-01 Old card\n\n\n## New\n\n${settings}`));
});

// ---- Identity ---------------------------------------------------------------

test("a reread keeps the ids of cards that moved, were ticked or were edited in place", () => {
  const old = parse_board("## Todo\n- [ ] A\n- [ ] B\n- [ ] C\n\n## Done\n- [x] D\n");
  const read = keep_ids(
    parse_board("## Todo\n- [ ] New\n- [ ] A\n- [ ] B, edited\n\n## Done\n- [x] C\n- [x] D\n"),
    old,
  );
  for (const text of ["A", "B", "C", "D"]) assert.equal(id(read, text), id(old, text), text);
  const ids = cards(read).map((candidate) => candidate.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(!cards(old).some((candidate) => candidate.id === id(read, "New")));
  assert.deepEqual(read.lanes.map((l) => l.id), old.lanes.map((l) => l.id));
});

// ---- Random files and edits -------------------------------------------------

function random(seed) {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >> 8) % n;
  };
}

const PIECES = [
  "", "", "", "  ", "\t", "## Todo", "## Done", " ## In ##", "##", "# H1", "### H3", "- [ ] a", "- [x] b", "* c", "-",
  "- [ ]", "- [ ] ", "1. [ ] d", "12) e", "  - [ ] f", "   - g", "\t- [x] h", "    deep", "  note", "prose", "```", "  ```",
  "~~~", "---", "***", "**Complete**", "%% kanban:settings", "%%", "[ ] x", "|t|", "- - -",
];

function random_file(pick) {
  const breaks = [["\n"], ["\r\n"], ["\n", "\r\n"]][pick(3)];
  let text = pick(12) === 0 ? "\uFEFF" : "";
  for (let i = pick(24); i >= 0; i -= 1) text += PIECES[pick(PIECES.length)] + breaks[pick(breaks.length)];
  return pick(3) === 0 ? text.replace(/\r?\n$/, "") : text;
}

function random_edit(board, pick) {
  const all = cards(board);
  const card_id = all.length ? all[pick(all.length)].id : -1;
  const lane_id = board.lanes.length ? board.lanes[pick(board.lanes.length)].id : null;
  switch (pick(10)) {
    case 0: return ["mark", set_done(board, card_id, true)];
    case 1: return ["mark", set_done(board, card_id, false)];
    case 2: case 3: case 4: return ["mark", move_card(board, card_id, lane_id, pick(5))];
    case 5: return ["add", add_card(board, lane_id, "added")];
    case 6: return ["add", all.length ? add_subtask(board, card_id, "added") : board];
    case 7: return ["add", add_lane(board, "added")];
    case 8: return ["mark", toggle_subtask(board, card_id, pick(2))];
    default: return ["text", set_card_text(board, card_id, "changed")];
  }
}

test("random files round trip, and random edits lose no line", () => {
  const pick = random(20261226);
  let applied = 0;
  // What a mark change, a new checkbox or a realigned list may alter in a line.
  const essence = (text) =>
    text
      .split(/\r?\n/)
      .map((line) => line.trim().replace(/^([-*+]|\d+[.)])(\s*)(\[[^\]]\])?\s*/, "$1 "))
      .filter(Boolean)
      .sort();
  for (let round = 0; round < 20000; round += 1) {
    const file = random_file(pick);
    let board = parse_board(file);
    assert.equal(write_board(board), file);
    for (let step = 0; step < 4; step += 1) {
      const before = write_board(board);
      let kind;
      let next;
      try {
        [kind, next] = random_edit(board, pick);
      } catch (error) {
        if (!(error instanceof BoardError)) throw error;
        assert.equal(write_board(board), before, "a refused edit leaves the board alone");
        continue;
      }
      if (next === board) continue;
      applied += 1;
      const after = write_board(next);
      const left = essence(before);
      const kept = essence(after);
      const lost = left.filter((line) => {
        const at = kept.indexOf(line);
        if (at !== -1) kept.splice(at, 1);
        return at === -1;
      });
      const context = `${kind}\n${JSON.stringify(before)}\n${JSON.stringify(after)}`;
      assert.equal(lost.length, kind === "text" ? 1 : 0, context);
      assert.equal(kept.length, kind === "mark" ? 0 : 1, context);
      if (before.endsWith("\n")) assert.ok(after.endsWith("\n"), context);
      board = next;
    }
  }
  assert.ok(applied > 20000, `${applied} edits applied`);
});

test("random edits leave every other line's bytes, order and done lane alone", () => {
  const pick = random(7);
  let applied = 0;
  // The file's lines, endings included, without blanks and without one card.
  const others = (board, card_id) =>
    board.preamble
      .concat(board.lanes.flatMap((l) => [l.heading, ...l.intro, ...l.cards.flatMap((c) => (c.id === card_id ? [] : [c.first, ...c.body, ...c.after])), ...l.outro]))
      .concat(board.epilogue)
      .filter((line) => line?.text.trim())
      .map((line) => line.text + line.eol);
  for (let round = 0; round < 20000; round += 1) {
    // Ending the file with a blank line keeps its end out of the comparison.
    const board = parse_board(`${random_file(pick)}\n\n`);
    const all = cards(board);
    if (!all.length) continue;
    const { id: card_id, after } = all[pick(all.length)];
    let next;
    try {
      next = pick(2)
        ? set_done(board, card_id, pick(2) === 0)
        : move_card(board, card_id, board.lanes[pick(board.lanes.length)].id, pick(5));
    } catch (error) {
      if (!(error instanceof BoardError)) throw error;
      continue;
    }
    if (next === board) continue;
    const complete = (from) => from.lanes.filter((l) => l.complete).map((l) => l.id);
    const context = `${JSON.stringify(write_board(board))}\n${JSON.stringify(write_board(next))}`;
    assert.deepEqual(complete(next), complete(board), context);
    // Prose after the moved card goes with it, and becomes the lane's when it lands last.
    if (after.length || find_card(next, card_id).card.after.length) continue;
    applied += 1;
    assert.deepEqual(others(next, card_id), others(board, card_id), context);
  }
  assert.ok(applied > 3000, `${applied} edits compared`);
});
