import { syntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { yamlFrontmatter } from "@codemirror/lang-yaml";
import { languages } from "@codemirror/language-data";
import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import { h } from "@/shared/dom";
import { rendered_blocks } from "./rich-blocks.js";
import { muxy_highlight_style } from "../code/syntax-theme.js";
import { in_literal_block, rich_commands } from "./rich-markdown-commands.js";

class TaskBox extends WidgetType {
  constructor(checked) {
    super();
    this.checked = checked;
  }

  eq(other) { return this.checked === other.checked; }

  toDOM(view) {
    const box = h("input", { type: "checkbox", class: "rich-task", checked: this.checked, "aria-label": "Task complete" });
    box.addEventListener("mousedown", (event) => event.preventDefault());
    box.addEventListener("change", () => {
      const pos = view.posAtDOM(box);
      if (!/^\[[ xX]\]$/.test(view.state.sliceDoc(pos, pos + 3))) return;
      view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: box.checked ? "x" : " " }, userEvent: "input.task" });
    });
    return box;
  }
}

class Marker extends WidgetType {
  constructor(className, text) {
    super();
    this.className = className;
    this.text = text;
  }
  toDOM() {
    return h("span", { class: this.className, "aria-hidden": "true" }, this.text);
  }
}

const bullet = new Marker("rich-bullet", "•");
const divider = new Marker("rich-divider", "");
const hint = new Marker("rich-hint", "Type / to insert a block");
const inlineClasses = {
  StrongEmphasis: "rich-strong", Emphasis: "rich-em", Strikethrough: "rich-strike", InlineCode: "rich-inline-code",
};
const literalClasses = {
  FencedCode: "rich-code-line", CodeBlock: "rich-code-line", Frontmatter: "rich-metadata", HTMLBlock: "rich-code-line",
};

// Decorate the visible portion of the parsed Markdown. Nothing goes through
// an HTML-to-Markdown conversion, even for syntax we display as plain text.
function decorations(view) {
  const { state } = view;
  const { doc, selection } = state;
  const tree = syntaxTree(state);
  const ranges = [];
  const mark = (from, to, className) => {
    if (from < to) ranges.push(Decoration.mark({ class: className }).range(from, to));
  };
  const lineStyle = (pos, className, attrs = {}) => {
    ranges.push(Decoration.line({ attributes: { class: className, ...attrs } }).range(doc.lineAt(pos).from));
  };
  const editing = (from, to) => view.hasFocus && selection.ranges.some((r) =>
    r.empty ? r.head > from && r.head <= to : r.from < to && r.to > from);
  const replace = (from, to, widget) => {
    // Leave the delimiters accessible to a caret moving through them.
    if (from >= to || doc.lineAt(from).to < to || editing(from, to)) return;
    ranges.push(Decoration.replace({ widget }).range(from, to));
  };
  const throughSpace = (pos) => pos + (state.sliceDoc(pos, pos + 1) === " " ? 1 : 0);

  for (const visible of view.visibleRanges) {
    tree.iterate({ ...visible, enter(ref) {
      const { name, from, to } = ref;
      if (literalClasses[name] || name === "Table") {
        const first = doc.lineAt(Math.max(from, visible.from)).number;
        const last = doc.lineAt(Math.min(Math.max(from, to - 1), visible.to)).number;
        for (let n = first; n <= last; n++) lineStyle(doc.line(n).from, literalClasses[name] || "rich-table-line");
        if (name !== "Table") return false;
      }
      const heading = /^(ATX|Setext)Heading([1-6])$/.exec(name);
      if (heading) {
        lineStyle(from, "rich-heading rich-h" + heading[2], { role: "heading", "aria-level": heading[2] });
      } else if (inlineClasses[name]) {
        mark(from, to, inlineClasses[name]);
      } else if (name === "HeaderMark" || name === "QuoteMark") {
        if (name === "QuoteMark") lineStyle(from, "rich-quote");
        replace(from, throughSpace(to));
      } else if (name === "EmphasisMark" || name === "StrikethroughMark" || name === "CodeMark") {
        replace(from, to);
      } else if (name === "ListMark") {
        const next = ref.node.nextSibling;
        if (next?.name === "Task") replace(from, next.from);
        else if (/^[-*+]$/.test(state.sliceDoc(from, to))) replace(from, to, bullet);
        else mark(from, to, "rich-list-number");
      } else if (name === "TaskMarker") {
        replace(from, to, new TaskBox(state.sliceDoc(from + 1, to - 1).toLowerCase() === "x"));
      } else if (name === "HorizontalRule") {
        replace(from, to, divider);
      } else if (name === "Link") {
        const [open, endLabel] = ref.node.getChildren("LinkMark");
        if (open && endLabel) {
          mark(open.to, endLabel.from, "rich-link");
          if (!editing(from, to)) {
            replace(open.from, open.to);
            replace(endLabel.from, to);
          }
        }
      } else if (name === "Image" || name === "HTMLTag") {
        return false;
      }
    } });
  }
  const { main } = selection;
  if (main.empty && selection.ranges.length === 1 && (view.hasFocus || !doc.length) && !doc.lineAt(main.head).length && !in_literal_block(state, main.head)) {
    ranges.push(Decoration.widget({ widget: hint, side: 1 }).range(main.head));
  }
  return Decoration.set(ranges, true);
}

const liveMarkup = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = decorations(view); }
  update(update) {
    if (update.docChanged || update.selectionSet || update.viewportChanged || update.focusChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = decorations(update.view);
    }
  }
}, { decorations: (plugin) => plugin.decorations });

const language = yamlFrontmatter({ content: markdown({ base: markdownLanguage, codeLanguages: languages, completeHTMLTags: false }) });
const highlighting = muxy_highlight_style();

export function rich_markdown(config, isDark = false, filePath = null) {
  return [
    language, highlighting, liveMarkup, rendered_blocks(isDark, filePath), rich_commands, EditorView.lineWrapping,
    EditorView.editorAttributes.of({ class: "md-rich", "data-width": config.previewWidth }),
    EditorView.contentAttributes.of({ "aria-label": "Rich Markdown editor", spellcheck: "true", translate: "no" }),
  ];
}
