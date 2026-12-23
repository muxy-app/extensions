import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { getIndentation, indentUnit } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { highlightCode, tagHighlighter, tags as t } from "@lezer/highlight";
import { Language, Parser, Query } from "web-tree-sitter";

const { blood } = await import("@/editor/code/blood-language");
const { language_for, language_for_name } = await import("@/editor/code/languages");
const { grammar_for } = await import("@/editor/code/tree-sitter-langs");
const { stroke_icon } = await import("@/shared/icons");
const { tab_symbol } = await import("@/shared/file-types");
const { language_id } = await import("@/shared/icon-themes/language-ids");
const { TreeSitterHighlighter } = await import("@/editor/code/tree-sitter-highlight");

const CODE = `#!/usr/bin/env blood
namespace shop.cart
/// A line item.
@derive(Copy, Eq)
pub struct Line {
    qty: u64 = 0x1fu64
}
// Adds.
pub fn Line.total(self: Line, all: u64) -> u64 needs { std.sys.Fs } {
    let ok = true
    let s = "hi $name \${user.get("k")} $$ \\n end"
    let raw = r#"a "quoted" \${x}"#
    let c = '\\''
    all.match(1..=3) ?? .None
}
`;

const highlighter = tagHighlighter([
  { tag: t.keyword, class: "keyword" },
  { tag: t.string, class: "string" },
  { tag: [t.escape, t.character], class: "escape" },
  { tag: [t.number, t.bool], class: "constant" },
  { tag: t.self, class: "constant" },
  { tag: t.comment, class: "comment" },
  { tag: t.typeName, class: "type" },
  { tag: t.function(t.variableName), class: "function" },
  { tag: t.constant(t.variableName), class: "hole" },
  { tag: t.attributeName, class: "attribute" },
]);

function tokens(code) {
  const out = [];
  highlightCode(code, blood().language.parser.parse(code), highlighter, (text, cls) => cls && out.push(`${cls}:${text}`), () => {});
  return out;
}

test("the streaming mode colors Blood", () => {
  const found = tokens(CODE);
  for (const token of [
    "comment:#!/usr/bin/env blood", "keyword:namespace", "comment:/// A line item.", "attribute:@derive", "type:Copy",
    "keyword:pub", "keyword:struct", "type:Line", "type:u64", "constant:0x1fu64", "comment:// Adds.", "keyword:fn",
    "function:total", "constant:self", "keyword:needs", "constant:true", "hole:$name", "function:get", 'string:"k"',
    "escape:$$", "escape:\\n", 'string:r#"a "quoted" ${x}"#', "escape:'\\''", "constant:1", "constant:3", "type:None",
  ]) {
    assert.ok(found.includes(token), `${token} in ${found.join(" | ")}`);
  }
  // After a dot, or without a block, these words are ordinary names.
  assert.ok(found.includes("function:match"));
  assert.ok(!found.includes("keyword:all"));
  assert.ok(tokens("race { a() }").includes("keyword:race"));
});

test("block strings end at quotes that start a line", () => {
  const found = tokens('let a = """\n    say "hi" """ $x\n    """\nlet b = 1\n');
  assert.ok(found.includes("hole:$x"));
  assert.deepEqual(found.slice(-2), ["keyword:let", "constant:1"]);
});

test("Blood indents by bracket and toggles line comments", () => {
  const doc = 'fn f() {\n    g({\n        x\n    })\n    let s = "}"\n}\n';
  const state = EditorState.create({ doc, extensions: [blood(), indentUnit.of("    ")] });
  const indents = [];
  for (let line = 1; line <= 6; line += 1) indents.push(getIndentation(state, state.doc.line(line).from));
  assert.deepEqual(indents, [0, 4, 8, 4, 4, 0]);
  assert.deepEqual(state.languageDataAt("commentTokens", 0), [{ line: "//" }]);
});

test("Blood is found by file name and by Markdown fence name", async () => {
  assert.equal(grammar_for("src/main.blood"), "blood");
  assert.equal((await language_for("src/main.blood")).language.name, "blood");
  assert.equal((await language_for_name("blood")).language.name, "blood");
});

test("Blood files have their own icon", () => {
  assert.notEqual(stroke_icon("main.blood"), stroke_icon("main.unknown"));
  assert.equal(tab_symbol("main.blood"), "drop");
  assert.equal(language_id("main.blood"), "blood");
});

test("the bundled grammar parses Blood and its query colors it", async () => {
  const vendor = new URL("../vendor/tree-sitter-blood/", import.meta.url);
  await Parser.init();
  const language = await Language.load(new Uint8Array(await readFile(new URL("tree-sitter-blood.wasm", vendor))));
  const queries = [new URL("highlights.scm", vendor), new URL("../src/editor/code/blood-highlights.scm", import.meta.url)];
  const query = new Query(language, (await Promise.all(queries.map((url) => readFile(url, "utf8")))).join("\n"));
  const state = EditorState.create({ doc: CODE });
  const view = { state, visibleRanges: [{ from: 0, to: CODE.length }] };
  const highlighted = new TreeSitterHighlighter(view, { Parser, language, query });
  assert.equal(highlighted.tree.rootNode.hasError, false, highlighted.tree.rootNode.toString());
  const found = new Set();
  highlighted.decorations.between(0, CODE.length, (from, to, mark) => {
    found.add(`${mark.spec.class.replace("mxf-syn-", "")}:${CODE.slice(from, to)}`);
  });
  for (const token of ["keyword:namespace", "comment:// Adds.", "keyword:pub", "type:u64", "constant:0x1fu64", "keyword:fn", "constant:true", "regexp:$name", "escape:$$", "type:Line", "function:total", "type:Fs", "property:qty", "function:get", "function:match"]) {
    assert.ok(found.has(token), `${token} in ${[...found].join(" | ")}`);
  }
  assert.ok(!found.has("function:Line"));
  highlighted.destroy();
});
