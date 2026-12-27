// Reads a Markdown task file as lanes of cards and writes it back.
//
// Every line of the file is kept verbatim, line ending included, as
// `{ text, eol }` in exactly one place of the board, so writing a board that
// was not edited returns the text it was read from, byte for byte. What a line
// means (title, mark, card text) is derived beside it, never written from.

import {
  closes_fence,
  content_column,
  is_blank,
  is_complete_marker,
  is_done_mark,
  is_indented,
  is_lazy,
  is_thematic_break,
  lead_of,
  open_fence,
  read_heading,
  read_item,
  read_tasks,
  trailing_blanks,
} from "./line.js";

const BOM = "\uFEFF";
const DONE_TITLES = new Set(["done", "complete", "completed", "finished", "closed", "shipped"]);

// A lane's first card starts at most three spaces in.
const FIRST_CARD_LIMIT = 4;

function split_lines(text) {
  const lines = [];
  let start = 0;
  while (start < text.length) {
    const end = text.indexOf("\n", start);
    if (end === -1) {
      lines.push({ text: text.slice(start), eol: "" });
      break;
    }
    const crlf = end > start && text[end - 1] === "\r";
    lines.push({ text: text.slice(start, crlf ? end - 1 : end), eol: crlf ? "\r\n" : "\n" });
    start = end + 1;
  }
  return lines;
}

/** How many lines a leading YAML frontmatter takes. */
function frontmatter_length(lines) {
  if (lines[0]?.text.trimEnd() !== "---") return 0;
  const end = lines.findIndex((line, i) => i > 0 && /^(?:---|\.\.\.)$/.test(line.text.trimEnd()));
  return end + 1;
}

/** Where a trailing Obsidian Kanban settings block, with the rule above it, starts. */
function epilogue_start(lines, start) {
  const end = lines.length - trailing_blanks(lines);
  if (end <= start + 1 || lines[end - 1].text.trim() !== "%%") return lines.length;
  for (let i = end - 2; i >= start; i -= 1) {
    if (lines[i].text.trim() !== "%% kanban:settings" || !open_fence(lines[i + 1].text)) continue;
    const above = i - trailing_blanks(lines.slice(start, i));
    return above > start && is_thematic_break(lines[above - 1].text) ? above - 1 : i;
  }
  return lines.length;
}

export function parse_board(source) {
  const bom = source.startsWith(BOM) ? BOM : "";
  const lines = split_lines(source.slice(bom.length));
  const start = frontmatter_length(lines);
  const end = epilogue_start(lines, start);
  const crlf = lines.filter((line) => line.eol === "\r\n").length;
  const lf = lines.filter((line) => line.eol === "\n").length;

  const board = {
    bom,
    eol: crlf > lf ? "\r\n" : "\n",
    finalNewline: lines.length === 0 || lines.at(-1).eol !== "",
    preamble: lines.slice(0, start),
    lanes: [],
    epilogue: lines.slice(end),
    nextID: 1,
  };

  let lane = null;
  // "outside" covers the lines before a lane's first card, "body" the lines
  // under a card, "gap" the lines after a card's body.
  let mode = "outside";
  let fence = null;
  // Blank lines under a card, not yet known to belong to its body.
  let pending = [];

  const sink = (line) => {
    if (!lane) board.preamble.push(line);
    else if (lane.cards.length) lane.cards.at(-1).after.push(line);
    else lane.intro.push(line);
  };
  const end_body = () => {
    pending.forEach(sink);
    pending = [];
  };
  const start_lane = (heading, title) => {
    lane = { id: board.nextID++, heading, title, complete: false, intro: [], cards: [], outro: [] };
    board.lanes.push(lane);
    mode = "outside";
  };

  for (const line of lines.slice(start, end)) {
    const { text } = line;
    if (fence) {
      if (mode === "body") lane.cards.at(-1).body.push(line);
      else sink(line);
      const content = mode === "body" ? text.slice(lead_of(text).length) : text;
      if (closes_fence(fence, content)) fence = null;
      continue;
    }

    const last = lane?.cards.at(-1);
    const item = read_item(text);
    const limit = last ? content_column(last.prefix) : FIRST_CARD_LIMIT;
    const starts_card = item && item.indent < limit && (item.mark !== null || Boolean(lane?.heading));

    if (mode === "body" && !starts_card) {
      if (is_blank(text)) {
        pending.push(line);
        continue;
      }
      if (is_indented(text) || (pending.length === 0 && is_lazy(text))) {
        last.body.push(...pending, line);
        pending = [];
        fence = open_fence(text.slice(lead_of(text).length));
        continue;
      }
    }
    if (mode === "body") {
      end_body();
      mode = "gap";
    }

    const heading = read_heading(text);
    if (heading) {
      start_lane(line, heading.title);
    } else if (starts_card) {
      if (!lane) start_lane(null, null);
      lane.cards.push({ id: board.nextID++, first: line, ...item, body: [], after: [], gap: [] });
      mode = "body";
    } else {
      fence = open_fence(text);
      sink(line);
    }
  }
  end_body();
  board.lanes.forEach(settle_lane);
  return board;
}

/**
 * Sorts the lines after each card into the prose that moves with it (`after`)
 * and the blank lines up to the next card (`gap`). What follows the last card
 * is the lane's own `outro`.
 */
function settle_lane(lane) {
  const last = lane.cards.at(-1);
  if (last) {
    lane.outro = last.after;
    last.after = [];
  } else {
    lane.outro = lane.intro.splice(lane.intro.length - trailing_blanks(lane.intro));
  }
  for (const card of lane.cards) {
    card.gap = card.after.splice(card.after.length - trailing_blanks(card.after));
  }
  lane.complete = lane.heading !== null && lane.intro.some((line) => is_complete_marker(line.text));
}

export function write_board(board) {
  const lines = [...board.preamble];
  for (const lane of board.lanes) {
    if (lane.heading) lines.push(lane.heading);
    lines.push(...lane.intro);
    for (const card of lane.cards) lines.push(card.first, ...card.body, ...card.after, ...card.gap);
    lines.push(...lane.outro);
  }
  lines.push(...board.epilogue);

  // Only a line that was added, or that no longer ends the file, lacks an ending.
  return lines.reduce((text, line, i) => {
    const ends_file = i === lines.length - 1;
    const eol = ends_file && !board.finalNewline ? "" : line.eol || board.eol;
    return text + line.text + eol;
  }, board.bom);
}

// ---- Reading a board --------------------------------------------------------

export const is_done = (card) => is_done_mark(card.mark);

/** The lane done cards belong in: the first marked complete, else titled like Done. */
export function done_lane(board) {
  return (
    board.lanes.find((lane) => lane.complete) ??
    board.lanes.find((lane) => lane.title !== null && is_done_title(lane.title)) ??
    null
  );
}

function is_done_title(title) {
  return DONE_TITLES.has(title.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").toLowerCase());
}

export function find_card(board, id) {
  for (const lane of board.lanes) {
    const index = lane.cards.findIndex((card) => card.id === id);
    if (index !== -1) return { lane, index, card: lane.cards[index] };
  }
  return null;
}

/** A card's subtasks in order, as the subtask edits count them. */
export function subtasks(card) {
  return read_tasks(card.body).map(({ item }) => ({ done: is_done_mark(item.mark), text: item.text.trim() }));
}

/** The body's lines besides its subtasks, as text to show. */
export function notes(card) {
  const tasks = new Set(read_tasks(card.body).map((task) => task.index));
  const lines = card.body.filter((line, i) => !tasks.has(i) && !is_blank(line.text)).map((line) => line.text);
  const indent = Math.min(...lines.map((text) => lead_of(text).length));
  return lines.map((text) => text.slice(indent)).join("\n");
}

export function counts(board) {
  const cards = board.lanes.flatMap((lane) => lane.cards);
  const done = cards.filter(is_done).length;
  return { open: cards.length - done, done };
}
