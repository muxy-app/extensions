// Board edits. Each takes a board and returns a new one, changing only the
// lines it is about; an edit with nothing to change returns the same board.
//
// Every edit is written and read back before it is accepted: when the file
// would not read as exactly the board that was asked for (a card swallowing
// the next one, say), the edit fails with a BoardError and nothing changes.

import {
  closes_fence,
  content_column,
  is_blank,
  is_complete_marker,
  is_done_mark,
  is_indented,
  lead_of,
  open_fence,
  read_heading,
  read_item,
  read_tasks,
  trailing_blanks,
  width,
} from "./line.js";
import { replace_meta } from "./meta.js";
import { done_lane, find_card, is_done, parse_board, write_board } from "./parse.js";

export class BoardError extends Error {}

const blank = () => ({ text: "", eol: "" });
const one_line = (text) => text.replace(/\s*[\r\n]+\s*/g, " ").trim();

function clone(board) {
  return {
    ...board,
    preamble: [...board.preamble],
    epilogue: [...board.epilogue],
    lanes: board.lanes.map((lane) => ({
      ...lane,
      intro: [...lane.intro],
      outro: [...lane.outro],
      cards: lane.cards.map((card) => ({ ...card, body: [...card.body], after: [...card.after], gap: [...card.gap] })),
    })),
  };
}

function change(board, edit) {
  const draft = clone(board);
  if (edit(draft) === false) return board;
  const next = parse_board(write_board(draft));
  // An untitled lane exists only through its cards.
  const lanes = draft.lanes.filter((lane) => lane.heading || lane.cards.length);
  const body_text = (card) => {
    const kept = card.body.slice(0, card.body.length - trailing_blanks(card.body));
    return kept.map((line) => line.text).join("\n");
  };
  const same_card = (a, b) => b && a.first.text === b.first.text && body_text(a) === body_text(b);
  const same =
    lanes.length === next.lanes.length &&
    draft.epilogue.length === next.epilogue.length &&
    lanes.every((lane, l) => {
      const read = next.lanes[l];
      return (
        lane.title === read.title &&
        lane.complete === read.complete &&
        lane.cards.length === read.cards.length &&
        lane.cards.every((card, c) => same_card(card, read.cards[c]))
      );
    });
  if (!same) throw new BoardError("That change would alter how the rest of the file reads, so it was not made.");
  lanes.forEach((lane, l) => {
    next.lanes[l].id = lane.id;
    lane.cards.forEach((card, c) => {
      next.lanes[l].cards[c].id = card.id;
    });
  });
  next.nextID = draft.nextID;
  return next;
}

// ---- Cards ------------------------------------------------------------------

function set_first(card, text) {
  card.first = { ...card.first, text };
  Object.assign(card, read_item(text));
}

const spaced = (prefix) => (/[ \t]$/.test(prefix) ? prefix : `${prefix} `);

/** Marks a card done or open, keeping a mark that already says so. */
function mark_card(card, done) {
  if (is_done(card) === done) return;
  set_first(card, with_mark(card.first.text, card, done ? "x" : " "));
}

function with_mark(line, item, mark) {
  if (item.mark === null) return `${spaced(item.prefix)}[${mark}]${item.text ? ` ${item.text}` : ""}`;
  const at = item.prefix.length + 1;
  return line.slice(0, at) + mark + line.slice(at + item.mark.length);
}

/** Whether most neighbouring cards are separated by blank lines, or null without any to tell. */
function is_loose(lanes) {
  const pairs = lanes.flatMap((lane) => lane.cards.slice(0, -1));
  const plain = pairs.filter((card) => card.after.length === 0);
  const sample = plain.length ? plain : pairs;
  return sample.length ? sample.filter((card) => card.gap.length > 0).length * 2 > sample.length : null;
}

/** Takes a card out with the prose and the blank lines after it. */
function take(lane, index) {
  const [card] = lane.cards.splice(index, 1);
  if (index > 0 && index === lane.cards.length) lane.cards[index - 1].gap = [];
  card.gap = [];
  return card;
}

/** Puts a card at `at` in a lane, spaced like the cards around it. */
function place(draft, lane, at, card) {
  if (!lane.heading && card.mark === null) set_first(card, with_mark(card.first.text, card, " "));
  if (lane.cards.length === 0) {
    space_first_card(draft, lane);
    lane.cards.push(card);
    return;
  }
  const gap = (is_loose([lane]) ?? is_loose(draft.lanes) ?? false) ? [blank()] : [];
  const index = Math.max(0, Math.min(at, lane.cards.length));
  if (index === lane.cards.length) lane.cards[index - 1].gap = gap;
  else card.gap = gap;
  lane.cards.splice(index, 0, card);
}

/** Spaces an empty lane's first card from the text above it and the lane below. */
function space_first_card(draft, lane) {
  const above = lane.intro.at(-1) ?? lane.heading ?? draft.preamble.at(-1);
  const under_heading = lane.intro.length === 0 && lane.heading !== null;
  const wants_blank = under_heading
    ? !heads_are_tight(draft)
    : Boolean(above) && !is_blank(above.text) && !is_complete_marker(above.text);
  if (wants_blank) {
    // Use a blank line the lane already has before adding one.
    lane.intro.push(lane.outro.length > 1 && is_blank(lane.outro[0].text) ? lane.outro.shift() : blank());
  }
  const below = draft.lanes.at(-1) !== lane || draft.epilogue.length > 0;
  if (below && lane.outro.length === 0) lane.outro.push(blank());
}

/** Whether the board's other lanes start their cards right under the heading. */
function heads_are_tight(draft) {
  const filled = draft.lanes.filter((lane) => lane.heading && lane.cards.length);
  return filled.length > 0 && filled.every((lane) => lane.intro.length === 0);
}

/** Shifts a card's own lines so that its bullet sits at column `indent`. */
function reindent(card, indent) {
  const shift = indent - card.indent;
  if (shift === 0 || lead_of(card.first.text).includes("\t")) return;
  const move = (text) => (shift > 0 ? " ".repeat(shift) + text : text.slice(Math.min(-shift, /^ */.exec(text)[0].length)));
  set_first(card, move(card.first.text));
  card.body = card.body.map((line) => (line.text.startsWith(" ") && !is_blank(line.text) ? { ...line, text: move(line.text) } : line));
}

/** Moves a card, marking it by where the done lane is. `at` counts the lane without the card. */
function relocate(board, id, laneID, at, done = null) {
  const attempt = (align) =>
    change(board, (draft) => {
      const from = find_card(draft, id);
      const lane = draft.lanes.find((candidate) => candidate.id === laneID);
      if (!from || !lane) return false;
      if (from.lane === lane && from.index === Math.min(at, lane.cards.length - 1) && done === null) return false;
      const finish = done_lane(draft);
      const card = take(from.lane, from.index);
      if (done !== null) mark_card(card, done);
      else if (from.lane !== lane && finish === lane) mark_card(card, true);
      else if (from.lane !== lane && finish === from.lane) mark_card(card, false);
      if (align) {
        const neighbour = lane.cards[at - 1] ?? lane.cards[at];
        reindent(card, neighbour ? neighbour.indent : 0);
      }
      place(draft, lane, at, card);
      return true;
    });
  try {
    return attempt(false);
  } catch (error) {
    if (!(error instanceof BoardError)) throw error;
    // Lists indented differently nest in one another: line the card up.
    return attempt(true);
  }
}

export function move_card(board, id, laneID, at) {
  return relocate(board, id, laneID, at);
}

/**
 * Marks a card done or open. With a done lane, a card marked done moves to its
 * top, and one reopened there moves to the top of the first other lane.
 */
export function set_done(board, id, done) {
  const found = find_card(board, id);
  if (!found) return board;
  const finish = done_lane(board);
  let target = null;
  if (finish && done && found.lane !== finish) target = finish;
  if (finish && !done && found.lane === finish) target = board.lanes.find((lane) => lane !== finish) ?? null;
  if (target) return relocate(board, id, target.id, 0, done);
  if (is_done(found.card) === done) return board;
  return change(board, (draft) => mark_card(find_card(draft, id).card, done));
}

/** Adds an open card (done in the done lane) at `at` in a lane, else its end; without a lane, to a board that has none. */
export function add_card(board, laneID, text, at = Infinity) {
  const line = one_line(text);
  if (!line) return board;
  return change(board, (draft) => {
    if (draft.lanes.length === 0) {
      draft.lanes.push({ id: draft.nextID++, heading: null, title: null, complete: false, intro: [], cards: [], outro: [] });
      laneID = draft.lanes[0].id;
    }
    const lane = draft.lanes.find((candidate) => candidate.id === laneID);
    if (!lane) return false;
    const model = lane.cards[Math.min(at, lane.cards.length) - 1] ?? lane.cards[0] ?? draft.lanes.find((candidate) => candidate.cards.length)?.cards[0];
    const mark = done_lane(draft) === lane ? "x" : " ";
    const card = { id: draft.nextID++, first: blank(), body: [], after: [], gap: [] };
    // Another lane's indentation says nothing about this one.
    const prefix = spaced(model?.prefix ?? "- ");
    set_first(card, `${lane.cards.length ? prefix : prefix.trimStart()}[${mark}] ${line}`);
    place(draft, lane, at, card);
    return true;
  });
}

export function set_card_text(board, id, text) {
  const line = one_line(text);
  return change(board, (draft) => {
    const card = find_card(draft, id)?.card;
    if (!card || !line || card.text.trim() === line) return false;
    set_first(card, spaced(card.prefix) + (card.mark === null ? "" : `[${card.mark}] `) + line);
    return card.text === line ? true : reject();
  });
}

function reject() {
  throw new BoardError("That text would read as something other than a card.");
}

/** Removes a card, with its notes and the prose after it. */
export function remove_card(board, id) {
  return change(board, (draft) => {
    const found = find_card(draft, id);
    if (!found) return false;
    take(found.lane, found.index);
    return true;
  });
}

/** Sets a card's tags and/or due date; see `replace_meta`. */
export function set_card_meta(board, id, meta) {
  const card = find_card(board, id)?.card;
  if (!card) return board;
  const next = replace_meta(card.text.trim(), meta);
  return next ? set_card_text(board, id, next) : board;
}

/** A card's body without the indentation its lines share: its notes and subtasks. */
export function body_text(card) {
  const lines = card.body.slice(0, card.body.length - trailing_blanks(card.body)).map((line) => line.text);
  const leads = lines.filter((text) => !is_blank(text)).map((text) => lead_of(text).length);
  const indent = leads.length ? Math.min(...leads) : 0;
  return lines.map((text) => (is_blank(text) ? "" : text.slice(indent))).join("\n");
}

/** Replaces a card's notes and subtasks; empty text removes them. */
export function set_notes(board, id, text) {
  const lines = text.split(/\r?\n/);
  while (lines.length && is_blank(lines.at(-1))) lines.pop();
  return change(board, (draft) => {
    const card = find_card(draft, id)?.card;
    if (!card || body_text(card) === lines.join("\n")) return false;
    const indent = body_indent(draft, card);
    card.body = lines.map((line) => ({ text: is_blank(line) ? "" : indent + line, eol: "" }));
    return true;
  });
}

// ---- Subtasks ---------------------------------------------------------------

function change_subtask(board, id, n, edit) {
  return change(board, (draft) => {
    const card = find_card(draft, id)?.card;
    const task = card && read_tasks(card.body)[n];
    return task ? edit(card, task) : false;
  });
}

export function toggle_subtask(board, id, n) {
  return change_subtask(board, id, n, (card, { index, item }) => {
    const line = card.body[index];
    card.body[index] = { ...line, text: with_mark(line.text, item, is_done_mark(item.mark) ? " " : "x") };
  });
}

export function set_subtask_text(board, id, n, text) {
  const value = one_line(text);
  return change_subtask(board, id, n, (card, { index, item }) => {
    if (!value || value === item.text.trim()) return false;
    card.body[index] = { ...card.body[index], text: `${item.prefix}[${item.mark}] ${value}` };
    return true;
  });
}

/** Removes a subtask's own line; anything nested under it stays in the card. */
export function remove_subtask(board, id, n) {
  return change_subtask(board, id, n, (card, { index }) => {
    card.body.splice(index, 1);
    if (card.body.every((line) => is_blank(line.text))) card.body = [];
  });
}

/** Swaps a subtask's line into another subtask's place. */
export function move_subtask(board, id, from, to) {
  return change(board, (draft) => {
    const card = find_card(draft, id)?.card;
    const tasks = card ? read_tasks(card.body) : [];
    if (from === to || !tasks[from] || !tasks[to]) return false;
    const [line] = card.body.splice(tasks[from].index, 1);
    const rest = read_tasks(card.body);
    const at = to < rest.length ? rest[to].index : rest.at(-1).index + 1;
    card.body.splice(at, 0, line);
    return true;
  });
}

/** Adds an open subtask after the card's last one, else at the end of its notes. */
export function add_subtask(board, id, text) {
  const value = one_line(text);
  if (!value) return board;
  const before = find_card(board, id);
  if (!before) return board;
  const next = change(board, (draft) => {
    const { card } = find_card(draft, id);
    const tasks = read_tasks(card.body);
    const outermost = Math.min(...tasks.map((task) => task.item.indent));
    const last = tasks.filter((task) => task.item.indent === outermost).at(-1);
    const prefix = last ? spaced(last.item.prefix) : `${body_indent(draft, card)}- `;
    const at = last ? block_end(card.body, last) : card.body.length - trailing_blanks(card.body);
    card.body.splice(at, 0, { text: `${prefix}[ ] ${value}`, eol: "" });
  });
  // Inside an unclosed code block the new line would not be a task.
  if (read_tasks(find_card(next, id).card.body).length !== read_tasks(before.card.body).length + 1) reject();
  return next;
}

/** Where the lines nested under a body task end. */
function block_end(body, { index, item }) {
  let end = index + 1;
  let fence = null;
  for (let i = index + 1; i < body.length; i += 1) {
    const { text } = body[i];
    const content = text.slice(lead_of(text).length);
    if (fence) {
      if (closes_fence(fence, content)) fence = null;
      end = i + 1;
      continue;
    }
    if (is_blank(text)) continue;
    const lazy = i === end && !read_item(text) && !open_fence(content);
    if (width(lead_of(text)) <= item.indent && !lazy) break;
    fence = open_fence(content);
    end = i + 1;
  }
  return end;
}

/** The indentation a card's body is written with: tabs where the file uses them. */
function body_indent(draft, card) {
  const own = card.body.find((line) => is_indented(line.text) && !is_blank(line.text));
  const any = draft.lanes.flatMap((lane) => lane.cards.flatMap((other) => other.body));
  const model = own ?? any.find((line) => is_indented(line.text) && !is_blank(line.text));
  const column = content_column(card.prefix);
  if (!model?.text.startsWith("\t")) return " ".repeat(column);
  let indent = `${lead_of(card.first.text)}\t`;
  // One tab may stop short of where a wide bullet's content starts.
  while (width(indent) < column) indent += "\t";
  return indent;
}

// ---- Lanes ------------------------------------------------------------------

/** Retitles a lane; the untitled lane gains a heading. */
export function rename_lane(board, laneID, title) {
  const value = one_line(title);
  return change(board, (draft) => {
    const lane = draft.lanes.find((candidate) => candidate.id === laneID);
    if (!lane || !value || lane.title === value) return false;
    if (lane.heading) {
      const { before, after } = read_heading(lane.heading.text);
      lane.heading = { ...lane.heading, text: (/[ \t]$/.test(before) ? before : `${before} `) + value + after };
    } else {
      if (draft.preamble.length && !is_blank(draft.preamble.at(-1).text)) draft.preamble.push(blank());
      lane.heading = { text: `## ${value}`, eol: "" };
    }
    lane.title = value;
    return true;
  });
}

/** Adds an empty lane at `at`, else after the last one, above an Obsidian settings block. */
export function add_lane(board, title, at = Infinity) {
  const value = one_line(title);
  if (!value) return board;
  return change(board, (draft) => {
    const untitled = draft.lanes[0] && !draft.lanes[0].heading;
    const index = Math.max(untitled ? 1 : 0, Math.min(at, draft.lanes.length));
    const last = index === draft.lanes.length;
    const above = draft.lanes[index - 1]?.outro ?? draft.preamble;
    const existing = trailing_blanks(above);
    const wanted = draft.lanes.length > 1 ? Math.max(1, trailing_blanks(draft.lanes[0].outro)) : 1;
    if (index > 0 || draft.preamble.length) for (let i = existing; i < wanted; i += 1) above.push(blank());
    let outro = Array.from({ length: wanted }, blank);
    if (last) outro = draft.epilogue.length ? Array.from({ length: Math.max(1, existing) }, blank) : [];
    draft.lanes.splice(index, 0, {
      id: draft.nextID++,
      heading: { text: `## ${value}`, eol: "" },
      title: value,
      complete: false,
      intro: [],
      cards: [],
      outro,
    });
  });
}

function set_trailing_blanks(lines, count) {
  lines.length -= trailing_blanks(lines);
  for (let i = 0; i < count; i += 1) lines.push(blank());
}

/** Moves a lane to index `to`; the untitled lane stays first. */
export function move_lane(board, laneID, to) {
  return change(board, (draft) => {
    const { lanes } = draft;
    const from = lanes.findIndex((lane) => lane.id === laneID);
    const untitled = lanes[0] && !lanes[0].heading;
    if (from < 0 || to < 0 || to >= lanes.length || from === to || (untitled && (from === 0 || to === 0))) return false;
    const last = lanes.at(-1);
    const [lane] = lanes.splice(from, 1);
    lanes.splice(to, 0, lane);
    // The last lane's trailing blank lines end the file: they stay at the end.
    const end = lanes.at(-1);
    if (end !== last) {
      const tail = trailing_blanks(last.outro);
      const gap = trailing_blanks(end.outro);
      set_trailing_blanks(last.outro, gap);
      set_trailing_blanks(end.outro, tail);
    }
    return true;
  });
}

/** Removes a lane with its cards. */
export function remove_lane(board, laneID) {
  return change(board, (draft) => {
    const index = draft.lanes.findIndex((lane) => lane.id === laneID);
    if (index < 0) return false;
    const [removed] = draft.lanes.splice(index, 1);
    const last = draft.lanes.at(-1);
    if (index === draft.lanes.length && last) set_trailing_blanks(last.outro, trailing_blanks(removed.outro));
    return true;
  });
}

/** Marks a titled lane as the done lane, or not, with its `**Complete**` line. */
export function set_complete(board, laneID, on) {
  return change(board, (draft) => {
    const lane = draft.lanes.find((candidate) => candidate.id === laneID);
    if (!lane?.heading || lane.complete === on) return false;
    if (on) {
      if (lane.intro.length === 0) lane.intro.push(blank());
      lane.intro.push({ text: "**Complete**", eol: "" });
      if (lane.cards.length) lane.intro.push(blank());
    } else {
      lane.intro = lane.intro.filter((line) => !is_complete_marker(line.text));
    }
    lane.complete = on;
    return true;
  });
}

// ---- Identity ---------------------------------------------------------------

/**
 * Gives a fresh read of the file the ids its lanes and cards had in `old`:
 * first those with the same text, then an edited one still following the same
 * neighbour. The rest get ids neither board used.
 */
export function keep_ids(board, old) {
  let nextID = Math.max(board.nextID, old.nextID);
  const lane_ids = pair(board.lanes, old.lanes, (lane) => lane.title);
  const lanes = board.lanes.map((lane, l) => ({ ...lane, id: lane_ids[l] ?? nextID++ }));

  const flat = (from) => from.flatMap((lane) => lane.cards.map((card) => ({ id: card.id, text: card.text, lane: lane.id })));
  const cards = flat(lanes);
  const before = flat(old.lanes);
  const ids = pair(cards, before, (card) => `${card.lane}\n${card.text}`);
  const claimed = new Set(ids);
  const elsewhere = pair(
    cards.filter((_, i) => ids[i] === null),
    before.filter((card) => !claimed.has(card.id)),
    (card) => card.text,
  );
  cards.forEach((_, i) => {
    if (ids[i] === null) ids[i] = elsewhere.shift();
  });
  const used = new Set(ids);
  const follows = (list, i) => (i > 0 && list[i - 1].lane === list[i].lane ? list[i - 1].id : null);
  cards.forEach((card, i) => {
    if (ids[i] === null) {
      const previous = i > 0 && cards[i - 1].lane === card.lane ? ids[i - 1] : null;
      const match = before.find((other, o) => !used.has(other.id) && other.lane === card.lane && follows(before, o) === previous);
      ids[i] = match?.id ?? nextID++;
      used.add(ids[i]);
    }
  });
  let at = 0;
  return {
    ...board,
    nextID,
    lanes: lanes.map((lane) => ({ ...lane, cards: lane.cards.map((card) => ({ ...card, id: ids[at++] })) })),
  };
}

/** For each new item, the id of the first unclaimed old item with the same key, or null. */
function pair(items, old, key_of) {
  const free = new Map();
  for (const item of old) {
    const key = key_of(item);
    free.set(key, [...(free.get(key) ?? []), item.id]);
  }
  return items.map((item) => free.get(key_of(item))?.shift() ?? null);
}
