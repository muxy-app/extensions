// Line classification: the few Markdown block starts the board format reads
// (list items, level-2 headings, fences, thematic breaks).

const TAB_STOP = 4;

export const is_blank = (text) => /^[ \t]*$/.test(text);
export const is_indented = (text) => /^[ \t]/.test(text);
export const is_complete_marker = (text) => text.trim() === "**Complete**";
export const is_done_mark = (mark) => mark === "x" || mark === "X" || mark === "-";
export const lead_of = (text) => /^[ \t]*/.exec(text)[0];

/** Columns `text` spans from column 0, tabs advancing to the next stop. */
export function width(text) {
  let column = 0;
  for (const ch of text) column += ch === "\t" ? TAB_STOP - (column % TAB_STOP) : 1;
  return column;
}

/** `text` past at most three spaces of indentation, or null when indented further. */
function block_start(text) {
  const lead = lead_of(text);
  return lead.length <= 3 && !lead.includes("\t") ? text.slice(lead.length) : null;
}

export function is_thematic_break(text) {
  const rest = block_start(text);
  return rest !== null && /^([*_-])[ \t]*(?:\1[ \t]*){2,}$/.test(rest);
}

/**
 * Reads a list item's first line: `prefix` is the indentation, bullet and
 * spacing, `mark` the checkbox's character or null, `text` what follows.
 */
export function read_item(text) {
  const match = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(text);
  if (!match || is_thematic_break(text)) return null;
  const prefix = match[0];
  const rest = text.slice(prefix.length);
  const checkbox = /^\[([^\]])\](?: |$)/su.exec(rest);
  return {
    indent: width(match[1]),
    prefix,
    mark: checkbox ? checkbox[1] : null,
    text: checkbox ? rest.slice(checkbox[0].length) : rest,
  };
}

/** The column an item's content starts at; a bare bullet's is one past it. */
export function content_column(prefix) {
  return width(prefix) + (/[ \t]$/.test(prefix) ? 0 : 1);
}

/** Splits a `## Title ##` line around its title, or null for any other line. */
export function read_heading(text) {
  const open = /^ {0,3}##(?=[ \t]|$)[ \t]*/.exec(text);
  if (!open) return null;
  const rest = text.slice(open[0].length).replace(/[ \t]+$/, "");
  const title = /^#+$/.test(rest) ? "" : rest.replace(/[ \t]+#+$/, "");
  return { before: open[0], title, after: text.slice(open[0].length + title.length) };
}

function is_heading(text) {
  const rest = block_start(text);
  return rest !== null && /^#{1,6}(?:[ \t]|$)/.test(rest);
}

/** The code fence `text` opens, or null. */
export function open_fence(text) {
  const rest = block_start(text);
  const match = rest === null ? null : /^(`{3,}|~{3,})(.*)$/s.exec(rest);
  if (!match || (match[1][0] === "`" && match[2].includes("`"))) return null;
  return { marker: match[1][0], length: match[1].length };
}

export function closes_fence(fence, text) {
  const rest = block_start(text);
  if (rest === null) return false;
  let length = 0;
  while (rest[length] === fence.marker) length += 1;
  return length >= fence.length && is_blank(rest.slice(length));
}

/** Whether `text` may continue the paragraph above it without indentation. */
export function is_lazy(text) {
  return (
    !is_blank(text) &&
    !is_indented(text) &&
    !read_item(text) &&
    !is_heading(text) &&
    !open_fence(text) &&
    !is_thematic_break(text)
  );
}

/** Task items in a card's body as `{ index, item }`, skipping fenced code. */
export function read_tasks(lines) {
  const tasks = [];
  let fence = null;
  lines.forEach((line, index) => {
    const content = line.text.slice(lead_of(line.text).length);
    if (fence) {
      if (closes_fence(fence, content)) fence = null;
      return;
    }
    fence = open_fence(content);
    if (fence) return;
    const item = read_item(line.text);
    if (item && item.mark !== null) tasks.push({ index, item });
  });
  return tasks;
}

export function trailing_blanks(lines) {
  let count = 0;
  while (count < lines.length && is_blank(lines[lines.length - 1 - count].text)) count += 1;
  return count;
}
