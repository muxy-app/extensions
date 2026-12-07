import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Language, Parser, Query } from "web-tree-sitter";

const { grammar_for } = await import("@/editor/code/tree-sitter-langs");

const VENDOR = new URL("../vendor/tree-sitter-elixir/", import.meta.url);

test("Elixir sources and scripts use the Elixir grammar", () => {
  assert.equal(grammar_for("lib/app.ex"), "elixir");
  assert.equal(grammar_for("mix.exs"), "elixir");
  assert.equal(grammar_for("test/app_test.exs"), "elixir");
});

test("the vendored Elixir grammar loads and its highlight query captures code", async () => {
  await Parser.init();
  const language = await Language.load(await readFile(new URL("tree-sitter-elixir.wasm", VENDOR)));
  const query = new Query(language, await readFile(new URL("highlights.scm", VENDOR), "utf8"));
  const parser = new Parser();
  parser.setLanguage(language);
  const tree = parser.parse('defmodule Demo do\n  def greet(name), do: "Hi #{name}"\nend\n');
  assert.equal(tree.rootNode.hasError, false);

  const names = (text) => query.captures(tree.rootNode).filter((c) => c.node.text === text).map((c) => c.name);
  assert.ok(names("defmodule").includes("keyword"));
  assert.ok(names("Demo").includes("module"));
  assert.ok(names("greet").includes("function"));
  assert.ok(names('"Hi #{name}"').includes("string"));

  tree.delete();
  parser.delete();
});
