import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { rich_markdown } from "../src/editor/viewers/rich-markdown.js";
import { slash_blocks } from "../src/editor/viewers/rich-markdown-commands.js";
import { cell_change, table_cells } from "../src/editor/viewers/markdown-table.js";

function editor(text, selection = { anchor: text.length }, lineBreak = "\n") {
  return {
    state: EditorState.create({
      doc: text, selection,
      extensions: [EditorState.lineSeparator.of(lineBreak), rich_markdown({ previewWidth: "wide" })],
    }),
    dispatch(transaction) { this.state = this.state.update(transaction).state; },
  };
}

function shortcut(view, key) {
  const binding = view.state.facet(keymap).flat().find((binding) => binding.key === key);
  return binding.run(view);
}

test("slash commands replace only the current query and position the caret inside a CRLF fence", () => {
  const text = "# Notes\r\n\r\n  /code";
  const view = editor(text, { anchor: text.replaceAll("\r\n", "\n").length }, "\r\n");
  const pos = view.state.selection.main.head;
  const result = slash_blocks({ state: view.state, pos });
  const code = result.options.find((option) => option.label === "Code block");
  code.apply(view, code, result.from, pos);
  assert.equal(view.state.sliceDoc(), "# Notes\r\n\r\n  ```\r\n  \r\n  ```");
  assert.equal(view.state.selection.main.head, view.state.doc.line(4).to);
});

test("the slash menu leaves paths, fenced code, YAML and text after the caret alone", () => {
  for (const [text, offset] of [
    ["path/to/file", 7], ["prefix /task", 12], ["/table suffix", 6],
    ["---\n/task\n---\nbody", 9], ["```md\n/task\n```", 11],
  ]) {
    const { state } = editor(text, { anchor: offset });
    assert.equal(slash_blocks({ state, pos: offset }), null, text);
  }
});

test("bold preserves surrounding whitespace and reverses without touching adjacent Markdown", () => {
  const text = "> Some words  and *more*";
  const view = editor(text, { anchor: 14, head: 7 });
  assert(shortcut(view, "Mod-b"));
  assert.equal(view.state.sliceDoc(), "> Some **words**  and *more*");
  assert.equal(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to), "words");
  assert(shortcut(view, "Mod-b"));
  assert.equal(view.state.sliceDoc(), text);
});

test("italic toggles an existing underscore and can format part of a word", () => {
  const view = editor("_prior_ then editing", { anchor: 1, head: 6 });
  assert(shortcut(view, "Mod-i"));
  assert.equal(view.state.sliceDoc(), "prior then editing");
  view.dispatch({ selection: { anchor: 13, head: 15 } });
  assert(shortcut(view, "Mod-i"));
  assert.equal(view.state.sliceDoc(), "prior then ed*it*ing");
});

test("inline shortcuts preserve literal blocks and paragraph boundaries", () => {
  for (const [text, from, to] of [
    ["---\ntitle: one\n---\n", 11, 14], ["```\nhello\n```", 4, 9], ["one\n\ntwo", 0, 8],
  ]) {
    const view = editor(text, { anchor: from, head: to });
    assert.equal(shortcut(view, "Mod-b"), false);
    assert.equal(view.state.sliceDoc(), text);
  }
});

function rendered_blocks(state) {
  const blocks = [];
  for (const source of state.facet(EditorView.decorations)) {
    const set = typeof source === "function" ? null : source;
    set?.between(0, state.doc.length, (from, to, deco) => {
      if (deco.spec.block) blocks.push({ from, to, kind: deco.spec.widget.constructor.name, source: deco.spec.widget.source });
    });
  }
  return blocks;
}

const TABLE = "| a | b |\n| --- | --- |\n| 1 | 2 |";
const MERMAID = "```mermaid\ngraph TD\n  A --> B\n```";

test("tables and closed mermaid fences render as blocks", () => {
  const text = `Intro\n\n${TABLE}\n\n${MERMAID}\n\n\`\`\`js\nx\n\`\`\`\n\n\`\`\`mermaid\nopen`;
  const { state } = editor(text, { anchor: 0 });
  const tableFrom = text.indexOf("| a");
  const fenceFrom = text.indexOf("```mermaid");
  assert.deepEqual(rendered_blocks(state), [
    { from: tableFrom, to: tableFrom + TABLE.length, kind: "TableWidget", source: TABLE },
    { from: fenceFrom, to: fenceFrom + MERMAID.length, kind: "MermaidWidget", source: "graph TD\n  A --> B" },
  ]);
});

test("a block turns back into source only while the focused caret is in it", () => {
  const text = `Intro\n\n${TABLE}\n\nOutro`;
  const view = editor(text, { anchor: text.indexOf("1 |") });
  assert.equal(rendered_blocks(view.state).length, 1, "unfocused editors render every block");
  view.dispatch({ effects: view.state.facet(EditorView.focusChangeEffect)[0](view.state, true) });
  assert.equal(rendered_blocks(view.state).length, 0);
  view.dispatch({ selection: { anchor: text.length } });
  assert.equal(rendered_blocks(view.state).length, 1);
});

test("tables inside quotes stay as styled source", () => {
  const { state } = editor(`> ${TABLE.replaceAll("\n", "\n> ")}`, { anchor: 0 });
  assert.deepEqual(rendered_blocks(state), []);
});

test("table cells keep their offsets and escaped pipes", () => {
  assert.deepEqual(table_cells("| a | b \\| c |  |"), [
    { from: 2, to: 3, text: "a" }, { from: 6, to: 12, text: "b \\| c" }, { from: 15, to: 15, text: "" },
  ]);
  assert.deepEqual(table_cells("a|b").map((c) => c.text), ["a", "b"]);
});

test("editing a cell rewrites only that cell's Markdown", () => {
  const apply = (source, change) => source.slice(0, change.from) + change.insert + source.slice(change.to);
  assert.equal(apply(TABLE, cell_change(TABLE, 1, 1, "two | 2")), "| a | b |\n| --- | --- |\n| 1 | two \\| 2 |");
  assert.equal(apply(TABLE, cell_change(TABLE, 0, 0, "head")), "| head | b |\n| --- | --- |\n| 1 | 2 |");
  const short = "| a | b |\n| --- | --- |\n| 1 |";
  assert.equal(apply(short, cell_change(short, 1, 1, "x")), "| a | b |\n| --- | --- |\n| 1 | x |");
  const empty = "| a |\n| --- |\n|  |";
  assert.equal(apply(empty, cell_change(empty, 1, 0, "x")), "| a |\n| --- |\n| x |");
});

test("typing spaces at the end of a cell does not pile up padding", () => {
  const apply = (source, change) => source.slice(0, change.from) + change.insert + source.slice(change.to);
  let source = TABLE;
  for (const text of ["2 ", "2  ", "2  x"]) source = apply(source, cell_change(source, 1, 1, text));
  assert.equal(source, "| a | b |\n| --- | --- |\n| 1 | 2 x |");
});
