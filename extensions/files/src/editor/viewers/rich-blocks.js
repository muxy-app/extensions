// Rich mode's rendered blocks. Tables and Mermaid diagrams render in place,
// like the preview. Table cells are edited where they are; the Source button
// on either block puts the caret in it, which shows its Markdown until the
// caret leaves. Widgets that span lines must come from a state field.
import { syntaxTree } from "@codemirror/language";
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, runScopeHandlers } from "@codemirror/view";
import { h, icon_svg } from "@/shared/dom";
import { inline_html } from "./markdown-inline.js";
import { cell_change, cell_text, render_table, row_line, table_cells } from "./markdown-table.js";
import { render_mermaid } from "./mermaid-render.js";

const SourceIcon = () => icon_svg([{ d: "m9 7-5 5 5 5" }, { d: "m15 7 5 5-5 5" }], 13, 2.2);

class BlockWidget extends WidgetType {
  constructor(source, caret) {
    super();
    this.source = source;
    this.caret = caret;
  }

  eq(other) { return other.constructor === this.constructor && other.source === this.source && other.caret === this.caret; }

  toDOM(view) {
    const wrap = h("div", { class: `rich-block ${this.className}` });
    const body = h("div", { class: "rich-block-body" });
    const edit = h("button", { type: "button", class: "rich-block-source", title: "Edit the Markdown source" },
      SourceIcon(), "Source");
    edit.addEventListener("mousedown", (event) => event.preventDefault());
    edit.addEventListener("click", () => {
      view.dispatch({ selection: { anchor: view.posAtDOM(wrap) + wrap.widget.caret }, scrollIntoView: true });
      view.focus();
    });
    wrap.append(body, edit);
    wrap.widget = this;
    this.fill(body, view, wrap);
    return wrap;
  }
}

class MermaidWidget extends BlockWidget {
  constructor(source, caret, isDark) {
    super(source, caret);
    this.isDark = isDark;
  }

  eq(other) { return super.eq(other) && other.isDark === this.isDark; }
  get className() { return "rich-mermaid"; }
  fill(body, view) { void render_mermaid(body, this.source, this.isDark).then(() => view.requestMeasure()); }
}

// Where to put focus once a table is rebuilt, after a row was added.
let pendingCell = null;

function cell_at(wrap, row, col) {
  return wrap.querySelector(`[data-row="${row}"][data-col="${col}"]`);
}

function render_cell(cell) {
  cell.innerHTML = inline_html(cell_text(cell.dataset.raw));
}

function caret_to_end(cell) {
  const range = document.createRange();
  range.selectNodeContents(cell);
  range.collapse(false);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function focus_cell(cell) {
  if (!cell) return;
  cell.focus();
  caret_to_end(cell);
}

/** The editor position on the line just below or above a table. */
function beside_table(view, wrap, below) {
  const from = view.posAtDOM(wrap);
  const to = from + wrap.widget.source.length;
  return below ? Math.min(to + 1, view.state.doc.length) : Math.max(from - 1, 0);
}

/** Leaves the table for the line above or below it, in the editor. */
function exit_table(view, wrap, below) {
  view.dispatch({ selection: { anchor: beside_table(view, wrap, below) }, scrollIntoView: true });
  view.focus();
}

// Editor commands that still apply while typing in a cell.
const FORWARDED_KEYS = new Set(["s", "z", "y"]);

class TableWidget extends BlockWidget {
  get className() { return "rich-table"; }

  get rows() { return this.source.split("\n").length - 2; }

  fill(body, view, wrap) {
    body.append(render_table(this.source.split("\n")));
    for (const cell of body.querySelectorAll("[data-col]")) {
      cell.setAttribute("contenteditable", "plaintext-only");
      cell.spellcheck = true;
    }
    body.addEventListener("focusin", (event) => {
      const cell = event.target.closest("[data-col]");
      // Park the editor's caret by the table, so undo returns here.
      view.dispatch({ selection: { anchor: beside_table(view, wrap, true) } });
      const text = cell_text(cell.dataset.raw);
      if (cell.textContent === text) return;
      // The cell showed formatting; edit its Markdown instead.
      cell.textContent = text;
      requestAnimationFrame(() => document.activeElement === cell && caret_to_end(cell));
    });
    body.addEventListener("focusout", (event) => render_cell(event.target.closest("[data-col]")));
    body.addEventListener("input", (event) => this.onInput(view, wrap, event.target.closest("[data-col]")));
    body.addEventListener("keydown", (event) => this.onKey(view, wrap, event));
    if (pendingCell?.view === view) {
      const { row, col } = pendingCell;
      pendingCell = null;
      requestAnimationFrame(() => wrap.isConnected && focus_cell(cell_at(wrap, row, col)));
    }
  }

  onInput(view, wrap, cell) {
    let text = cell.textContent;
    if (/[\r\n]/.test(text)) {
      text = text.replace(/\r?\n/g, " ");
      cell.textContent = text;
      caret_to_end(cell);
    }
    // Browsers type a trailing space as a no-break space.
    text = text.replace(/\u00a0/g, " ");
    const change = cell_change(wrap.widget.source, Number(cell.dataset.row), Number(cell.dataset.col), text);
    const from = view.posAtDOM(wrap);
    // The source keeps cells trimmed; match it so the space just typed stays.
    cell.dataset.raw = text.replace(/\s+/g, " ").trim().replace(/\\?\|/g, "\\|");
    if (view.state.sliceDoc(from + change.from, from + change.to) === change.insert) return;
    view.dispatch({ changes: { from: from + change.from, to: from + change.to, insert: change.insert }, userEvent: "input.type" });
  }

  onKey(view, wrap, event) {
    const cell = event.target.closest("[data-col]");
    if (!cell || event.isComposing) return;
    const mod = event.metaKey || event.ctrlKey;
    if (mod) {
      if (FORWARDED_KEYS.has(event.key.toLowerCase()) && runScopeHandlers(view, event, "editor")) event.preventDefault();
      return;
    }
    const row = Number(cell.dataset.row);
    const col = Number(cell.dataset.col);
    const cols = wrap.querySelectorAll('[data-row="0"]').length;
    const rows = wrap.widget.rows;
    const move = (r, c) => { event.preventDefault(); focus_cell(cell_at(wrap, r, c)); };
    if (event.key === "Tab") {
      if (!event.shiftKey && col + 1 < cols) return move(row, col + 1);
      if (!event.shiftKey && row < rows) return move(row + 1, 0);
      if (event.shiftKey && col > 0) return move(row, col - 1);
      if (event.shiftKey && row > 0) return move(row - 1, cols - 1);
      event.preventDefault();
      if (event.shiftKey) return;
      // Tab in the last cell adds a row, as in a spreadsheet.
      const end = view.posAtDOM(wrap) + wrap.widget.source.length;
      pendingCell = { view, row: rows + 1, col: 0 };
      view.dispatch({ changes: { from: end, insert: `\n|${"  |".repeat(cols)}` }, userEvent: "input" });
    } else if (event.key === "Enter" || event.key === "ArrowDown" || event.key === "ArrowUp") {
      const up = event.key === "ArrowUp" || (event.key === "Enter" && event.shiftKey);
      if (up ? row > 0 : row < rows) return move(row + (up ? -1 : 1), col);
      event.preventDefault();
      exit_table(view, wrap, !up);
    } else if (event.key === "Escape") {
      event.preventDefault();
      exit_table(view, wrap, true);
    }
  }

  // Keep the table, and the cell being typed in, when only cell text changed.
  updateDOM(dom, view) {
    if (!(dom.widget instanceof TableWidget)) return false;
    const lines = this.source.split("\n");
    const cols = dom.querySelectorAll('[data-row="0"]').length;
    if (this.rows !== dom.widget.rows || table_cells(lines[0]).length !== cols) return false;
    dom.widget = this;
    for (const cell of dom.querySelectorAll("[data-col]")) {
      const raw = table_cells(lines[row_line(Number(cell.dataset.row))])[Number(cell.dataset.col)]?.text ?? "";
      if (raw === cell.dataset.raw) continue;
      cell.dataset.raw = raw;
      if (document.activeElement === cell) {
        cell.textContent = cell_text(raw);
        caret_to_end(cell);
      } else {
        render_cell(cell);
      }
    }
    return true;
  }
}

const setFocus = StateEffect.define();
const focused = StateField.define({
  create: () => false,
  update: (value, tr) => tr.effects.reduce((v, e) => (e.is(setFocus) ? e.value : v), value),
});

// Containers a table or fence can sit in without a prefix such as "> " on
// its lines; blocks inside quotes stay as styled source.
const BLOCK_PARENTS = new Set(["Document", "BulletList", "OrderedList", "ListItem"]);

function block_widgets(state, isDark) {
  const { doc, selection } = state;
  const active = state.field(focused);
  const ranges = [];
  syntaxTree(state).iterate({ enter(ref) {
    const { name, node } = ref;
    if (BLOCK_PARENTS.has(name)) return true;
    if (name !== "Table" && name !== "FencedCode") return false;
    const line = doc.lineAt(ref.from);
    if (state.sliceDoc(line.from, ref.from).trim()) return false;
    const from = line.from;
    const to = doc.lineAt(ref.to).to;
    if (active && selection.ranges.some((r) => r.to >= from && r.from <= to)) return false;
    if (name === "Table") {
      const source = state.sliceDoc(from, to);
      if (source.split("\n").length >= 2) {
        ranges.push(Decoration.replace({ widget: new TableWidget(source, ref.from - from), block: true }).range(from, to));
      }
      return false;
    }
    const info = node.getChild("CodeInfo");
    const code = node.getChild("CodeText");
    if (!info || !code || node.getChildren("CodeMark").length < 2) return false;
    if (state.sliceDoc(info.from, info.to).trim().toLowerCase() !== "mermaid") return false;
    const indent = ref.from - from;
    const source = state.sliceDoc(code.from, code.to).split("\n")
      .map((text) => text.replace(new RegExp(`^ {0,${indent}}`), "")).join("\n");
    ranges.push(Decoration.replace({ widget: new MermaidWidget(source, code.from - from, isDark), block: true }).range(from, to));
    return false;
  } });
  return Decoration.set(ranges);
}

export function rendered_blocks(isDark) {
  const field = StateField.define({
    create: (state) => block_widgets(state, isDark),
    update(value, tr) {
      if (tr.docChanged || tr.selection || tr.effects.some((e) => e.is(setFocus)) ||
          syntaxTree(tr.startState) !== syntaxTree(tr.state)) {
        return block_widgets(tr.state, isDark);
      }
      return value;
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  return [focused, field, EditorView.focusChangeEffect.of((_, focusing) => setFocus.of(focusing))];
}
