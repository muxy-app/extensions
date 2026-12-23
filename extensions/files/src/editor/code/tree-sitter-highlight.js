import { RangeSetBuilder, StateEffect } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin } from "@codemirror/view";
import { syn } from "./syntax-theme.js";

const MAX_TREE_SITTER_DOC = 1_500_000;
const READ_CHUNK = 8192;
const PARSE_TURN_MS = 20;

/** Announces that a parse spread over several turns is done. */
const parsed = StateEffect.define();

const CAPTURE_CLASSES = {
  comment: "comment",
  keyword: "keyword",
  conditional: "keyword",
  repeat: "keyword",
  include: "keyword",
  exception: "keyword",
  label: "keyword",
  string: "string",
  "string.special": "regexp",
  "string.regexp": "regexp",
  regexp: "regexp",
  escape: "escape",
  "string.escape": "escape",
  character: "constant",
  number: "constant",
  float: "constant",
  boolean: "constant",
  constant: "constant",
  "variable.builtin": "constant",
  "variable.special": "constant",
  "variable.member": "property",
  function: "function",
  method: "function",
  constructor: "function",
  variant: "constant",
  type: "type",
  namespace: "type",
  module: "type",
  property: "property",
  field: "property",
  attribute: "property",
  tag: "tag",
  operator: "punct",
  delimiter: "punct",
  punctuation: "punct",
};

const mark_cache = new Map();

function mark_for(capture_name) {
  let key = capture_name;
  while (key) {
    const token = CAPTURE_CLASSES[key];
    if (token) {
      let mark = mark_cache.get(token);
      if (!mark) {
        mark = Decoration.mark({ class: `mxf-syn-${token}` });
        mark_cache.set(token, mark);
      }
      return mark;
    }
    const dot = key.lastIndexOf(".");
    key = dot === -1 ? "" : key.slice(0, dot);
  }
  return null;
}

const tree_sitter_theme = EditorView.baseTheme({
  ".mxf-syn-punct": { color: "var(--muxy-foreground-muted)" },
  ".mxf-syn-comment": { color: "var(--muxy-foreground-muted)", fontStyle: "italic" },
  ".mxf-syn-keyword": { color: syn("keyword") },
  ".mxf-syn-string": { color: syn("string") },
  ".mxf-syn-constant": { color: syn("constant") },
  ".mxf-syn-function": { color: syn("function") },
  ".mxf-syn-type": { color: syn("type") },
  ".mxf-syn-property": { color: syn("property") },
  ".mxf-syn-tag": { color: syn("tag") },
  ".mxf-syn-regexp": { color: syn("regexp") },
  ".mxf-syn-escape": { color: syn("escape") },
});

function tree_point(doc, pos) {
  const line = doc.lineAt(pos);
  return { row: line.number - 1, column: pos - line.from };
}

// Decorations cover the viewport plus a margin, so scrolling within the margin
// reuses them; typing rebuilds a tighter window around what is on screen.
const SCROLL_MARGIN_LINES = 200;
const EDIT_MARGIN_LINES = 40;

export class TreeSitterHighlighter {
  constructor(view, { Parser, language, query }) {
    this.query = query;
    this.parser = new Parser();
    this.parser.setLanguage(language);
    this.view = view;
    this.built = null;
    this.parseTimer = 0;
    this.parseInTurns(view.state.doc);
    // What is on screen first; scrolling further builds the wider window.
    this.decorations = this.build(view, EDIT_MARGIN_LINES);
  }

  /**
   * Parses a document from scratch, in turns short enough not to hold up
   * scrolling and typing. All but very large files finish in the first one.
   */
  parseInTurns(doc) {
    const until = performance.now() + PARSE_TURN_MS;
    let paused = false;
    this.tree = this.parse(doc, null, { progressCallback: () => (paused = performance.now() > until) });
    if (this.tree || !paused) return;
    this.parseTimer = setTimeout(() => {
      this.parseInTurns(doc);
      if (this.tree) this.view.dispatch({ effects: parsed.of(null) });
    });
  }

  parse(doc, oldTree, options) {
    if (doc.length > MAX_TREE_SITTER_DOC) return null;
    // The tree keeps `read` for query predicates, which ask for every name on
    // screen: neighbors come out of the same chunk instead of a new slice each.
    let chunk = "";
    let start = 0;
    const read = (index) => {
      if (index >= doc.length) return null;
      if (index < start || index >= start + chunk.length) {
        start = index;
        chunk = doc.sliceString(index, Math.min(doc.length, index + READ_CHUNK));
      }
      return index === start ? chunk : chunk.slice(index - start);
    };
    try {
      return this.parser.parse(read, oldTree ?? undefined, options);
    } catch {
      return null;
    }
  }

  update(update) {
    if (update.docChanged) {
      const old = this.tree;
      if (old) {
        // One edit spanning every change: [start, oldEnd] in the old document
        // became [start, newEnd] in the new one.
        let start = Infinity;
        let oldEnd = -1;
        update.changes.iterChangedRanges((fromA, toA) => {
          start = Math.min(start, fromA);
          oldEnd = Math.max(oldEnd, toA);
        });
        const newEnd = update.changes.mapPos(oldEnd, 1);
        old.edit({
          startIndex: start,
          oldEndIndex: oldEnd,
          newEndIndex: newEnd,
          startPosition: tree_point(update.startState.doc, start),
          oldEndPosition: tree_point(update.startState.doc, oldEnd),
          newEndPosition: tree_point(update.state.doc, newEnd),
        });
      }
      if (old) {
        this.tree = this.parse(update.state.doc, old);
        old.delete();
      } else {
        clearTimeout(this.parseTimer);
        this.parser.reset();
        this.parseInTurns(update.state.doc);
      }
      this.decorations = this.build(update.view, EDIT_MARGIN_LINES);
    } else if (update.transactions.some((tr) => tr.effects.some((effect) => effect.is(parsed)))) {
      this.decorations = this.build(update.view, EDIT_MARGIN_LINES);
    } else if (update.viewportChanged && !this.covers(update.view)) {
      this.decorations = this.build(update.view, SCROLL_MARGIN_LINES);
    }
  }

  visibleLines(view) {
    const doc = view.state.doc;
    let first = Infinity;
    let last = 0;
    for (const range of view.visibleRanges) {
      first = Math.min(first, doc.lineAt(range.from).number);
      last = Math.max(last, doc.lineAt(range.to).number);
    }
    return first === Infinity ? null : { first, last };
  }

  covers(view) {
    const visible = this.visibleLines(view);
    return Boolean(this.built && visible && visible.first >= this.built.first && visible.last <= this.built.last);
  }

  build(view, margin) {
    const doc = view.state.doc;
    const visible = this.visibleLines(view);
    if (!this.tree || !visible) {
      this.built = null;
      return Decoration.none;
    }
    const first = Math.max(1, visible.first - margin);
    const last = Math.min(doc.lines, visible.last + margin);
    let captures;
    try {
      captures = this.query.captures(this.tree.rootNode, {
        startPosition: { row: first - 1, column: 0 },
        endPosition: { row: last, column: 0 },
      });
    } catch {
      this.built = null;
      return Decoration.none;
    }
    const spans = new Map();
    for (const capture of captures) {
      const mark = mark_for(capture.name);
      if (!mark) continue;
      const from = capture.node.startIndex;
      const to = Math.min(capture.node.endIndex, doc.length);
      if (to <= from) continue;
      spans.set(`${from}:${to}`, { from, to, mark });
    }
    const sorted = [...spans.values()].sort((a, b) => a.from - b.from || b.to - a.to);
    const builder = new RangeSetBuilder();
    for (const span of sorted) builder.add(span.from, span.to, span.mark);
    this.built = { first, last };
    return builder.finish();
  }

  destroy() {
    clearTimeout(this.parseTimer);
    this.tree?.delete();
    this.tree = null;
    this.parser.delete();
  }
}

export function tree_sitter_highlight(grammar) {
  return [
    tree_sitter_theme,
    ViewPlugin.define((view) => new TreeSitterHighlighter(view, grammar), {
      decorations: (plugin) => plugin.decorations,
    }),
  ];
}
