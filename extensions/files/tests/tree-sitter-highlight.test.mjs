import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { Language, Parser, Query } from "web-tree-sitter";

const { TreeSitterHighlighter } = await import("@/editor/code/tree-sitter-highlight");

await Parser.init();
const language = await Language.load(createRequire(import.meta.url).resolve("tree-sitter-javascript/tree-sitter-javascript.wasm"));
const query = new Query(language, '(identifier) @variable ((identifier) @constant (#match? @constant "^[A-Z]+$")) (string) @string');

function open(doc) {
  const state = EditorState.create({ doc });
  const view = { state, visibleRanges: [{ from: 0, to: Math.min(doc.length, 400) }], dispatched: 0 };
  view.dispatch = (spec) => {
    const tr = view.state.update(spec);
    view.dispatched += 1;
    view.state = tr.state;
    highlighter.update({ view, state: tr.state, startState: tr.startState, changes: tr.changes, docChanged: tr.docChanged, viewportChanged: false, transactions: [tr] });
  };
  const highlighter = new TreeSitterHighlighter(view, { Parser, language, query });
  return { view, highlighter };
}

function marks(decorations) {
  const out = [];
  decorations.between(0, 1e9, (from, to, value) => void out.push(`${from}-${to} ${value.spec.class}`));
  return out;
}

const until = async (hit) => {
  while (!hit()) await new Promise((resolve) => setTimeout(resolve, 5));
};

const LINE = 'const NAME = call("text", other);\n';

test("a small file is colored in its first turn", () => {
  const { highlighter } = open(LINE);
  assert.deepEqual(marks(highlighter.decorations), ["6-10 mxf-syn-constant", "18-24 mxf-syn-string"]);
  highlighter.destroy();
});

test("a large file parses over several turns, then colors the same", async () => {
  const { view, highlighter } = open(LINE.repeat(40_000));
  assert.equal(highlighter.tree, null);
  assert.equal(highlighter.decorations.size, 0);
  await until(() => highlighter.tree);
  assert.equal(view.dispatched, 1);
  assert.equal(highlighter.tree.rootNode.hasError, false);
  assert.equal(highlighter.tree.rootNode.childCount, 40_000);
  assert.deepEqual(marks(highlighter.decorations).slice(0, 2), ["6-10 mxf-syn-constant", "18-24 mxf-syn-string"]);
  highlighter.destroy();
});

test("an edit during the parse restarts it on the new text", async () => {
  const { view, highlighter } = open(LINE.repeat(40_000));
  view.dispatch({ changes: { from: 0, insert: "OTHER;\n" } });
  await until(() => highlighter.tree);
  assert.equal(highlighter.tree.rootNode.childCount, 40_001);
  assert.equal(marks(highlighter.decorations)[0], "0-5 mxf-syn-constant");
  highlighter.destroy();
});

test("closing the editor stops a parse under way", async () => {
  const { view, highlighter } = open(LINE.repeat(40_000));
  highlighter.destroy();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(view.dispatched, 0);
});
