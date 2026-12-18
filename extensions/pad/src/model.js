// Pure logic: no DOM, no Muxy API. Unit-tested in test/model.test.mjs.

const AUTO_NAME = /^\d{4}-\d{2}-\d{2}-\d{4}(-\d+)?\.md$/;
const HEADING = /^(#{1,6})\s+(.*)$/;

const pad2 = (n) => String(n).padStart(2, "0");

// Name of a note created now: YYYY-MM-DD-HHMM.md (local time).
export function newNoteName(now) {
  const d = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  return `${d}-${pad2(now.getHours())}${pad2(now.getMinutes())}.md`;
}

export function isAutoName(name) {
  return AUTO_NAME.test(name);
}

// First line that is a Markdown heading, or empty string.
export function firstHeading(text) {
  return text.split("\n").find((line) => HEADING.test(line)) ?? "";
}

// "# Release Checklist!" -> "release-checklist". Empty when nothing ASCII is left.
export function slugFromText(text) {
  return text
    .replace(/^#+\s*/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function sortNotes(notes) {
  return [...notes].sort((a, b) => b.mtime - a.mtime);
}

// Inline style for the editor; empty object means "keep the stylesheet's monospace default".
export function fontStyle({ size, family }) {
  const style = {};
  if (size) style.fontSize = `${size}px`;
  if (family && family.trim()) style.fontFamily = family.trim();
  return style;
}

export const DEFAULT_NOTES_FOLDER = "~/Documents/Pad";

export function notesFolder(setting) {
  const value = typeof setting === "string" ? setting.trim() : "";
  return value || DEFAULT_NOTES_FOLDER;
}
