import { marked } from "marked";
import DOMPurify from "dompurify";

export function dirname(path) {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

// Joins a project-relative base dir and a relative ref. Returns null when it escapes the project.
export function resolveRelative(baseDir, ref) {
  const out = baseDir ? baseDir.split("/") : [];
  for (const part of ref.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join("/");
}

// `sanitize` is injectable so tests can run without a browser DOM.
export function renderMarkdown(source, sanitize = (h) => DOMPurify.sanitize(h)) {
  return sanitize(marked.parse(source, { gfm: true, async: false }));
}
