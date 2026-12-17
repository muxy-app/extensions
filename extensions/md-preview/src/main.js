import "./style.css";
import { dirname, renderMarkdown, resolveRelative } from "./model.js";

const muxy = window.muxy;
const docEl = document.querySelector("#doc");
let filePath = "";

const message = (e) => String(e?.message || e).split("\n")[0].slice(0, 160);

function showError(text) {
  docEl.className = "md md--error";
  docEl.textContent = text;
}

async function load() {
  if (!filePath) return showError("No file to preview.");
  try {
    const { content } = await muxy.files.read(filePath);
    docEl.className = "md";
    docEl.innerHTML = renderMarkdown(content); // sanitized by DOMPurify in renderMarkdown
    muxy.tabs.setTitle(filePath.split("/").pop());
  } catch (e) {
    showError(`Cannot read ${filePath}: ${message(e)}`);
  }
}

// Relative .md links open in another preview tab; everything else must not navigate this page.
docEl.addEventListener("click", (event) => {
  const a = event.target.closest("a[href]");
  if (!a) return;
  event.preventDefault();
  const href = a.getAttribute("href");
  if (/^[a-z][a-z0-9+.-]*:|^#/i.test(href)) return;
  const target = resolveRelative(dirname(filePath), decodeURIComponent(href.split("#")[0]));
  if (target && /\.(md|markdown)$/i.test(target)) {
    muxy.tabs
      .open({ kind: "extensionWebView", extension: { id: "md-preview", tabType: "preview", data: { filePath: target } } })
      .catch((e) => showError(`Cannot open ${target}: ${message(e)}`));
  }
});

function setData(data) {
  filePath = data?.filePath ?? "";
  load();
}

setData(muxy.data);
muxy.onDataChange(setData);
muxy.events.subscribe("file.changed", (event) => {
  if (event.path === filePath || event.path?.endsWith(`/${filePath}`)) load();
});
