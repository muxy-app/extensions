import { marked } from "marked";
import DOMPurify from "dompurify";

export function markdownHtml(text) {
  return DOMPurify.sanitize(marked.parse(String(text ?? ""), { gfm: true, breaks: true, async: false }));
}
