import { html, inline_html } from "./markdown-inline.js";
import { h } from "@/shared/dom";

export function is_table_separator(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

/**
 * The cells of a table row with their offsets in the line, trimmed. An empty
 * cell sits one space after its opening pipe, so typing into it reads
 * naturally. An escaped pipe (`\|`) stays inside its cell.
 */
export function table_cells(line) {
  let start = line.length - line.trimStart().length;
  if (line[start] === "|") start += 1;
  let end = line.trimEnd().length;
  if (end > start && line[end - 1] === "|" && line[end - 2] !== "\\") end -= 1;
  const cells = [];
  let cellStart = start;
  for (let i = start; i <= end; i++) {
    if (i < end && (line[i] !== "|" || line[i - 1] === "\\")) continue;
    let from = cellStart;
    let to = i;
    while (from < to && /\s/.test(line[from])) from += 1;
    while (to > from && /\s/.test(line[to - 1])) to -= 1;
    if (from === to) from = to = Math.min(cellStart + 1, i);
    cells.push({ from, to, text: line.slice(from, to) });
    cellStart = i + 1;
  }
  return cells;
}

/** A cell's Markdown as the writer sees it: escaped pipes shown plain. */
export function cell_text(raw) {
  return raw.replace(/\\\|/g, "|");
}

function split_table_row(line) {
  return table_cells(line).map((cell) => cell_text(cell.text));
}

function table_alignments(line) {
  return split_table_row(line).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    return left ? "left" : null;
  });
}

/** Source line of table row `row`, where row 0 is the header. */
export function row_line(row) {
  return row === 0 ? 0 : row + 1;
}

/**
 * The edit that sets one cell of a table to `text`, as offsets into the
 * table's source. Pipes are escaped, whitespace collapses, and the text is
 * trimmed like the cell it replaces, so padding never piles up; a row
 * missing that cell gets empty cells up to it.
 */
export function cell_change(source, row, col, text) {
  const lines = source.split("\n");
  const index = row_line(row);
  const line = lines[index];
  const lineStart = lines.slice(0, index).reduce((sum, l) => sum + l.length + 1, 0);
  const insert = text.replace(/\s+/g, " ").trim().replace(/\\?\|/g, "\\|");
  const cells = table_cells(line);
  if (col < cells.length) {
    return { from: lineStart + cells[col].from, to: lineStart + cells[col].to, insert };
  }
  let rebuilt = line.trimEnd();
  if (!rebuilt.endsWith("|") || rebuilt.endsWith("\\|")) rebuilt += " |";
  for (let i = cells.length; i <= col; i++) rebuilt += i === col ? ` ${insert} |` : "  |";
  return { from: lineStart, to: lineStart + line.length, insert: rebuilt };
}

/**
 * A GFM table from its source lines: header, separator, then body rows. Each
 * cell carries its row, column, and raw Markdown in data attributes.
 */
export function render_table(lines) {
  const headers = split_table_row(lines[0]);
  const aligns = table_alignments(lines[1]);
  const cell = (tag, row, col) => {
    const raw = table_cells(lines[row_line(row)])[col]?.text ?? "";
    const node = html(tag, inline_html(cell_text(raw)));
    node.dataset.row = row;
    node.dataset.col = col;
    node.dataset.raw = raw;
    if (aligns[col]) node.style.textAlign = aligns[col];
    return node;
  };
  const rows = lines.length - 2;
  return h(
    "table",
    {},
    h("thead", {}, h("tr", {}, headers.map((_, col) => cell("th", 0, col)))),
    h("tbody", {}, Array.from({ length: rows }, (_, i) => h("tr", {}, headers.map((_, col) => cell("td", i + 1, col))))),
  );
}
