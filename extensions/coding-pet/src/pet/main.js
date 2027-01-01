import { byUrgency, describe } from "../shared/agents.js";
import { choiceFor } from "../shared/choice.js";
import { SCALES } from "../shared/layout.js";
import { createControls } from "./controls.js";
import { createPlaces } from "./places.js";
import { createPlayer, loadSprite } from "./sprite.js";

const pet = document.getElementById("pet");
const bubble = document.getElementById("bubble");
const label = document.getElementById("label");

const GLYPHS = {
  idle: "",
  working: "",
  waiting: "?",
  sleeping: "z z",
  happy: "\u2665",
};

let currentMood = "idle";
const player = createPlayer(document.getElementById("sprite"), () =>
  pet.classList.contains("petted") ? "petted" : currentMood,
);
let request = 0;
let project = null;
let shownUrl;
const sprites = new Map();

// Shows the pet chosen for the project, or the default cat when none is chosen
// or it cannot be loaded.
async function showChosenPet() {
  const mine = ++request;
  let sprite = null;
  let url = null;
  let failed = false;
  try {
    const [fallback, overrides] = await Promise.all([
      muxy.storage.get("pet"),
      muxy.storage.get("projectPets"),
    ]);
    const chosen = choiceFor(project, fallback, overrides);
    url = chosen?.url ?? null;
    if (url === shownUrl) return;
    if (chosen) {
      // Cache the download itself, so quick updates share it.
      if (!sprites.has(url)) sprites.set(url, loadSprite(chosen));
      sprite = await sprites.get(url);
    }
  } catch (err) {
    failed = true;
    sprites.delete(url);
    console.warn("coding-pet: sprite failed", err);
  }
  if (mine !== request) return;
  shownUrl = failed ? undefined : url;
  pet.classList.toggle("sprite", sprite !== null);
  pet.title = failed ? "Could not load the chosen pet" : "";
  player.play(sprite);
}

function applyMood(mood, glyph = GLYPHS[mood]) {
  if (!GLYPHS.hasOwnProperty(mood)) return;
  currentMood = mood;
  for (const name of Object.keys(GLYPHS)) pet.classList.toggle(`mood-${name}`, name === mood);
  bubble.textContent = glyph;
  bubble.classList.toggle("show", glyph !== "");
}

function petted() {
  if (pet.classList.contains("petted")) return;
  pet.classList.add("petted");
  setTimeout(() => pet.classList.remove("petted"), 1400);
}

function start() {
  const copy = muxy.panel.instanceID !== null;
  const places = createPlaces();
  let state = { mood: "idle", quiet: false, show: "one", scale: 1, agents: [] };
  let mine = null;
  let tucked = false;
  let shown = 0;

  const set = (key, value) => muxy.events.emit("extension.pet.set", { key, value });
  const mark = (on) => (on ? "Current" : "");
  // A second list, opened once the first has closed.
  const ask = (items, onSelect) =>
    setTimeout(() => muxy.modal.open({ placeholder: "Coding Pet", items, onSelect }), 0);

  const controls = createControls({
    copy,
    onUntuck: () => {
      tucked = false;
      muxy.storage.set("tucked", false);
    },
    onClick: () => {
      if (mine?.status === "waiting") {
        muxy.agents.focus(mine.paneID).catch((err) => console.warn("coding-pet: focus failed", err));
      } else {
        petted();
      }
    },
    menuItems: () => [
      { id: "choose", title: "Choose pet…", subtitle: "For all projects or only this one" },
      { id: "size", title: "Size…" },
      { id: "show", title: "Show…", subtitle: "All agents or only the current project" },
      { id: "quiet", title: state.quiet ? "Turn off Do not disturb" : "Do not disturb" },
      ...(copy
        ? []
        : [{ id: "tuck", title: tucked ? "Untuck from the edge" : "Tuck at the edge", subtitle: "Comes out while an agent needs you" }]),
      { id: "hide", title: "Hide pet", subtitle: "Show it again with Coding Pet: Show / Hide Pet" },
    ],
    onMenu: (id) => {
      if (id === "choose") muxy.panels.open("picker");
      if (id === "quiet") set("quiet", !state.quiet);
      if (id === "hide") muxy.panels.close("pet");
      if (id === "size") {
        ask(
          SCALES.map((s) => ({ id: String(s.value), title: s.title, subtitle: mark(s.value === state.scale) })),
          (item) => item && set("scale", Number(item.id)),
        );
      }
      if (id === "show") {
        ask(
          [
            { id: "one", title: "One pet for all projects" },
            { id: "all", title: "One pet per busy worktree" },
            { id: "current", title: "One pet, current project only" },
          ].map((item) => ({ ...item, subtitle: mark(item.id === state.show) })),
          (item) => item && set("show", item.id),
        );
      }
      if (id === "tuck") {
        tucked = !tucked;
        muxy.storage.set("tucked", tucked);
        controls.layout({ tucked });
      }
    },
  });

  async function show() {
    const turn = ++shown;
    const agents = byUrgency(state.agents);
    mine = copy ? (agents.find((a) => a.worktreeID === muxy.data?.worktreeID) ?? null) : (agents[0] ?? null);

    if (state.quiet) applyMood("sleeping", "z");
    else if (copy) applyMood(mine?.status === "done" ? "happy" : (mine?.status ?? "idle"));
    else applyMood(state.mood);

    const speaks = !state.quiet && mine && (copy || state.show === "all" || mine.status !== "working");
    // The pet stands for the agent it talks about, else the project on screen.
    project = (copy || speaks ? mine?.projectID : null) ?? state.currentProject ?? null;
    showChosenPet();
    let text = null;
    if (speaks) text = describe(mine, await places.nameOf(mine));
    if (turn !== shown) return;
    label.classList.toggle("show", text !== null);
    label.firstElementChild.textContent = text?.title ?? "";
    label.lastElementChild.textContent = text?.place ?? "";
    controls.layout({ label: text !== null, urgent: !state.quiet && mine?.status === "waiting", tucked, scale: state.scale });
  }

  muxy.events.subscribe("extension.pet.state", (snap) => {
    state = snap;
    show();
  });
  muxy.events.subscribe("extension.pet.changed", () => {
    shownUrl = undefined;
    showChosenPet();
  });
  muxy.panel.trackHitElements("#pet, #label.show");
  Promise.all([copy ? false : muxy.storage.get("tucked"), muxy.storage.get("scale")])
    .then(([value, scale]) => {
      tucked = value === true;
      return controls.restore(Number(scale) || 1);
    })
    .then(async () => {
      const active = (await muxy.projects.list()).find((p) => p.isActive);
      if (active && !copy) await muxy.events.emit("extension.pet.project", { projectID: active.id });
      await muxy.events.emit("extension.pet.hello", {});
    })
    .catch((err) => console.warn("coding-pet: start failed", err));
}

if (typeof muxy !== "undefined" && muxy) {
  start();
} else {
  const mood = new URLSearchParams(location.search).get("mood");
  applyMood(mood || "idle");
  pet.addEventListener("click", petted);
}
