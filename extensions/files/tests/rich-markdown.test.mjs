import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { rich_markdown } from "../src/editor/viewers/rich-markdown.js";
import { slash_blocks } from "../src/editor/viewers/rich-markdown-commands.js";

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
