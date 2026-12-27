import assert from "node:assert/strict";
import { test } from "node:test";
import { keep_ids } from "../src/board/edit.js";
import { parse_board } from "../src/board/parse.js";
import { follow, open_editor } from "../src/editor.js";
import { concerns, project_files } from "../src/files.js";

const TEXT = "## Todo\n- [ ] a\n  - [ ] one\n  - [ ] two\n- [ ] b\n";
const board = parse_board(TEXT);
const reread = (text) => keep_ids(parse_board(text), board);
const [a] = board.lanes[0].cards;

test("a draft stays open when something else in the file changes", () => {
  const editor = open_editor(board, { kind: "card", card: a.id });
  editor.value = "mine";
  const result = follow(editor, reread(TEXT.replace("- [ ] b", "- [ ] new\n- [ ] b")));
  assert.equal(result.editor.value, "mine");
  assert.equal(result.editor.changed_to, null);
});

test("a draft is flagged when its card's text changes", () => {
  const editor = open_editor(board, { kind: "card", card: a.id });
  editor.value = "mine";
  const result = follow(editor, reread(TEXT.replace("[ ] a", "[ ] theirs")));
  assert.equal(result.editor.value, "mine");
  assert.equal(result.editor.changed_to, "theirs");
});

test("an editor nobody typed in just follows the file", () => {
  const editor = open_editor(board, { kind: "card", card: a.id });
  assert.equal(follow(editor, reread(TEXT.replace("[ ] a", "[ ] theirs"))).editor.value, "theirs");
  assert.deepEqual(follow(open_editor(board, { kind: "card", card: a.id }), reread("")), { editor: null, lost: null });
});

test("a draft whose place is gone is handed back", () => {
  const editor = open_editor(board, { kind: "card", card: a.id });
  editor.value = "mine";
  assert.equal(follow(editor, reread("## Other\n")).lost.value, "mine");
  editor.value = "still mine";
  assert.equal(follow(editor, null).lost.value, "still mine", "also when the file is gone");
});

test("a subtask's editor follows it within its card", () => {
  const editor = open_editor(board, { kind: "subtask", card: a.id, index: 1 });
  editor.value = "mine";
  const moved = follow(editor, reread(TEXT.replace("  - [ ] one\n", "")));
  assert.equal(moved.editor.index, 0);
  assert.equal(follow(moved.editor, reread(TEXT.replace("two", "2"))).lost.value, "mine");
});

test("change events match the file on any platform", () => {
  const event = (path) => ({ path, projectPath: "C:\\code\\app" });
  assert.ok(concerns(event("C:\\code\\app/TODO.md"), "TODO.md"));
  assert.ok(concerns(event("C:\\code\\app/docs/plan.md"), "docs/plan.md"));
  assert.ok(concerns(event("C:\\code\\app"), "TODO.md"), "a rescan of the project");
  assert.ok(!concerns(event("C:\\code\\app/MYTODO.md"), "TODO.md"));
});

test("only a file missing from its folder reads as missing", async () => {
  const muxy = (names) => ({
    files: {
      read: async () => {
        throw new Error("nope");
      },
      list: async (path) => {
        assert.equal(path, "docs");
        return names.map((name) => ({ name }));
      },
    },
  });
  assert.equal(await project_files(muxy(["other.md"]), "p").read("docs/a.md"), null);
  await assert.rejects(project_files(muxy(["a.md"]), "p").read("docs/a.md"), /nope/);
});
