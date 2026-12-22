import assert from "node:assert/strict";
import test from "node:test";
import { load_frontmatter_parser, split_frontmatter } from "@/editor/viewers/frontmatter";

test("a file without frontmatter needs no parser", () => {
  assert.equal(load_frontmatter_parser("# Title\n\n---\n"), null);
  assert.deepEqual(split_frontmatter("# Title\n"), { fields: [], body: "# Title\n" });
});

test("frontmatter is split off once its parser is loaded", async () => {
  const source = "---\ntitle: Hello\ntags: [a, b]\n---\n# Body\n";
  await load_frontmatter_parser(source);
  assert.equal(load_frontmatter_parser(source), null);
  assert.deepEqual(split_frontmatter(source), {
    fields: [{ key: "title", value: "Hello" }, { key: "tags", value: "a, b" }],
    body: "# Body\n",
  });
  assert.deepEqual(split_frontmatter("---\n: [bad\n---\nx"), { fields: [], body: "---\n: [bad\n---\nx" });
});
