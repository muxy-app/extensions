import { applyStatus, byUrgency, copiesFor, dropFinished } from "./shared/agents.js";
import { boxOf } from "./shared/layout.js";
import { baseMoodFromStatuses, resolveMood } from "./shared/mood.js";

const SLEEP_AFTER_MS = 5 * 60 * 1000;
const CELEBRATE_MS = 8 * 1000;
const TICK_MS = 1000;
const HOME = { x: 80, y: 480 };

const agents = new Map();
let lastActivityAt = Date.now();
let celebrateUntil = 0;
let lastSent = "";
// "one" pet for everything, one per busy worktree ("all"), or only the project
// on screen ("current").
const SHOW = ["one", "all", "current"];
let quiet = false;
let show = "one";
let scale = 1;
let currentProject = null;

const relevant = (projectID) => show !== "current" || !currentProject || projectID === currentProject;
const visibleAgents = () => [...agents.values()].filter((a) => relevant(a.projectID));

function attempt(what, action) {
  try {
    return action();
  } catch (err) {
    console.warn(`coding-pet: ${what} failed`, err);
    return null;
  }
}

function snapshot() {
  const now = Date.now();
  dropFinished(agents, now);
  const list = byUrgency(visibleAgents());
  const mood = resolveMood({
    base: baseMoodFromStatuses(list.map((a) => a.status)),
    now,
    lastActivityAt,
    sleepAfterMs: SLEEP_AFTER_MS,
    celebrateUntil,
  });
  return { mood, quiet, show, scale, currentProject, agents: list };
}

const copyName = (copy) => copy.instance ?? null;

// Opens and closes the extra pets so there is one per other busy worktree while
// the main pet is on screen.
function reconcileCopies() {
  attempt("copies", () => {
    const open = muxy.panels.list().filter((p) => p.panelID === "pet");
    const shown = open.some((p) => copyName(p) === null);
    const wanted = shown && show === "all" && !quiet ? copiesFor(agents.values()) : [];
    const ids = new Set(wanted.map((a) => a.worktreeID));
    for (const panel of open) {
      const name = copyName(panel);
      if (name !== null && !ids.has(name)) muxy.panels.close("pet", name);
    }
    const home = muxy.storage.get("position") ?? HOME;
    const direction = home.x > 600 ? -1 : 1;
    const taken = new Set(open.map(copyName));
    wanted.forEach((agent, index) => {
      if (taken.has(agent.worktreeID)) return;
      muxy.panels.open("pet", { worktreeID: agent.worktreeID }, {
        instance: agent.worktreeID,
        frame: { x: home.x + direction * (index + 1) * boxOf(scale), y: home.y },
      });
    });
  });
}

function push(force = false) {
  const snap = snapshot();
  const key = JSON.stringify(snap);
  if (!force && key === lastSent) return;
  lastSent = key;
  reconcileCopies();
  attempt("emit", () => muxy.events.emit("extension.pet.state", snap));
}

function update(payload) {
  const now = Date.now();
  if (applyStatus(agents, payload, now)) celebrateUntil = now + CELEBRATE_MS;
  lastActivityAt = now;
}

muxy.events.subscribe("agent.status", (payload) => {
  update(payload);
  push();
});

muxy.events.subscribe("notification.posted", ({ projectID }) => {
  if (!relevant(projectID)) return;
  celebrateUntil = Date.now() + CELEBRATE_MS;
  lastActivityAt = Date.now();
  push();
});

// A page's message only reaches the background, so pass the picker's choice on
// to the pet page.
muxy.events.subscribe("extension.pet.choose", () => {
  muxy.events.emit("extension.pet.changed", {});
});

muxy.events.subscribe("extension.pet.hello", () => {
  push(true);
});

const SETTINGS = {
  quiet: (value) => (quiet = value === true),
  show: (value) => (show = SHOW.includes(value) ? value : "one"),
  scale: (value) => (scale = Number(value) || 1),
};

muxy.events.subscribe("extension.pet.set", ({ key, value }) => {
  if (!Object.hasOwn(SETTINGS, key)) return;
  SETTINGS[key](value);
  attempt("storage", () => muxy.storage.set(key, value));
  push(true);
});

function switchProject({ projectID }) {
  if (!projectID || projectID === currentProject) return;
  currentProject = projectID;
  push();
}

muxy.events.subscribe("project.switched", switchProject);
// The page reports the project at start, which no event does.
muxy.events.subscribe("extension.pet.project", switchProject);

for (const event of ["panel.opened", "panel.closed"]) {
  muxy.events.subscribe(event, (panel) => {
    if (panel.panelID === "pet" && !panel.instance) reconcileCopies();
  });
}

attempt("storage", () => {
  SETTINGS.quiet(muxy.storage.get("quiet"));
  SETTINGS.show(muxy.storage.get("show") ?? (muxy.storage.get("multi") ? "all" : "one"));
  SETTINGS.scale(muxy.storage.get("scale"));
});
attempt("agents", () => {
  for (const agent of muxy.agents.list()) {
    if (agent.status !== "idle") update(agent);
  }
});
setInterval(() => push(), TICK_MS);
push(true);
