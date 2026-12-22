import { h } from "@/shared/dom";
import { openUrl } from "@/shared/actions";

let toHtml = null;

export async function loadMarkdown() {
  toHtml ??= (await import("@/shared/markdown-html")).markdownHtml;
}

export function markdown(text) {
  const node = h("div", { class: "markdown" });
  const paint = () => {
    node.innerHTML = toHtml(text);
  };
  if (toHtml) paint();
  else void loadMarkdown().then(paint);
  node.addEventListener("click", (event) => {
    const link = event.target.closest?.("a[href]");
    if (!link) return;
    event.preventDefault();
    openUrl(link.href);
  });
  return node;
}
