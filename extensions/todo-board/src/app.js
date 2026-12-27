import { cls, icon } from "@muxy/ui";
import {
  add_card,
  add_lane,
  add_subtask,
  BoardError,
  move_card,
  move_lane,
  move_subtask,
  remove_card,
  remove_lane,
  remove_subtask,
  rename_lane,
  set_card_text,
  set_complete,
  set_done,
  set_subtask_text,
  toggle_subtask,
} from "./board/edit.js";
import { matches } from "./board/meta.js";
import { counts, done_lane, find_card, is_done, notes, subtasks } from "./board/parse.js";
import { details_sheet } from "./details.js";
import { h } from "./dom.js";
import { follow, has_draft, open_editor } from "./editor.js";
import { concerns, default_path, each_markdown_file, project_files } from "./files.js";
import { close_menu, menu_is_open, open_menu } from "./menu.js";
import { chips, count, title as card_title } from "./parts.js";
import skill from "../skill/SKILL.md?raw";
import { install_skill } from "./skill.js";
import { BoardStore } from "./store.js";

const TEMPLATE = "## Todo\n\n## Doing\n\n## Done\n";
const PLUS = ["M5 12h14", "M12 5v14"];
const CROSS = ["M18 6 6 18", "m6 6 12 12"];
const CHECK = "M20 6 9 17l-5-5";
const CHEVRON = "m6 9 6 6 6-6";
const FILE = ["M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", "M14 2v6h6"];
const MORE = ["M5 12h.01", "M12 12h.01", "M19 12h.01"];
const TOAST_MS = 6000;

const file_key = (project) => `file:${project}`;
const view_key = (project) => `view:${project}`;

export class App {
  constructor(root, muxy) {
    this.root = root;
    this.muxy = muxy;
    this.project = null;
    this.store = null;
    this.editor = null;
    // A draft whose card or lane went away from the file.
    this.lost = null;
    this.notice = null;
    this.drag = null;
    // What the keyboard acts on: a card, else a lane.
    this.cursor = null;
    this.lane_cursor = null;
    this.filter = "";
    this.hide_done = false;
    this.view = "board";
    this.folded = new Set();
    // The card shown in the details sheet, and its fields' unsaved text.
    this.details = null;
    this.drafts = new Map();
    this.toast = null;
    this.rendering = false;
    this.pointer_down = false;
    // Fields that lost focus to a click and are about to be saved.
    this.leaving = new Set();
    // Counts openings, so that one overtaken by another doesn't show.
    this.opening = 0;
  }

  async start() {
    const { muxy } = this;
    muxy.events.subscribe("file.changed", (event) => {
      if (this.store && concerns(event, this.store.path)) void this.store.refresh();
    });
    muxy.events.subscribe("project.switched", ({ projectID }) => void this.open_project(projectID));
    muxy.events.subscribe("worktree.switched", ({ projectID }) => void this.open_project(projectID));
    // Catches what a file watcher missed while the panel was out of sight.
    muxy.onFocus((focused) => focused && void this.store?.refresh());
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void this.store?.refresh();
    });
    muxy.lifecycle.onBeforeClose(() => this.keep_open());

    // Checkboxes and scrollbars are drawn by the web view: match the theme.
    const match_scheme = (theme) => {
      document.documentElement.style.colorScheme = theme?.colorScheme ?? "";
    };
    match_scheme(muxy.theme);
    muxy.onThemeChange(match_scheme);

    document.addEventListener("keydown", (event) => this.on_key(event));
    for (const [type, down] of [["pointerdown", true], ["pointerup", false], ["pointercancel", false]]) {
      addEventListener(type, () => (this.pointer_down = down), true);
    }

    this.render();
    const projects = await muxy.projects.list();
    await this.open_project(projects.find((project) => project.isActive)?.id ?? null);
  }

  // ---- Opening ----------------------------------------------------------------

  async open_project(project) {
    const opening = ++this.opening;
    const dropped = this.store && !this.store.saving && (this.store.dirty || has_draft(this.editor) || this.drafts.size) ? this.store.path : null;
    this.project = project;
    this.store = null;
    this.close_editor();
    this.lost = null;
    this.reset_selection();
    this.notice = dropped ? `Edits to ${dropped} that were not saved were dropped when you switched.` : null;
    this.render();
    if (!project) return;
    const remembered = await this.muxy.storage.get(file_key(project)).catch(() => null);
    const shown = await this.muxy.storage.get(view_key(project)).catch(() => null);
    this.view = shown?.view === "list" ? "list" : "board";
    this.hide_done = shown?.hide_done === true;
    const path = typeof remembered === "string" ? remembered : await default_path(this.muxy, project);
    if (opening === this.opening) await this.open_file(path);
  }

  open_file(path) {
    this.opening += 1;
    const store = new BoardStore(project_files(this.muxy, this.project), path, () => {
      if (this.store === store) this.on_change();
    });
    this.store = store;
    this.close_editor();
    this.reset_selection();
    this.render();
    return store.refresh();
  }

  async choose_file() {
    if (!this.project || !(await this.may_leave())) return;
    const { project } = this;
    let choice = null;
    try {
      choice = await this.muxy.modal.open({
        placeholder: "Open a Markdown file as a board",
        emptyLabel: "No Markdown files in this project",
        items: (emit) =>
          each_markdown_file(this.muxy, project, (paths) => emit(paths.map((path) => ({ id: path, title: path })))),
      });
    } catch (error) {
      // Closing the picker while it is still filling ends up here too.
      console.warn(`file picker: ${error?.message ?? error}`);
    }
    if (!choice || project !== this.project || choice.id === this.store?.path) return;
    await this.muxy.storage.set(file_key(project), choice.id).catch((error) => console.warn(String(error)));
    await this.open_file(choice.id);
  }

  /** Whether the board can go away: everything is saved, or the user lets the rest go. */
  async may_leave() {
    if (has_draft(this.editor)) this.commit();
    this.flush_drafts();
    const { store } = this;
    await store?.saving;
    if (!store?.dirty && !has_draft(this.editor) && !this.drafts.size) return true;
    const choice = await this.muxy.dialog
      .confirm({
        title: "Unsaved changes",
        message: `${store.path} has changes on this board that were not saved.`,
        buttons: ["Discard", "Keep Editing"],
        default: "Keep Editing",
        cancel: "Keep Editing",
        style: "warning",
      })
      .catch(() => null);
    return choice === "Discard";
  }

  async keep_open() {
    return !(await this.may_leave());
  }

  // ---- Changes ----------------------------------------------------------------

  on_change() {
    if (this.store.status !== "loading") {
      const { editor, lost } = follow(this.editor, this.store.board);
      this.editor = editor;
      this.lost = lost ?? this.lost;
      this.follow_board();
    }
    this.render();
  }

  /** Runs an edit; returns why it was refused, or null. */
  try_edit(edit) {
    if (this.store.conflict) return "Choose which version of the file to keep first.";
    try {
      void this.store.apply(edit);
      return null;
    } catch (error) {
      if (!(error instanceof BoardError)) throw error;
      return error.message;
    }
  }

  edit(edit) {
    // What was typed before this click is saved first, or it would undo it.
    for (const key of this.leaving) {
      this.leaving.delete(key);
      this.commit_draft(key);
    }
    this.clear_toast();
    this.notice = this.try_edit(edit);
    this.render();
    return this.notice === null;
  }

  // ---- Selection and actions --------------------------------------------------

  reset_selection() {
    close_menu();
    this.clear_toast();
    this.cursor = null;
    this.lane_cursor = null;
    this.details = null;
    this.drafts.clear();
    this.folded.clear();
    this.filter = "";
  }

  /** Drops what points at cards or lanes the board no longer has. */
  follow_board() {
    const { board } = this.store;
    if (!board) return;
    if (this.cursor !== null && !find_card(board, this.cursor)) this.cursor = null;
    if (this.details !== null && !find_card(board, this.details)) {
      if (this.drafts.size) this.notice = `The card you were editing went away. Unsaved: “${[...this.drafts.values()][0].value}”`;
      this.details = null;
      this.drafts.clear();
    }
  }

  shows(card) {
    return !(this.hide_done && is_done(card)) && matches(card, this.filter);
  }

  /** Each lane with the cards the filter and "hide done" leave. */
  visible() {
    return (this.store?.board?.lanes ?? []).map((lane) => ({ lane, cards: lane.cards.filter((card) => this.shows(card)) }));
  }

  /** The index in the whole lane of slot `slot` among the shown cards, not counting `moving`. */
  slot_index(lane, slot, moving = null) {
    const rest = lane.cards.filter((card) => card.id !== moving);
    const shown = rest.filter((card) => this.shows(card));
    if (shown[slot]) return rest.indexOf(shown[slot]);
    return shown.length ? rest.indexOf(shown.at(-1)) + 1 : rest.length;
  }

  /** Selects without a redraw, which would break the second click of a double-click. */
  select(card, lane) {
    this.cursor = card;
    this.lane_cursor = lane;
    for (const node of this.root.querySelectorAll("[data-card]")) {
      node.classList.toggle("is-selected", node.dataset.card === String(card));
    }
    for (const node of this.root.querySelectorAll("[data-lane]")) {
      node.classList.toggle("is-selected", card === null && node.dataset.lane === String(lane));
    }
    const node = this.root.querySelector(card === null ? `[data-lane="${lane}"]` : `[data-card="${card}"]`);
    node?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  current_lane() {
    const lanes = this.visible();
    const found = this.cursor === null ? null : find_card(this.store.board, this.cursor);
    const id = found?.lane.id ?? this.lane_cursor;
    return lanes.find(({ lane }) => lane.id === id) ?? lanes[0] ?? null;
  }

  step(by) {
    const lanes = this.view === "list" ? this.visible() : [this.current_lane()].filter(Boolean);
    const flat = lanes.filter(({ lane }) => !this.folded.has(lane.id)).flatMap(({ lane, cards }) => cards.map((card) => [card.id, lane.id]));
    if (!flat.length) return;
    const at = flat.findIndex(([id]) => id === this.cursor);
    const to = at < 0 ? (by < 0 ? flat.length - 1 : 0) : Math.max(0, Math.min(at + by, flat.length - 1));
    this.select(...flat[to]);
  }

  step_lane(by) {
    const lanes = this.visible();
    const here = this.current_lane();
    if (!here) return;
    const row = Math.max(0, here.cards.findIndex((card) => card.id === this.cursor));
    const to = lanes[Math.max(0, Math.min(lanes.indexOf(lanes.find(({ lane }) => lane === here.lane)) + by, lanes.length - 1))];
    const card = this.folded.has(to.lane.id) ? null : (to.cards[Math.min(row, to.cards.length - 1)] ?? null);
    this.select(card?.id ?? null, to.lane.id);
  }

  edge(last) {
    const cards = this.current_lane()?.cards ?? [];
    const card = last ? cards.at(-1) : cards[0];
    if (card) this.select(card.id, this.current_lane().lane.id);
  }

  /** Moves the selected card one step in the direction given. */
  shift(dx, dy) {
    const found = this.cursor === null ? null : find_card(this.store.board, this.cursor);
    if (!found) return;
    const lanes = this.visible();
    const l = lanes.findIndex(({ lane }) => lane === found.lane);
    const at = lanes[l].cards.findIndex((card) => card.id === this.cursor);
    if (at < 0) return;
    let to = lanes[l + dx];
    let slot = at;
    if (dy) {
      slot = at + dy;
      // In the list view a card carries on into the neighbouring lane.
      if (slot < 0 || slot >= lanes[l].cards.length) {
        if (this.view !== "list") return;
        to = lanes[l + dy];
        slot = dy < 0 ? Infinity : 0;
      }
    }
    if (to) this.move(this.cursor, to.lane.id, slot);
  }

  move(card, laneID, slot) {
    const lane = this.store.board.lanes.find((candidate) => candidate.id === laneID);
    if (!lane) return;
    const index = this.slot_index(lane, slot, card);
    if (this.edit((board) => move_card(board, card, laneID, index)) && this.cursor === card) this.select(card, laneID);
  }

  toggle(id) {
    const found = find_card(this.store.board, id);
    if (found) this.edit((board) => set_done(board, id, !is_done(found.card)));
  }

  delete_card(id) {
    const found = find_card(this.store.board, id);
    if (!found) return;
    const shown = found.lane.cards.filter((card) => this.shows(card));
    const at = shown.findIndex((card) => card.id === id);
    const next = shown[at + 1] ?? shown[at - 1];
    if (this.details === id) {
      this.details = null;
      this.drafts.clear();
    }
    if (!this.edit((board) => remove_card(board, id))) return;
    if (this.cursor === id) this.cursor = next?.id ?? null;
    this.show_toast(`Deleted “${found.card.text.trim()}”`);
  }

  delete_lane(id) {
    const lane = this.store.board.lanes.find((candidate) => candidate.id === id);
    if (!lane || !this.edit((board) => remove_lane(board, id))) return;
    this.cursor = null;
    this.lane_cursor = null;
    this.show_toast(`Deleted ${lane.title ?? "the untitled lane"} with ${count(lane.cards.length, "card")}`);
  }

  delete_subtask(card, index) {
    if (this.edit((board) => remove_subtask(board, card, index))) this.show_toast("Deleted subtask");
  }

  travel(direction) {
    this.clear_toast();
    void this.store[direction]();
    this.follow_board();
    this.render();
  }

  show_toast(text) {
    this.clear_toast();
    const toast = { text };
    toast.timer = setTimeout(() => {
      this.toast = null;
      this.render();
    }, TOAST_MS);
    this.toast = toast;
    this.render();
  }

  clear_toast() {
    clearTimeout(this.toast?.timer);
    this.toast = null;
  }

  // ---- Details ----------------------------------------------------------------

  open_details(id) {
    this.flush_drafts();
    this.details = id;
    this.cursor = id;
    this.render();
  }

  close_details() {
    this.flush_drafts();
    this.details = null;
    this.render();
  }

  /** Applies a sheet field's text; a refused one stays in the field. */
  commit_draft(key) {
    const draft = this.drafts.get(key);
    if (!draft) return;
    this.drafts.delete(key);
    if (draft.value !== draft.base && !this.edit((board) => draft.edit(board, draft.value))) {
      this.drafts.set(key, draft);
      this.render();
    }
  }

  /**
   * Saves a field that lost focus. Saving redraws, so when a click took the
   * focus it waits for that click to reach what it was aimed at.
   */
  leave_draft(key) {
    if (this.rendering) return;
    if (!this.pointer_down) return this.commit_draft(key);
    this.leaving.add(key);
    const later = () => {
      removeEventListener("pointerup", later, true);
      removeEventListener("pointercancel", later, true);
      setTimeout(() => this.leaving.delete(key) && this.commit_draft(key));
    };
    addEventListener("pointerup", later, true);
    addEventListener("pointercancel", later, true);
  }

  flush_drafts() {
    for (const key of [...this.drafts.keys()]) this.commit_draft(key);
  }

  // ---- View -------------------------------------------------------------------

  set_view(change) {
    Object.assign(this, change);
    const { view, hide_done, project } = this;
    void this.muxy.storage.set(view_key(project), { view, hide_done }).catch((error) => console.warn(String(error)));
    this.render();
  }

  fold(id) {
    if (this.folded.has(id)) this.folded.delete(id);
    else {
      this.folded.add(id);
      if (this.cursor !== null && find_card(this.store.board, this.cursor)?.lane.id === id) this.cursor = null;
    }
    this.lane_cursor = id;
    this.render();
  }

  async copy(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (error) {
      this.notice = `Couldn’t copy: ${error.message}`;
      this.render();
    }
  }

  async install_agent_skill() {
    const { project } = this;
    const confirm = async (paths) =>
      (await this.muxy.dialog.confirm({
        title: "Replace the agent skill?",
        message: `${paths.join("\n")} differs from the skill of this extension.`,
        buttons: ["Replace", "Keep"],
        default: "Keep",
        cancel: "Keep",
      })) === "Replace";
    try {
      const { written, kept } = await install_skill(this.muxy, project, skill, confirm);
      this.notice = written.length ? `Agent skill installed: ${written.join(", ")}` : `Agent skill left as it is: ${kept.join(", ")}`;
    } catch (error) {
      this.notice = `Couldn’t install the agent skill: ${error?.message ?? error}`;
    }
    this.render();
  }

  /** Muxy's editor is a tab of the Files extension. */
  open_markdown() {
    const extension = { id: "files", tabType: "code-editor", data: { filePath: this.store.path } };
    void this.muxy.tabs.open({ kind: "extensionWebView", extension }).catch((error) => {
      this.notice = `Couldn’t open ${this.store.path} in the Files extension’s editor: ${error?.message ?? error}`;
      this.render();
    });
  }

  // ---- Menus ------------------------------------------------------------------

  move_items(id) {
    const here = find_card(this.store.board, id)?.lane;
    return this.store.board.lanes
      .filter((lane) => lane !== here)
      .map((lane) => ({ label: `Move to ${lane.title ?? "No lane"}`, action: () => this.move(id, lane.id, 0) }));
  }

  move_menu(id, x, y) {
    const items = this.move_items(id);
    if (items.length) open_menu(x, y, items);
  }

  card_menu(id, x, y) {
    const found = find_card(this.store.board, id);
    if (!found) return;
    const { card, lane } = found;
    this.select(id, lane.id);
    open_menu(x, y, [
      { label: "Edit title", action: () => this.start_edit({ kind: "card", card: id }) },
      { label: "Details", action: () => this.open_details(id) },
      { label: is_done(card) ? "Mark open" : "Mark done", action: () => this.toggle(id) },
      null,
      ...this.move_items(id),
      null,
      { label: "Copy as Markdown", action: () => void this.copy(`- [${is_done(card) ? "x" : " "}] ${card.text}`) },
      { label: "Delete", danger: true, action: () => this.delete_card(id) },
    ]);
  }

  lane_menu(id, x, y) {
    const { lanes } = this.store.board;
    const at = lanes.findIndex((lane) => lane.id === id);
    const lane = lanes[at];
    if (!lane) return;
    this.select(null, id);
    const first = lanes[0].title === null ? 1 : 0;
    // A lane done by its name stays done: unchecking would change nothing.
    const by_name = !lane.complete && done_lane(this.store.board) === lane;
    open_menu(
      x,
      y,
      [
        { label: "New card", action: () => this.new_card(id, 0) },
        { label: "New lane", action: () => this.new_lane() },
        null,
        { label: "Rename", action: () => this.start_edit({ kind: "lane", lane: id }) },
        at > first && { label: "Move left", action: () => this.edit((board) => move_lane(board, id, at - 1)) },
        at >= first && at < lanes.length - 1 && { label: "Move right", action: () => this.edit((board) => move_lane(board, id, at + 1)) },
        lane.title !== null && !by_name && {
          label: "Done lane",
          checked: lane.complete,
          action: () => this.edit((board) => set_complete(board, id, !lane.complete)),
        },
        null,
        { label: "Delete lane", danger: true, action: () => this.delete_lane(id) },
      ].filter((item) => item !== false),
    );
  }

  board_menu(x, y) {
    const { store } = this;
    const ready = store.status === "ready" && !store.conflict;
    const list = this.view === "list";
    open_menu(
      x,
      y,
      [
        ready && { label: "New card", action: () => this.new_card() },
        ready && { label: "New lane", action: () => this.new_lane() },
        null,
        ready && store.past.length > 0 && { label: "Undo", action: () => this.travel("undo") },
        ready && store.future.length > 0 && { label: "Redo", action: () => this.travel("redo") },
        null,
        { label: "Hide done cards", checked: this.hide_done, action: () => this.set_view({ hide_done: !this.hide_done }) },
        { label: list ? "Show as board" : "Show as list", action: () => this.set_view({ view: list ? "board" : "list" }) },
        null,
        { label: "Open as Markdown", action: () => this.open_markdown() },
        { label: "Copy file path", action: () => void this.copy(store.path) },
        { label: "Open another file…", action: () => void this.choose_file() },
        null,
        { label: "Install agent skill", action: () => void this.install_agent_skill() },
      ].filter((item) => item !== false),
    );
  }

  new_card(lane = this.current_lane()?.lane.id ?? null, at = Infinity) {
    this.folded.delete(lane);
    this.start_edit({ kind: "add-card", lane, at });
  }

  new_lane() {
    const lanes = this.store.board.lanes;
    const here = lanes.findIndex((lane) => lane === this.current_lane()?.lane);
    this.start_edit({ kind: "add-lane", at: here < 0 ? lanes.length : here + 1 });
  }

  // ---- Keyboard ---------------------------------------------------------------

  on_key(event) {
    if (event.defaultPrevented || event.isComposing || menu_is_open() || !this.store?.board) return;
    const typing = event.target.closest?.("input:not([type=checkbox]), textarea, select");
    if (typing) return;
    const { key, shiftKey } = event;
    const mod = event.metaKey || event.ctrlKey;
    const run = (action) => {
      event.preventDefault();
      action();
    };
    if (mod && key.toLowerCase() === "z") return run(() => this.travel(shiftKey ? "redo" : "undo"));
    if (mod && key === "c" && this.cursor !== null && !String(getSelection())) {
      const { card } = find_card(this.store.board, this.cursor);
      return run(() => void this.copy(`- [${is_done(card) ? "x" : " "}] ${card.text}`));
    }
    if (mod || event.altKey) return;
    // Buttons keep Enter and Space for themselves.
    if ((key === "Enter" || key === " ") && event.target.closest?.("button, input, [role=button]")) return;

    if (key === "Escape") {
      return run(() => {
        if (this.details !== null) return this.close_details();
        if (this.filter) this.filter = "";
        else this.cursor = this.lane_cursor = null;
        this.render();
      });
    }
    if (key === "/") return run(() => this.root.querySelector("[data-key=filter]")?.focus());
    if (key === "v") return run(() => this.set_view({ view: this.view === "list" ? "board" : "list" }));
    if (key === ".") return run(() => this.set_view({ hide_done: !this.hide_done }));
    if (this.store.conflict) return;

    const arrows = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    const vim = { k: [0, -1], j: [0, 1], h: [-1, 0], l: [1, 0] };
    const direction = arrows[key] ?? vim[key.toLowerCase()];
    if (direction) {
      const [dx, dy] = direction;
      return run(() => (shiftKey ? this.shift(dx, dy) : dx ? this.step_lane(dx) : this.step(dy)));
    }
    if (key === "Home" || key === "End") return run(() => this.edge(key === "End"));
    if (key === "n") return run(() => this.new_lane());

    const lane = this.current_lane()?.lane;
    const card = this.cursor === null ? null : find_card(this.store.board, this.cursor);
    if (key === "o" || key === "O") {
      if (!card) return run(() => this.new_card(lane?.id ?? null, key === "o" ? Infinity : 0));
      return run(() => this.new_card(card.lane.id, card.index + (key === "o" ? 1 : 0)));
    }
    if (card) {
      if (key === " ") return run(() => this.toggle(this.cursor));
      if (key === "Enter") return run(() => this.start_edit({ kind: "card", card: this.cursor }));
      if (key === "i") return run(() => this.open_details(this.cursor));
      if (key === "Delete" || key === "Backspace") return run(() => this.delete_card(this.cursor));
      if (key === "m") {
        const box = this.root.querySelector(`[data-card="${this.cursor}"]`)?.getBoundingClientRect();
        return run(() => this.move_menu(this.cursor, box?.left ?? 0, box?.bottom ?? 0));
      }
    }
    if (!lane) return;
    const at = this.store.board.lanes.indexOf(lane);
    if (key === "Enter") return run(() => this.new_card(lane.id, 0));
    if (key === "r") return run(() => this.start_edit({ kind: "lane", lane: lane.id }));
    if (key === "f") return run(() => this.fold(lane.id));
    if (key === "[" || key === "]") return run(() => this.edit((board) => move_lane(board, lane.id, at + (key === "[" ? -1 : 1))));
    if (key === "D") return run(() => this.delete_lane(lane.id));
    if (key === "c" && lane.title !== null) return run(() => this.edit((board) => set_complete(board, lane.id, !lane.complete)));
  }

  // ---- The open editor --------------------------------------------------------

  start_edit(place) {
    if (has_draft(this.editor) && !this.commit()) return;
    this.editor = open_editor(this.store.board, place);
    this.render();
    const field = this.root.querySelector("[data-key=editor]");
    field?.focus();
    field?.select();
    field?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  close_editor() {
    this.editor = null;
  }

  /** Saves the open editor's draft; false when it was refused and stays open. */
  commit() {
    const { editor } = this;
    if (!editor) return true;
    this.editor = null;
    if (editor.value.trim() && has_draft(editor)) {
      const error = this.try_edit((board) => {
        switch (editor.kind) {
          case "card":
            return set_card_text(board, editor.card, editor.value);
          case "subtask":
            return set_subtask_text(board, editor.card, editor.index, editor.value);
          case "add-subtask":
            return add_subtask(board, editor.card, editor.value);
          case "add-card":
            return add_card(board, editor.lane, editor.value, editor.at);
          case "lane":
            return rename_lane(board, editor.lane, editor.value);
          default:
            return add_lane(board, editor.value, editor.at);
        }
      });
      if (error) {
        this.editor = Object.assign(editor, { error });
        this.render();
        return false;
      }
    }
    this.render();
    return true;
  }

  /** Commits on Enter, and keeps adding where that is what the user was doing. */
  commit_and_continue() {
    const { editor } = this;
    const adding = (editor.kind === "add-card" || editor.kind === "add-subtask") && editor.value.trim();
    if (!this.commit() || !adding) return;
    // The first card of a board without lanes makes the lane the next goes in.
    const lane = editor.lane ?? this.store.board.lanes[0]?.id;
    const at = Number.isFinite(editor.at) ? editor.at + 1 : editor.at;
    this.start_edit({ kind: editor.kind, lane, card: editor.card, at });
  }

  cancel_edit() {
    this.close_editor();
    this.render();
  }

  // ---- Rendering --------------------------------------------------------------

  render() {
    // Replacing the dragged card's element would end the drag.
    if (this.drag) {
      this.drag.redraw = true;
      return;
    }
    const scrolled = new Map(
      [...this.root.querySelectorAll("[data-scroll]")].map((node) => [node.dataset.scroll, [node.scrollLeft, node.scrollTop]]),
    );
    const active = document.activeElement;
    const focus = active?.dataset?.key;
    const selection = typeof active?.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;

    // Removing a focused field blurs it, which must not save its draft.
    this.rendering = true;
    this.root.replaceChildren(...[this.header(), ...this.banners(), this.content(), this.toast_bar()].filter(Boolean));
    this.rendering = false;

    for (const node of this.root.querySelectorAll("[data-scroll]")) {
      const [left, top] = scrolled.get(node.dataset.scroll) ?? [0, 0];
      node.scrollLeft = left;
      node.scrollTop = top;
    }
    this.root.querySelectorAll(".field textarea[rows='1']").forEach(fit_height);
    if (focus) {
      const field = this.root.querySelector(`[data-key="${focus}"]`);
      field?.focus({ preventScroll: true });
      if (selection && field) field.setSelectionRange(...selection);
    }
  }

  toast_bar() {
    if (!this.toast) return null;
    return h(
      "div",
      { class: "toast", role: "status" },
      h("span", { class: "toast-text" }, this.toast.text),
      h("button", { class: "mx-btn", type: "button", onclick: () => this.travel("undo") }, "Undo"),
    );
  }

  header() {
    const { store } = this;
    if (!store) return null;
    const board = store.board;
    const { open, done } = board ? counts(board) : {};
    const shown = this.visible().reduce((sum, lane) => sum + lane.cards.length, 0);
    let summary = `${open} open · ${done} done`;
    if (this.filter.trim()) summary = `${shown} of ${open + done}`;
    else if (this.hide_done && done) summary = `${open} open · ${done} done hidden`;
    const mode = (view, label) =>
      h(
        "button",
        { class: cls("mx-btn mx-btn-ghost", this.view === view && "is-on"), type: "button", "aria-pressed": String(this.view === view), "data-key": `view-${view}`, onclick: () => this.set_view({ view }) },
        label,
      );
    return h(
      "header",
      { class: "mx-toolbar bar" },
      h(
        "button",
        {
          class: "mx-btn mx-btn-ghost file",
          type: "button",
          title: `${store.path}: open another Markdown file`,
          "data-key": "file",
          onclick: () => void this.choose_file(),
        },
        icon(FILE),
        h("span", { class: "file-name" }, store.path),
        icon(CHEVRON, { size: 12 }),
      ),
      board && h("span", { class: "counts" }, summary),
      h("span", { class: "mx-spacer" }),
      store.saving && h("span", { class: "counts", role: "status" }, "Saving…"),
      board &&
        h("input", {
          class: "mx-input filter",
          type: "search",
          placeholder: "Filter  /",
          "aria-label": "Filter cards by text or #tag",
          "data-key": "filter",
          value: this.filter,
          oninput: (event) => {
            this.filter = event.target.value;
            this.render();
          },
          onkeydown: (event) => {
            if (event.key === "Escape") this.filter = "";
            else if (event.key !== "Enter" && event.key !== "ArrowDown") return;
            event.preventDefault();
            event.target.blur();
            if (event.key !== "Escape") this.step(1);
            this.render();
          },
        }),
      board && mode("board", "Board"),
      board && mode("list", "List"),
      board &&
        h(
          "button",
          { class: "mx-btn mx-btn-ghost", type: "button", "data-key": "add-lane", disabled: store.conflict !== null, onclick: () => this.new_lane() },
          icon(PLUS),
          "Lane",
        ),
      h(
        "button",
        {
          class: "mx-icon-btn",
          type: "button",
          title: "Board menu",
          "aria-label": "Board menu",
          "data-key": "more",
          onclick: (event) => {
            const box = event.currentTarget.getBoundingClientRect();
            this.board_menu(box.right, box.bottom);
          },
        },
        icon(MORE),
      ),
    );
  }

  banners() {
    const { store, lost, notice } = this;
    const banners = [];
    if (store?.conflict) banners.push(this.conflict_banner(store));
    else if (store?.save_error) {
      banners.push(
        banner(
          `Not saved to ${store.path}: ${store.save_error}`,
          ["Retry", () => void store.save()],
          ["Discard my changes", () => void store.take_theirs()],
        ),
      );
    }
    if (lost) {
      const drop = () => {
        this.lost = null;
        this.render();
      };
      const add = () => {
        this.lost = null;
        this.edit((board) => add_card(board, board.lanes[0]?.id ?? null, lost.value));
        if (this.notice) this.lost = lost;
        this.render();
      };
      const can_add = store?.board && !store.conflict && lost.kind !== "lane";
      banners.push(
        banner(
          `What you were editing changed or went away on disk. Your text: “${lost.value.trim()}”`,
          can_add && ["Add as a card", add],
          ["Discard", drop],
        ),
      );
    }
    if (notice) {
      banners.push(
        banner(notice, [
          "Dismiss",
          () => {
            this.notice = null;
            this.render();
          },
        ]),
      );
    }
    return banners;
  }

  conflict_banner(store) {
    const { theirs, overwritten } = store.conflict;
    const mine = () => void store.keep_mine();
    const other = () => void store.take_theirs();
    if (overwritten) {
      return banner(
        `${store.path} also changed on disk while your edit was being saved, and your version replaced that change.`,
        ["Keep mine", mine],
        ["Restore the other version", other],
      );
    }
    if (theirs === null) {
      return banner(
        `${store.path} is gone from disk, and this board has changes that were not saved.`,
        ["Write it again", mine],
        ["Discard my changes", other],
      );
    }
    return banner(
      `${store.path} changed on disk, so your latest changes were not saved.`,
      ["Load the file’s version", other],
      ["Overwrite with mine", mine],
    );
  }

  content() {
    const { store } = this;
    if (!store) {
      return this.project ? loading() : empty("No project open", "Open a project to see its TODO.md as a board.");
    }
    const choose = h("button", { class: "mx-btn", type: "button", onclick: () => void this.choose_file() }, "Choose a file…");
    if (store.status === "loading") return loading();
    if (store.status === "error") return empty(`Can’t read ${store.path}`, store.error, choose);
    if (store.status === "missing") {
      const create = () => void store.create(TEMPLATE);
      return empty(
        `No ${store.path} here yet`,
        "Create it with Todo, Doing and Done lanes, or open another Markdown file.",
        h("button", { class: "mx-btn mx-btn-primary", type: "button", onclick: create }, `Create ${store.path}`),
        choose,
      );
    }
    const finish = done_lane(store.board);
    const lanes = this.visible();
    const adding = this.editor?.kind === "add-lane" ? Math.min(this.editor.at ?? lanes.length, lanes.length) : null;
    const sections = lanes.map(({ lane, cards }) => this.lane(lane, cards, lane === finish));
    if (adding !== null) sections.splice(adding, 0, h("section", { class: "lane" }, this.field("Lane title")));
    const found = this.details === null ? null : find_card(store.board, this.details);
    return h(
      "div",
      { class: cls("body", store.conflict && "is-locked"), inert: store.conflict !== null },
      h(
        "main",
        { class: cls("board", this.view === "list" && "is-list"), "data-scroll": "board" },
        sections,
        lanes.length === 0 && this.empty_board(),
      ),
      found && details_sheet(this, found.lane, found.card),
    );
  }

  empty_board() {
    if (this.editor?.kind === "add-card") return h("section", { class: "lane" }, this.field("Card text"));
    const template = () => this.edit((board) => ["Todo", "Doing", "Done"].reduce((next, title) => add_lane(next, title), board));
    return empty(
      "No tasks in this file yet",
      "Add a card or a lane. The rest of the file stays as it is.",
      h("button", { class: "mx-btn mx-btn-primary", type: "button", onclick: template }, "Add Todo, Doing, Done"),
      h(
        "button",
        { class: "mx-btn", type: "button", "data-key": "first-card", onclick: () => this.start_edit({ kind: "add-card", lane: null }) },
        "Add a card",
      ),
    );
  }

  lane(lane, cards, is_done_lane) {
    const { editor } = this;
    const title = lane.title === null ? "No lane" : lane.title || "Untitled";
    const folded = this.folded.has(lane.id);
    const rows = cards.map((card) => this.card(card));
    if (editor?.kind === "add-card" && editor.lane === lane.id) {
      // Among the shown cards, before the first at or past its place.
      const before = cards.findIndex((card) => lane.cards.indexOf(card) >= editor.at);
      rows.splice(before < 0 ? rows.length : before, 0, h("li", { class: "mx-card card" }, this.field("Card text")));
    }
    const list = h("ul", { class: "cards", "data-scroll": `lane-${lane.id}` }, rows);
    const head =
      editor?.kind === "lane" && editor.lane === lane.id
        ? this.field("Lane title")
        : h(
            "h2",
            { class: "lane-head", draggable: "true" },
            h(
              "button",
              { class: "mx-icon-btn fold", type: "button", "aria-expanded": String(!folded), "aria-label": `Fold ${title}`, "data-key": `fold-${lane.id}`, onclick: () => this.fold(lane.id) },
              icon(CHEVRON, { size: 12 }),
            ),
            h(
              "span",
              { class: cls("lane-title", lane.title === null && "is-untitled"), title: "Double-click to rename", ondblclick: () => this.start_edit({ kind: "lane", lane: lane.id }) },
              title,
            ),
            h("span", { class: "mx-badge mx-badge-count", title: count(cards.length, "card") }, String(cards.length)),
            is_done_lane && h("span", { class: "done-lane", title: "Cards moved here are marked done" }, icon(CHECK)),
            h("span", { class: "mx-spacer" }),
            h(
              "button",
              { class: "mx-icon-btn", type: "button", title: "New card at the top", "aria-label": `New card at the top of ${title}`, "data-key": `top-${lane.id}`, onclick: () => this.new_card(lane.id, 0) },
              icon(PLUS, { size: 12 }),
            ),
            h(
              "button",
              {
                class: "mx-icon-btn",
                type: "button",
                title: "Lane menu",
                "aria-label": `Menu of ${title}`,
                "data-key": `menu-${lane.id}`,
                onclick: (event) => {
                  const box = event.currentTarget.getBoundingClientRect();
                  this.lane_menu(lane.id, box.left, box.bottom);
                },
              },
              icon(MORE, { size: 12 }),
            ),
          );
    head.addEventListener("dragstart", (event) => this.start_drag(event, head, { lane: lane.id }));
    head.addEventListener("dragend", () => this.end_drag());
    const here = this.cursor === null && this.lane_cursor === lane.id;
    const section = h(
      "section",
      {
        class: cls("lane", folded && "is-folded", here && "is-selected"),
        "aria-label": title,
        "data-lane": String(lane.id),
        onclick: (event) => {
          if (event.target === event.currentTarget || event.target.closest(".lane-head") === head) {
            if (!event.target.closest("button")) this.select(null, lane.id);
          }
        },
        oncontextmenu: (event) => {
          if (event.target.closest("input, textarea, .card")) return;
          event.preventDefault();
          this.lane_menu(lane.id, event.clientX, event.clientY);
        },
      },
      head,
      !folded && list,
      !folded &&
        h(
          "button",
          { class: "mx-btn mx-btn-ghost add-card", type: "button", "data-key": `add-${lane.id}`, onclick: () => this.new_card(lane.id) },
          icon(PLUS),
          "Add card",
        ),
    );
    this.accept_drops(section, list, lane);
    return section;
  }

  card(card) {
    const { editor } = this;
    const is_editing = (kind) => editor?.kind === kind && editor.card === card.id;
    const tasks = subtasks(card);
    const body = notes(card);
    const unusual = card.mark !== null && !/[ xX]/.test(card.mark);
    const lane = () => find_card(this.store.board, card.id)?.lane.id;
    const node = h(
      "li",
      {
        class: cls("mx-card card", is_done(card) && "is-done", this.cursor === card.id && "is-selected"),
        draggable: "true",
        "data-card": String(card.id),
        onclick: (event) => {
          if (!event.target.closest("button, input, textarea")) this.select(card.id, lane());
        },
        ondblclick: (event) => {
          if (!event.target.closest("button, input, textarea")) this.start_edit({ kind: "card", card: card.id });
        },
        oncontextmenu: (event) => {
          if (event.target.closest("textarea")) return;
          event.preventDefault();
          this.card_menu(card.id, event.clientX, event.clientY);
        },
      },
      h(
        "div",
        { class: "card-line" },
        h("input", {
          type: "checkbox",
          checked: is_done(card),
          "aria-label": `Done: ${card.text}`,
          "data-key": `done-${card.id}`,
          onchange: () => this.toggle(card.id),
        }),
        is_editing("card") ? this.field("Card text") : h("span", { class: "card-text" }, card_title(card)),
        unusual && h("span", { class: "mx-badge", title: "This card’s checkbox mark in the file" }, card.mark),
        h(
          "button",
          { class: "mx-icon-btn reveal", type: "button", title: "Details", "aria-label": "Details", "data-key": `details-${card.id}`, onclick: () => this.open_details(card.id) },
          icon(MORE, { size: 12 }),
        ),
      ),
      chips(card, Boolean(body)),
      body && h("p", { class: "notes" }, body),
      tasks.length > 0 && h("ul", { class: "subtasks" }, tasks.map((task, index) => this.subtask(card, task, index))),
      is_editing("add-subtask") && this.field("Subtask"),
    );
    // Text being selected in a field must not drag the card away.
    if (is_editing("card") || is_editing("subtask") || is_editing("add-subtask")) node.draggable = false;
    node.addEventListener("dragstart", (event) => this.start_drag(event, node, { card: card.id }));
    node.addEventListener("dragend", () => this.end_drag());
    return node;
  }

  subtask(card, task, index, in_sheet = false) {
    const { editor } = this;
    if (editor?.kind === "subtask" && editor.card === card.id && editor.index === index && Boolean(editor.sheet) === in_sheet) {
      return h("li", null, this.field("Subtask"));
    }
    const key = `${in_sheet ? "sheet-" : ""}${card.id}-${index}`;
    const edit = () => this.start_edit({ kind: "subtask", card: card.id, index, sheet: in_sheet });
    const node = h(
      "li",
      {
        class: cls("card-line", task.done && "is-done"),
        draggable: in_sheet ? "true" : null,
        oncontextmenu: (event) => {
          event.preventDefault();
          event.stopPropagation();
          const move = (to) => () => this.edit((board) => move_subtask(board, card.id, index, to));
          open_menu(
            event.clientX,
            event.clientY,
            [
              { label: "Edit", action: edit },
              index > 0 && { label: "Move up", action: move(index - 1) },
              index < subtasks(card).length - 1 && { label: "Move down", action: move(index + 1) },
              null,
              { label: "Delete", danger: true, action: () => this.delete_subtask(card.id, index) },
            ].filter((item) => item !== false),
          );
        },
      },
      h("input", {
        type: "checkbox",
        checked: task.done,
        "aria-label": `Done: ${task.text}`,
        "data-key": `subtask-done-${key}`,
        onchange: () => this.edit((board) => toggle_subtask(board, card.id, index)),
      }),
      h("span", { class: "card-text", title: "Edit", ...pressable(edit), "data-key": `subtask-${key}` }, task.text || "Empty subtask"),
      h(
        "button",
        {
          class: "mx-icon-btn reveal",
          type: "button",
          title: "Remove subtask",
          "aria-label": `Remove subtask: ${task.text}`,
          "data-key": `subtask-remove-${key}`,
          onclick: () => this.delete_subtask(card.id, index),
        },
        icon(CROSS, { size: 12 }),
      ),
    );
    if (in_sheet) {
      node.addEventListener("dragstart", (event) => this.start_drag(event, node, { subtask: index, of: card.id }));
      node.addEventListener("dragend", () => this.end_drag());
      node.addEventListener("dragover", (event) => {
        if (this.drag?.of === card.id) event.preventDefault();
      });
      node.addEventListener("drop", (event) => {
        if (this.drag?.of !== card.id) return;
        event.preventDefault();
        const from = this.drag.subtask;
        this.drag = null;
        this.edit((board) => move_subtask(board, card.id, from, index));
      });
    }
    return node;
  }

  field(label) {
    const { editor } = this;
    return h(
      "div",
      { class: "field" },
      h("textarea", {
        class: "mx-textarea",
        rows: "1",
        placeholder: label,
        "aria-label": label,
        "data-key": "editor",
        value: editor.value,
        oninput: (event) => {
          editor.value = event.target.value;
          fit_height(event.target);
        },
        onkeydown: (event) => {
          if (event.isComposing) return;
          if (event.key === "Enter") {
            event.preventDefault();
            this.commit_and_continue();
          } else if (event.key === "Escape") {
            event.preventDefault();
            this.cancel_edit();
          }
        },
      }),
      editor.changed_to !== null &&
        h("p", { class: "warning" }, `Changed on disk to “${editor.changed_to}”. Saving replaces it with yours.`),
      editor.error && h("p", { class: "warning" }, editor.error),
      h(
        "div",
        { class: "field-actions" },
        h("button", { class: "mx-btn mx-btn-primary", type: "button", onclick: () => this.commit() }, "Save"),
        h("button", { class: "mx-btn mx-btn-ghost", type: "button", onclick: () => this.cancel_edit() }, "Cancel"),
      ),
    );
  }

  // ---- Dragging ---------------------------------------------------------------

  start_drag(event, node, what) {
    event.stopPropagation();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", "");
    this.drag = { ...what, redraw: false };
    node.classList.add("is-dragged");
  }

  end_drag() {
    if (!this.drag) return;
    this.drag = null;
    this.render();
  }

  /** A lane takes dragged cards, and dragged lanes to stand in its place. */
  accept_drops(section, list, lane) {
    /** The slot among the shown cards at `y`, not counting the dragged one. */
    const place_at = (y) => {
      const others = [...list.children].filter((node) => node.dataset.card && node.dataset.card !== String(this.drag.card));
      const index = others.findIndex((node) => {
        const { top, height } = node.getBoundingClientRect();
        return y < top + height / 2;
      });
      return { others, index: index === -1 ? others.length : index };
    };
    const takes = () => this.drag && (this.drag.card !== undefined || this.drag.lane !== undefined);
    section.addEventListener("dragover", (event) => {
      if (!takes()) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      clear_drop_marks(this.root);
      section.classList.add("is-target");
      if (this.drag.card === undefined) return;
      const { others, index } = place_at(event.clientY);
      if (others[index]) others[index].classList.add("drop-before");
      else others.at(-1)?.classList.add("drop-after");
    });
    section.addEventListener("dragleave", (event) => {
      if (!section.contains(event.relatedTarget)) clear_drop_marks(this.root);
    });
    section.addEventListener("drop", (event) => {
      if (!takes()) return;
      event.preventDefault();
      const { card, lane: dragged } = this.drag;
      // A folded lane shows no cards: a card dropped on it goes last.
      const slot = this.folded.has(lane.id) ? Infinity : card === undefined ? 0 : place_at(event.clientY).index;
      this.drag = null;
      if (card !== undefined) return this.move(card, lane.id, slot);
      const to = this.store.board.lanes.findIndex((other) => other.id === lane.id);
      this.edit((board) => move_lane(board, dragged, to));
    });
  }
}

function clear_drop_marks(root) {
  for (const node of root.querySelectorAll(".is-target, .drop-before, .drop-after")) {
    node.classList.remove("is-target", "drop-before", "drop-after");
  }
}

/** Attributes that make text act as a button. A real one would not let its card be dragged by it. */
function pressable(action) {
  return {
    role: "button",
    tabindex: "0",
    onclick: action,
    onkeydown: (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      action();
    },
  };
}

function fit_height(field) {
  field.style.height = "auto";
  field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`;
}

function banner(text, ...actions) {
  return h(
    "div",
    { class: "banner", role: "alert" },
    h("span", { class: "banner-text" }, text),
    actions.filter(Boolean).map(([label, action]) => h("button", { class: "mx-btn", type: "button", onclick: action }, label)),
  );
}

function loading() {
  return h("div", { class: "mx-empty" }, h("span", { class: "mx-spinner", role: "status", "aria-label": "Loading" }));
}

function empty(title, copy, ...actions) {
  return h(
    "div",
    { class: "mx-empty" },
    h("div", { class: "mx-empty-title" }, title),
    h("div", { class: "mx-empty-copy" }, copy),
    actions.length > 0 && h("div", { class: "empty-actions" }, actions),
  );
}
