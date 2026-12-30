// The sheet beside the board showing one card: title, tags, due date,
// subtasks and notes. Text being typed is kept in `app.drafts` across redraws.

import { icon } from "@muxy/ui";
import { body_text, set_card_meta, set_card_text, set_notes, add_subtask } from "./board/edit.js";
import { read_meta } from "./board/meta.js";
import { find_card, is_done, subtasks } from "./board/parse.js";
import { h } from "./dom.js";
import { day, due_chip } from "./parts.js";

const CROSS = ["M18 6 6 18", "m6 6 12 12"];

/**
 * A field whose text is applied by `edit(board, value)` on blur, and on Enter
 * for one-line fields. `base` is what the file holds there now.
 */
function field(app, card, name, base, edit, attrs, tag = "input") {
  const key = `sheet-${name}-${card.id}`;
  const draft = app.drafts.get(key);
  if (draft && draft.value === draft.base) app.drafts.delete(key);
  const pending = app.drafts.get(key);
  const node = h(tag, {
    class: tag === "textarea" ? "mx-textarea" : "mx-input",
    "data-key": key,
    value: pending ? pending.value : base,
    ...attrs,
    oninput: (event) => app.drafts.set(key, { value: event.target.value, base: pending?.base ?? base, edit }),
    onblur: () => app.leave_draft(key),
    onkeydown: (event) => {
      if (event.isComposing) return;
      if (event.key === "Enter" && (tag === "input" || event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        app.commit_draft(key);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        app.drafts.delete(key);
        event.target.blur();
        app.render();
      }
    },
  });
  const stale = pending && pending.base !== base;
  return [node, stale && h("p", { class: "warning" }, "This changed on disk. Saving replaces it with yours.")];
}

export function details_sheet(app, lane, card) {
  const { tags, due } = read_meta(card.text);
  const tasks = subtasks(card);
  const button = (label, action, kind = "") =>
    h("button", { class: `mx-btn ${kind}`, type: "button", "data-key": `sheet-${label}`, onclick: action }, label);

  // Read at edit time: saving another field may have changed the tags.
  const tags_in = (board) => read_meta(find_card(board, card.id).card.text).tags;

  const add_tag = (board, value) => {
    const tags = tags_in(board);
    const tag = value.trim().replace(/^#+/, "").replace(/\s+/g, "-");
    return !tag || tags.includes(tag) ? board : set_card_meta(board, card.id, { tags: [...tags, tag] });
  };

  return h(
    "aside",
    { class: "sheet", "aria-label": "Card details", "data-scroll": "sheet" },
    h(
      "div",
      { class: "sheet-head" },
      h("span", { class: "counts" }, `In ${lane.title ?? "No lane"}`),
      h("span", { class: "mx-spacer" }),
      h(
        "button",
        { class: "mx-icon-btn", type: "button", title: "Close details", "aria-label": "Close details", onclick: () => app.close_details() },
        icon(CROSS, { size: 12 }),
      ),
    ),
    h(
      "div",
      { class: "card-line" },
      h("input", {
        type: "checkbox",
        checked: is_done(card),
        "aria-label": "Done",
        "data-key": "sheet-done",
        onchange: () => app.toggle(card.id),
      }),
      h("div", { class: "field" }, field(app, card, "title", card.text.trim(), (board, value) => set_card_text(board, card.id, value), { "aria-label": "Title" })),
    ),
    h(
      "div",
      { class: "chips" },
      tags.map((tag) =>
        h(
          "button",
          {
            class: "mx-badge chip tag",
            type: "button",
            title: `Remove #${tag}`,
            onclick: () => app.edit((board) => set_card_meta(board, card.id, { tags: tags_in(board).filter((other) => other !== tag) })),
          },
          `#${tag} ×`,
        ),
      ),
      due && due_chip(due),
    ),
    field(app, card, "tag", "", add_tag, { placeholder: "#add tag", "aria-label": "Add tag" }),
    h("h3", null, "Due"),
    h(
      "div",
      { class: "due-row" },
      h("input", {
        class: "mx-input",
        type: "date",
        "aria-label": "Due date",
        "data-key": "sheet-due",
        value: due ?? "",
        onchange: (event) => app.edit((board) => set_card_meta(board, card.id, { due: event.target.value || null })),
      }),
      [["Today", 0], ["Tomorrow", 1], ["In a week", 7]].map(([label, days]) =>
        button(label, () => app.edit((board) => set_card_meta(board, card.id, { due: day(days) }))),
      ),
      due && button("No date", () => app.edit((board) => set_card_meta(board, card.id, { due: null })), "mx-btn-ghost"),
    ),
    h("h3", null, "Subtasks"),
    h("ul", { class: "subtasks sheet-subtasks" }, tasks.map((task, index) => app.subtask(card, task, index, true))),
    field(app, card, "subtask", "", (board, value) => add_subtask(board, card.id, value), { placeholder: "Add subtask", "aria-label": "Add subtask" }),
    h("h3", null, "Notes"),
    field(app, card, "notes", body_text(card), (board, value) => set_notes(board, card.id, value), { placeholder: "Notes, in Markdown", "aria-label": "Notes", rows: "6" }, "textarea"),
    h(
      "div",
      { class: "sheet-actions" },
      button("Move…", (event) => app.move_menu(card.id, event.clientX, event.clientY)),
      button("Delete", () => app.delete_card(card.id), "mx-btn-ghost is-danger"),
      h("span", { class: "mx-spacer" }),
      button(is_done(card) ? "Mark open" : "Mark done", () => app.toggle(card.id), "mx-btn-primary"),
    ),
  );
}
