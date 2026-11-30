import { autocompletion, completionKeymap } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import { Prec, Text } from "@codemirror/state";
import { keymap, showTooltip } from "@codemirror/view";
import { h } from "@/shared/dom";

// Insert ordinary Markdown. Offsets are in the editor's LF-based document,
// including when the file on disk uses CRLF.
const blocks = [
  ["Heading 1", "# "],
  ["Heading 2", "## "],
  ["Heading 3", "### "],
  ["Bulleted list", "- "],
  ["Numbered list", "1. "],
  ["Task list", "- [ ] "],
  ["Quote", "> "],
  ["Code block", "```\n\n```", 4],
  ["Divider", "***\n"],
  ["Table", "| Column 1 | Column 2 |\n| --- | --- |\n|   |   |", 2, 10],
];

const blockOptions = blocks.map(([label, template, anchor = template.length, head = anchor]) => ({
  label,
  apply(view, _option, from, to) {
    const slash = from - 1;
    if (view.state.sliceDoc(slash, from) !== "/") return;
    const line = view.state.doc.lineAt(slash);
    const indent = line.text.slice(0, slash - line.from);
    const lines = template.split("\n").map((text, i) => i ? indent + text : text);
    const position = (offset) => slash + offset + indent.length * (template.slice(0, offset).split("\n").length - 1);
    view.dispatch({
      changes: { from: slash, to, insert: Text.of(lines) },
      selection: { anchor: position(anchor), head: position(head) },
      userEvent: "input.complete", scrollIntoView: true,
    });
  },
}));

export function in_literal_block(state, pos) {
  for (let node = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
    if (["Frontmatter", "FencedCode", "CodeBlock", "HTMLBlock"].includes(node.name)) return true;
  }
  return false;
}

export function slash_blocks({ state, pos }) {
  const line = state.doc.lineAt(pos);
  const match = /^( {0,3})\/[\w -]*$/.exec(line.text);
  if (!match || pos !== line.to || state.selection.ranges.length !== 1 || in_literal_block(state, pos)) return null;
  return { from: line.from + match[1].length + 1, options: blockOptions, validFor: /^[\w -]*$/ };
}

const formats = [
  { label: "Bold", glyph: "B", node: "StrongEmphasis", mark: "**", key: "Mod-b" },
  { label: "Italic", glyph: "I", node: "Emphasis", mark: "*", key: "Mod-i" },
  { label: "Strikethrough", glyph: "S", node: "Strikethrough", mark: "~~", key: "Mod-Shift-x" },
  { label: "Inline code", glyph: "</>", node: "InlineCode", mark: "`" },
  { label: "Link", glyph: "Link", node: "Link" },
];

function inline_range(state) {
  const range = state.selection.main;
  if (state.selection.ranges.length !== 1 || range.to > state.doc.lineAt(range.from).to || in_literal_block(state, range.from)) return null;
  return range;
}

function format_text(view, format) {
  const { state } = view;
  const range = inline_range(state);
  if (!range) return false;
  let { from, to } = range;
  if (format.mark) {
    // Use the parsed delimiters so toggling also understands __bold__, *italic*,
    // and code spans delimited by more than one backtick.
    for (let node = syntaxTree(state).resolveInner(from, 1); node; node = node.parent) {
      if (node.name !== format.node || node.to < to) continue;
      const first = node.firstChild;
      const last = node.lastChild;
      if (!first || !last || first.to > last.from) break;
      const content = state.sliceDoc(first.to, last.from);
      const padded = format.node === "InlineCode" && content.startsWith(" ") && content.endsWith(" ") && content.trim() !== "";
      view.dispatch({
        changes: [
          { from: first.from, to: first.to + (padded ? 1 : 0) },
          { from: last.from - (padded ? 1 : 0), to: last.to },
        ],
        userEvent: "input.format",
      });
      return true;
    }
  }
  let text = state.sliceDoc(from, to);
  // Delimiters next to whitespace do not produce emphasis in Markdown.
  if (format.mark && format.node !== "InlineCode" && text.length) {
    if (!text.trim()) return false;
    from += text.length - text.trimStart().length;
    to -= text.length - text.trimEnd().length;
    text = text.trim();
  }
  let open = format.mark;
  let close = format.mark;
  if (format.node === "InlineCode") {
    const runs = text.match(/`+/g) || [];
    const fence = "`".repeat(1 + runs.reduce((max, run) => Math.max(max, run.length), 0));
    const pad = /^`|`$/.test(text) || (text.startsWith(" ") && text.endsWith(" ") && text.trim() !== "") ? " " : "";
    open = fence + pad;
    close = pad + fence;
  }
  if (format.node === "Link") {
    const label = text || "link";
    const url = from + label.length + 3;
    view.dispatch({
      changes: { from, to, insert: "[" + label + "](url)" },
      selection: { anchor: url, head: url + 3 }, userEvent: "input.format",
    });
  } else {
    view.dispatch({
      changes: { from, to, insert: open + text + close },
      selection: range.anchor <= range.head
        ? { anchor: from + open.length, head: to + open.length }
        : { anchor: to + open.length, head: from + open.length },
      userEvent: "input.format",
    });
  }
  return true;
}

function selection_tools(view) {
  const dom = h("div", { class: "rich-format-tools", role: "toolbar", "aria-label": "Text formatting" });
  for (const format of formats) {
    dom.append(h("button", {
      class: "rich-format-" + format.node, type: "button", title: format.label, "aria-label": format.label,
      onMousedown: (event) => event.preventDefault(),
      onClick: () => {
        format_text(view, format);
        view.focus();
      },
    }, format.glyph));
  }
  return { dom };
}

export const rich_commands = [
  autocompletion({ override: [slash_blocks], icons: false, defaultKeymap: false, activateOnTypingDelay: 0, interactionDelay: 0 }),
  Prec.highest(keymap.of(completionKeymap)),
  keymap.of(formats.filter((format) => format.key).map((format) => ({
    key: format.key, run: (view) => format_text(view, format),
  }))),
  showTooltip.compute(["selection", "doc"], (state) => {
    const range = inline_range(state);
    return range && !range.empty ? { pos: range.from, end: range.to, above: true, create: selection_tools } : null;
  }),
];
