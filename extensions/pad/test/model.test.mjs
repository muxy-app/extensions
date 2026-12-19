import { test } from "node:test";
import assert from "node:assert/strict";
import {
  newNoteName,
  isAutoName,
  slugFromText,
  sortNotes,
  firstHeading,
  fontStyle,
} from "../src/model.js";

test("newNoteName uses local date and time, no seconds", () => {
  const now = new Date(2026, 11, 12, 14, 5, 9);
  assert.equal(newNoteName(now), "2026-12-12-1405.md");
});

test("isAutoName recognises timestamp names only", () => {
  assert.equal(isAutoName("2026-12-12-1405.md"), true);
  assert.equal(isAutoName("release-checklist.md"), false);
});

test("slugFromText makes lowercase ascii hyphen slugs and drops empty results", () => {
  assert.equal(slugFromText("# Release Checklist!"), "release-checklist");
  assert.equal(slugFromText("  Ideas  for   KDE  "), "ideas-for-kde");
  assert.equal(slugFromText("***"), "");
});

test("sortNotes puts most recently modified first", () => {
  const notes = [
    { name: "a.md", mtime: 100 },
    { name: "b.md", mtime: 300 },
    { name: "c.md", mtime: 200 },
  ];
  assert.deepEqual(sortNotes(notes).map((n) => n.name), ["b.md", "c.md", "a.md"]);
});

test("fontStyle returns inherit values when nothing is configured", () => {
  assert.deepEqual(fontStyle({ size: null, family: "" }), {});
  assert.deepEqual(fontStyle({ size: 14, family: "Menlo" }), {
    fontSize: "14px",
    fontFamily: "Menlo",
  });
});

test("isAutoName also accepts a same-minute suffix", () => {
  assert.equal(isAutoName("2026-12-12-1405-2.md"), true);
});

test("firstHeading returns the first heading line, or empty string", () => {
  assert.equal(firstHeading("intro\n## Plan\n# Later"), "## Plan");
  assert.equal(firstHeading("no heading here"), "");
});

test("notesFolder falls back to the default for an empty or blank setting", async () => {
  const { notesFolder, DEFAULT_NOTES_FOLDER } = await import("../src/model.js");
  assert.equal(notesFolder(undefined), DEFAULT_NOTES_FOLDER);
  assert.equal(notesFolder("   "), DEFAULT_NOTES_FOLDER);
  assert.equal(notesFolder("  ~/Vault/Notes "), "~/Vault/Notes");
});
