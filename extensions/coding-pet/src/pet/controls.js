// Dragging, throwing, tucking and the right-click menu. Muxy's drag regions
// swallow every mouse button, so the page moves its own panel instead.
import { baseOf, boxOf, frameFor, pulledOut, sideFor } from "../shared/layout.js";
import { kick, step, throwVelocity } from "../shared/physics.js";

const DRAG_THRESHOLD = 4;
const STEP_MS = 16;
const UNPEEK_MS = 600;
// A click-through panel may never report the pointer leaving.
const PEEK_IDLE_MS = 4000;

export function createControls({ copy, onClick, onUntuck, menuItems, onMenu }) {
  const page = document.documentElement;
  const view = { label: false, urgent: false, tucked: false, scale: 1 };
  // The box size of the frame on screen, which lags behind a scale change.
  let size = boxOf(1);
  let peeking = false;
  let drag = null;
  let flight = null;
  let timer = 0;
  let unpeek = 0;
  let queue = Promise.resolve();

  // Frame changes run one at a time, so a slow one cannot undo a newer one.
  function enqueue(task) {
    queue = queue.then(task).catch((err) => console.warn("coding-pet: move failed", err));
    return queue;
  }

  async function arrange(base) {
    const { frame, bounds } = await muxy.panel.get();
    const next = boxOf(view.scale);
    const old = baseOf(frame, bounds, size);
    // A new size keeps the pet standing on the same spot.
    const at = base ?? { x: old.x, y: old.y + size - next };
    if (next !== size && !base) save(at);
    size = next;
    const hidden = view.tucked && !peeking && !view.urgent;
    const side = hidden ? sideFor(at, bounds, size) : null;
    page.style.setProperty("--s", view.scale);
    page.classList.toggle("tucked-left", side === "left");
    page.classList.toggle("tucked-right", side === "right");
    await muxy.panel.setFrame(frameFor(at, bounds, { label: view.label, side, scale: view.scale }));
  }

  function layout(changes = {}) {
    Object.assign(view, changes);
    if (!drag && !flight) enqueue(() => arrange());
  }

  function save(base) {
    if (!copy) muxy.storage.set("position", base);
  }

  function fly(max) {
    let last = performance.now();
    const tick = async () => {
      if (!flight || flight.paused) return;
      const now = performance.now();
      const next = step(flight.body, Math.min((now - last) / 1000, 0.05), max);
      last = now;
      flight.body = next;
      await muxy.panel.setFrame({ x: next.x, y: next.y, width: size, height: size });
      if (!flight || flight.paused) return;
      if (next.resting) {
        flight = null;
        save({ x: next.x, y: next.y });
        layout();
      } else {
        timer = setTimeout(tick, STEP_MS);
      }
    };
    clearTimeout(timer);
    timer = setTimeout(tick, STEP_MS);
  }

  async function launch(position, velocity) {
    const { bounds } = await muxy.panel.get();
    const max = { x: bounds.width - size, y: bounds.height - size };
    flight = { body: { ...position, ...velocity }, max, paused: false };
    fly(max);
  }

  window.addEventListener("pointerdown", async (event) => {
    if (event.button !== 0 || event.ctrlKey) return;
    // Catch a flying pet: it waits to see whether this is a click or a drag.
    if (flight) flight.paused = true;
    const start = {
      x: event.screenX,
      y: event.screenY,
      offset: (event.clientX - window.innerWidth / 2) / (window.innerWidth / 2),
      moved: false,
      base: null,
      samples: [],
    };
    drag = start;
    await queue;
    const { frame, bounds } = await muxy.panel.get();
    start.base = baseOf(frame, bounds, size);
    start.bounds = bounds;
  });

  window.addEventListener("pointermove", (event) => {
    if (!drag?.base) return;
    const dx = event.screenX - drag.x;
    const dy = event.screenY - drag.y;
    drag.moved ||= Math.hypot(dx, dy) > DRAG_THRESHOLD;
    if (!drag.moved) return;
    drag.samples.push({ t: performance.now(), x: event.screenX, y: event.screenY });
    if (drag.samples.length > 20) drag.samples.shift();
    drag.position = { x: drag.base.x + dx, y: drag.base.y + dy };
    const position = drag.position;
    page.classList.remove("tucked-left", "tucked-right");
    enqueue(() => muxy.panel.setFrame({ ...position, width: size, height: size }));
  });

  window.addEventListener("pointerup", async (event) => {
    const done = drag;
    drag = null;
    if (!done) return;
    if (!done.moved) {
      if (flight) {
        flight.body = kick(flight.body, done.offset);
        flight.paused = false;
        fly(flight.max);
      } else {
        // A first click on a tucked pet only brings it out.
        if (view.tucked && !peeking && !view.urgent) peek();
        else onClick();
      }
      return;
    }
    flight = null;
    if (!done.position) return;
    await queue;
    if (view.tucked && (event.shiftKey || pulledOut(done.position.x, done.bounds, size))) {
      view.tucked = false;
      peeking = false;
      onUntuck();
    }
    if (event.shiftKey) {
      await launch(done.position, throwVelocity(done.samples, performance.now()));
    } else {
      save(done.position);
      layout();
    }
  });

  window.addEventListener("pointercancel", () => {
    drag = null;
    flight = null;
    layout();
  });

  window.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    drag = null;
    muxy.modal.open({
      placeholder: "Coding Pet",
      items: menuItems(),
      onSelect: (item) => item && onMenu(item.id),
    });
  });

  function collapseAfter(delay) {
    clearTimeout(unpeek);
    unpeek = setTimeout(() => {
      if (!peeking) return;
      if (drag) return collapseAfter(delay);
      peeking = false;
      layout();
    }, delay);
  }

  function peek() {
    if (!view.tucked) return;
    collapseAfter(PEEK_IDLE_MS);
    if (peeking) return;
    peeking = true;
    layout();
  }

  page.addEventListener("mouseenter", peek);
  page.addEventListener("mousemove", () => peeking && collapseAfter(PEEK_IDLE_MS));
  page.addEventListener("mouseleave", () => peeking && collapseAfter(UNPEEK_MS));

  return {
    layout,
    // Puts the main pet back where the user left it.
    async restore(scale) {
      view.scale = scale;
      const position = copy ? null : await muxy.storage.get("position");
      // A saved spot is the corner of a box that already has this size.
      if (position) size = boxOf(scale);
      await enqueue(() => arrange(position ?? undefined));
    },
  };
}
