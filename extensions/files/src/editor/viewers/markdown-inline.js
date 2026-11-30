// Inline Markdown (code spans, links, emphasis, allowed inline HTML) as
// sanitized HTML, shared by the preview and Rich mode's rendered blocks.
import { escape_html } from "@/shared/dom";
import { decode_entities, extract_inline_html, restore_inline_html, safe_href } from "./markdown-html.js";

/** An element whose content is trusted, already-escaped inline HTML. */
export function html(tag, markup) {
  const node = document.createElement(tag);
  node.innerHTML = markup;
  return node;
}

export function inline_html(text) {
  return text
    .split(/(`[^`]*`)/g)
    .map((part) => {
      if (part.startsWith("`") && part.endsWith("`")) return `<code>${escape_html(part.slice(1, -1))}</code>`;
      const { text: rest, markup } = extract_inline_html(part);
      let html = escape_html(rest);
      html = html.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_, label, href) => {
        const safe = escape_html(safe_href(decode_entities(href)));
        return `<a href="${safe}">${label}</a>`;
      });
      html = html.replace(/~~([^~]+)~~/g, "<del>$1</del>");
      html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      html = html.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
      return restore_inline_html(html, markup);
    })
    .join("");
}
