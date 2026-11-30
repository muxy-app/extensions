import assert from "node:assert/strict";
import test from "node:test";
import { install_storage } from "./support/dom-stubs.mjs";

install_storage();
const { read_table_widths, table_key, write_table_widths } = await import("../src/editor/viewers/table-widths.js");

test("a table's widths are remembered per file by its header", () => {
  const key = table_key("| Path | What it is |");
  assert.equal(key, "Path|What it is");
  write_table_widths("docs/a.md", key, [140.4, 380.6]);
  assert.deepEqual(read_table_widths("docs/a.md", key), [140, 381]);
  assert.equal(read_table_widths("docs/b.md", key), null);
  assert.equal(read_table_widths("docs/a.md", "Other"), null);
});

test("renaming a header moves its widths, and resetting forgets them", () => {
  write_table_widths("docs/c.md", "A|B", [100, 200]);
  write_table_widths("docs/c.md", "A2|B", [100, 200], "A|B");
  assert.equal(read_table_widths("docs/c.md", "A|B"), null);
  assert.deepEqual(read_table_widths("docs/c.md", "A2|B"), [100, 200]);
  write_table_widths("docs/c.md", "A2|B", null);
  assert.equal(read_table_widths("docs/c.md", "A2|B"), null);
  assert.equal(JSON.parse(localStorage.getItem("muxy.files.table-widths"))["docs/c.md"], undefined);
});

test("files without a path or with bad stored data have no widths", () => {
  write_table_widths(null, "A", [1]);
  assert.equal(read_table_widths(null, "A"), null);
  localStorage.setItem("muxy.files.table-widths", JSON.stringify({ "x.md": { tables: { A: ["wide"] } } }));
  assert.equal(read_table_widths("x.md", "A"), null);
});
