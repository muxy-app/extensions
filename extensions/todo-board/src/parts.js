// Pieces of the board drawn from a card: its title and chips.

import { icon } from "@muxy/ui";
import { is_date, read_meta } from "./board/meta.js";
import { subtasks } from "./board/parse.js";
import { h } from "./dom.js";

export const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** `YYYY-MM-DD` of the local day `days` after today. */
export function day(days = 0) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const pad = (n, width = 2) => String(n).padStart(width, "0");
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const days_between = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);

/** How a due date reads, and how urgent it is. */
export function due_label(due) {
  if (!is_date(due)) return { text: due, urgency: "" };
  const today = day();
  const left = days_between(today, due);
  const urgency = left < 0 ? "late" : left === 0 ? "today" : left <= 2 ? "soon" : "";
  const named = { "-1": "Yesterday", 0: "Today", 1: "Tomorrow" }[left];
  if (named) return { text: named, urgency };
  const year = due.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" };
  const text = new Date(`${due}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", ...year });
  return { text, urgency };
}

export function title(card) {
  const { spans } = read_meta(card.text);
  if (!spans.length) return "Empty card";
  return spans.map((span) => {
    if (span.type === "code") return h("code", null, span.text);
    if (span.type === "link") return h("span", { class: "link", title: span.url }, span.text);
    return span.text;
  });
}

export function due_chip(due) {
  const { text, urgency } = due_label(due);
  return h("span", { class: `mx-badge chip due ${urgency}`, title: `Due ${due}` }, text);
}

export function chips(card, has_notes) {
  const { tags, due } = read_meta(card.text);
  const tasks = subtasks(card);
  const done = tasks.filter((task) => task.done).length;
  const list = [
    ...tags.map((tag) => h("span", { class: "mx-badge chip tag" }, `#${tag}`)),
    due && due_chip(due),
    tasks.length > 0 && h("span", { class: "mx-badge chip", title: "Subtasks done" }, `${done}/${tasks.length}`),
    has_notes && h("span", { class: "chip", title: "Has notes" }, icon(["M4 6h16", "M4 12h16", "M4 18h10"], { size: 12 })),
  ].filter(Boolean);
  return list.length > 0 && h("div", { class: "chips" }, list);
}
