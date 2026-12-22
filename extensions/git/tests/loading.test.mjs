import { test } from "node:test";
import assert from "node:assert/strict";
import { lastResult } from "@/core/memo";
import { chunk, splitFiles } from "@/core/read-files";
import { parseCommitShow } from "@/core/commits";
import { parsePorcelain, statusKey } from "@/core/status";
import { samePatches, textHash } from "@/diff/patch";

test("lastResult reuses the value until an argument changes", () => {
  let calls = 0;
  const parse = lastResult((a, b) => ({ sum: a + b, call: (calls += 1) }));
  assert.equal(parse(1, 2), parse(1, 2));
  assert.equal(calls, 1);
  assert.equal(parse(1, 3).sum, 4);
  assert.equal(calls, 2);
});

test("splitFiles pairs contents with exit statuses and flags cut-off files", () => {
  assert.deepEqual(splitFiles("a\nMARK0MARK1bMARK0", "MARK", 4), [
    { state: "ok", content: "a\n" },
    { state: "failed", content: "" },
    { state: "ok", content: "b" },
    { state: "missing", content: "" },
  ]);
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});

test("parseCommitShow separates the details from the patch", () => {
  const patch = "diff --git a/a b/a\n+x\0y\n";
  const { details, patch: parsed } = parseCommitShow(`${["abc123", "abc", "Ada", "a@b.c", "2026-01-01", "p1 p2", "Subject\n\nBody\n"].join("\0")}\0\n${patch}`);
  assert.equal(details.subject, "Subject");
  assert.equal(details.body, "Body");
  assert.deepEqual(details.parents, ["p1", "p2"]);
  assert.equal(parsed, patch);
  assert.equal(parseCommitShow("h\0h\0a\0e\0d\0\0Empty\n\0\n").patch, "");
});

test("parsePorcelain knows whether the branch tracks a live upstream", () => {
  const tracks = (line) => parsePorcelain(`${line}\0`).hasUpstream;
  assert.equal(tracks("## main...origin/main"), true);
  assert.equal(tracks("## main...origin/main [ahead 1, behind 2]"), true);
  assert.equal(tracks("## main...origin/main [gone]"), false);
  assert.equal(tracks("## main"), false);
  assert.equal(tracks("## HEAD (no branch)"), false);
  assert.equal(tracks("## No commits yet on main...origin/main"), false);
  assert.notEqual(statusKey(parsePorcelain("## main\0")), statusKey(parsePorcelain("## main...origin/main\0")));
});

test("samePatches compares every group and note", () => {
  const source = (patch, notes = []) => ({ groups: [{ id: "staged", patch }], notes });
  assert.equal(samePatches(source("a"), source("a")), true);
  assert.equal(samePatches(source("a"), source("b")), false);
  assert.equal(samePatches(source("a"), source("a", ["cut"])), false);
  assert.equal(samePatches(source("a"), null), false);
});

test("textHash tells apart edits that keep the line count", () => {
  assert.equal(textHash(["a\n", "b\n"]), textHash(["a\n", "b\n"]));
  assert.notEqual(textHash(["a\n", "b\n"]), textHash(["a\n", "c\n"]));
});
