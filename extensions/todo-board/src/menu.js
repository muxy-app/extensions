// A small popup menu: `items` are `{ label, action, checked, danger }`, or null
// for a separator. One is open at a time.

import { h } from "./dom.js";

let close_open = null;

export const menu_is_open = () => close_open !== null;
export const close_menu = () => close_open?.();

export function open_menu(x, y, items) {
  close_menu();
  const before = document.activeElement;
  const node = h(
    "div",
    { class: "menu", role: "menu" },
    items.map((item) =>
      item
        ? h(
            "button",
            {
              class: item.danger ? "menu-item is-danger" : "menu-item",
              type: "button",
              role: item.checked === undefined ? "menuitem" : "menuitemcheckbox",
              "aria-checked": item.checked === undefined ? null : String(item.checked),
              onclick: () => {
                close();
                item.action();
              },
            },
            h("span", { class: "menu-check" }, item.checked ? "✓" : ""),
            item.label,
          )
        : h("div", { class: "menu-line", role: "separator" }),
    ),
  );
  const outside = (event) => {
    if (!node.contains(event.target)) close();
  };
  const keys = (event) => {
    event.stopPropagation();
    const buttons = [...node.querySelectorAll("button")];
    const at = buttons.indexOf(document.activeElement);
    if (event.key === "Escape" || event.key === "Tab") close();
    else if (event.key === "ArrowDown") buttons[(at + 1) % buttons.length].focus();
    else if (event.key === "ArrowUp") buttons[(at <= 0 ? buttons.length : at) - 1].focus();
    else return;
    event.preventDefault();
  };
  function close() {
    close_open = null;
    node.remove();
    document.removeEventListener("pointerdown", outside, true);
    before?.focus?.({ preventScroll: true });
  }
  close_open = close;
  document.body.append(node);
  node.style.left = `${Math.max(4, Math.min(x, window.innerWidth - node.offsetWidth - 4))}px`;
  node.style.top = `${Math.max(4, Math.min(y, window.innerHeight - node.offsetHeight - 4))}px`;
  node.addEventListener("keydown", keys);
  document.addEventListener("pointerdown", outside, true);
  node.querySelector("button")?.focus();
}
