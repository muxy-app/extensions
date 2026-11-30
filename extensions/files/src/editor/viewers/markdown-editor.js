import { isolateHistory } from "@codemirror/commands";
import { Text } from "@codemirror/state";
import { CodeEditor } from "../code/code-editor";
import { MarkdownView } from "./markdown-view";
import { rich_markdown } from "./rich-markdown";

// Rich and Edit share one CodeMirror document. Keep it alive behind Preview
// so returning to the editor also restores the selection and undo history.
export class MarkdownEditor {
  constructor({ parent, filePath, value, isDark, config, mode, initialPosition, showToc, onChange, onSave, onToggleTask }) {
    this.parent = parent;
    this.filePath = filePath;
    this.source = value;
    this.isDark = isDark;
    this.config = config;
    this.showToc = showToc;
    this.onChange = onChange;
    this.onSave = onSave;
    this.onToggleTask = onToggleTask;
    this.setMode(mode, initialPosition);
  }

  setMode(mode, position = null) {
    if (mode === this.mode) return this.gotoPosition(position);
    this.mode = mode;
    this.preview?.destroy();
    this.preview = null;
    if (mode === "preview") {
      if (this.code) this.code.container.hidden = true;
      this.preview = new MarkdownView({
        source: this.getValue(),
        fontSize: this.config.fontSize,
        isDark: this.isDark,
        filePath: this.filePath,
        width: this.config.previewWidth,
        showToc: this.showToc,
        onToggleTask: (next) => {
          if (this.code) this.code.replaceContent(next, { userEdit: true });
          else this.source = next;
          this.onToggleTask?.(next);
        },
      });
      this.parent.append(this.preview.element);
      return;
    }
    const presentation = mode === "rich" ? rich_markdown : null;
    if (this.code) {
      this.code.container.hidden = false;
      this.code.setPresentation(presentation);
      this.code.gotoPosition(position);
      this.code.view.requestMeasure();
    } else {
      this.code = new CodeEditor({
        parent: this.parent, filePath: this.filePath, value: this.source,
        isDark: this.isDark, config: this.config, initialPosition: position,
        onChange: this.onChange, onSave: this.onSave, presentation,
      });
      this.source = null;
    }
  }

  snapshot() {
    return this.code ? this.code.snapshot() : this.source;
  }

  matches(snapshot) {
    return this.code ? this.code.matches(snapshot) : snapshot === this.source;
  }

  textOf(snapshot) {
    return this.code ? this.code.textOf(snapshot) : String(snapshot);
  }

  snapshotOf(text) {
    return this.code ? this.code.snapshotOf(text) : text;
  }

  getValue() {
    return this.code ? this.code.getValue() : this.source;
  }

  replaceContent(text, options) {
    if (this.code) this.code.replaceContent(text, options);
    else {
      this.source = text;
      if (options?.userEdit) this.onChange?.(false);
    }
    this.preview?.update(text, this.config.fontSize, this.isDark);
  }

  async format(isCurrent = () => true) {
    const code = this.code;
    if (!code) return;
    const { doc, selection } = code.view.state;
    const filePath = this.filePath;
    const { format_markdown } = await import("./markdown-format");
    const { formatted, cursorOffset } = await format_markdown(doc.toString(), {
      filePath,
      tabSize: this.config.tabSize,
      cursorOffset: selection.main.head,
      printWidth: this.config.markdownLineWidth,
    });
    // Loading the formatter can yield to typing, navigation, or a disk reload.
    // Never apply an old result over a newer buffer or cursor position.
    if (!isCurrent() || this.code !== code || this.filePath !== filePath || !code.view.state.doc.eq(doc) || !code.view.state.selection.eq(selection)) return;
    const next = Text.of(formatted.split("\n"));
    if (doc.eq(next)) return;
    code.view.dispatch({
      changes: { from: 0, to: doc.length, insert: next },
      selection: { anchor: Math.max(0, Math.min(cursorOffset, next.length)) },
      annotations: isolateHistory.of("full"),
      userEvent: "input.format",
    });
  }

  focus() {
    if (!this.preview) this.code?.focus();
  }

  setShowToc(showToc) {
    this.showToc = showToc;
    this.preview?.setShowToc(showToc);
  }

  openSearch() {
    this.code?.openSearch();
  }

  openReplace() {
    this.code?.openReplace();
  }

  gotoPosition(position) {
    this.code?.gotoPosition(position);
  }

  setFilePath(filePath) {
    this.filePath = filePath;
    this.code?.setFilePath(filePath);
    if (this.preview) this.preview.filePath = filePath;
  }

  refreshGitBaseline() {
    this.code?.refreshGitBaseline();
  }

  updateConfig(config, isDark) {
    const restyle = config.fontSize !== this.config.fontSize || isDark !== this.isDark;
    this.config = config;
    this.isDark = isDark;
    this.code?.updateConfig(config, isDark);
    this.preview?.setWidth(config.previewWidth);
    if (restyle && this.preview) this.preview.update(this.getValue(), config.fontSize, isDark);
  }

  destroy() {
    this.code?.destroy();
    this.preview?.destroy();
    this.code = null;
    this.preview = null;
  }
}
