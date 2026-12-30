// The one text field open on the board: a card's text, a subtask, a lane's
// title, or something new. Its draft outlives redraws and changes to the file.

import { subtasks } from "./board/parse.js";

const find = (board, id) => board.lanes.flatMap((lane) => lane.cards).find((card) => card.id === id);

/**
 * What the file now holds where `editor` is editing: `{ text }`, or null when
 * that place is gone. Follows a subtask that moved within its card.
 */
function current(editor, board) {
  switch (editor.kind) {
    case "add-lane":
      return { text: "" };
    case "add-card":
      return editor.lane === null || board.lanes.some((lane) => lane.id === editor.lane) ? { text: "" } : null;
    case "lane": {
      const lane = board.lanes.find((candidate) => candidate.id === editor.lane);
      return lane ? { text: lane.title ?? "" } : null;
    }
    case "add-subtask":
      return find(board, editor.card) ? { text: "" } : null;
    case "card": {
      const card = find(board, editor.card);
      return card ? { text: card.text.trim() } : null;
    }
    case "subtask": {
      const card = find(board, editor.card);
      const list = card ? subtasks(card) : [];
      if (list[editor.index]?.text === editor.original) return { text: editor.original };
      const same = list.flatMap((task, i) => (task.text === editor.original ? [i] : []));
      if (same.length !== 1) return null;
      [editor.index] = same;
      return { text: editor.original };
    }
    default:
      return null;
  }
}

export function open_editor(board, place) {
  const editor = { ...place, original: "", value: "", changed_to: null, error: null };
  if (place.kind === "subtask") editor.original = subtasks(find(board, place.card))[place.index].text;
  else editor.original = current(editor, board).text;
  editor.value = editor.original;
  return editor;
}

export const has_draft = (editor) => editor !== null && editor.value.trim() !== editor.original;

/**
 * Fits an open editor to a board that may have changed under it. Returns the
 * editor to keep open, or null with the draft that lost its place, if any.
 */
export function follow(editor, board) {
  if (!editor) return { editor: null, lost: null };
  const now = board && current(editor, board);
  if (!now) return { editor: null, lost: has_draft(editor) ? editor : null };
  if (now.text !== editor.original) {
    if (has_draft(editor)) editor.changed_to = now.text;
    else editor.value = now.text;
    editor.original = now.text;
  }
  return { editor, lost: null };
}
