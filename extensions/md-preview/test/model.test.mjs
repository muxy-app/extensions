import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import createDOMPurify from "dompurify";
import { dirname, resolveRelative, renderMarkdown } from "../src/model.js";

const sanitize = (h) => createDOMPurify(new JSDOM("").window).sanitize(h);

test("dirname of nested and top-level paths", () => {
  assert.equal(dirname("docs/a/README.md"), "docs/a");
  assert.equal(dirname("README.md"), "");
});

test("resolveRelative joins and normalizes dot segments", () => {
  assert.equal(resolveRelative("docs/a", "../img/x.png"), "docs/img/x.png");
  assert.equal(resolveRelative("", "./b.md"), "b.md");
  assert.equal(resolveRelative("docs", "../../outside.md"), null);
});

test("renderMarkdown renders headings and tables", () => {
  const html = renderMarkdown("# Hi\n\n| a | b |\n|---|---|\n| 1 | 2 |\n", sanitize);
  assert.match(html, /<h1[^>]*>Hi<\/h1>/);
  assert.match(html, /<table>/);
});

test("renderMarkdown strips scripts and inline handlers", () => {
  const html = renderMarkdown('<script>alert(1)</script><img src=x onerror="alert(1)">', sanitize);
  assert.doesNotMatch(html, /<script|onerror/i);
});
