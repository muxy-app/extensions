import { choiceFor } from "../shared/choice.js";
import { createPlayer, loadSprite } from "../pet/sprite.js";
import { MANIFEST_URL, parseManifest, searchPets } from "../shared/petdex.js";

const search = document.getElementById("search");
const list = document.getElementById("list");
const status = document.getElementById("status");
const fallback = document.getElementById("default");

const preview = document.getElementById("preview");
const previewName = document.getElementById("preview-name");

const MOODS = ["idle", "working", "waiting", "happy"];
let mood = 0;
const player = createPlayer(document.getElementById("sprite"), () => MOODS[mood]);
setInterval(() => (mood = (mood + 1) % MOODS.length), 2000);

const PAGE = 100;
let limit = PAGE;
let pets = [];
let chosen = null;
let fallbackPet = null;
let overrides = {};
let project = null;
const scope = document.getElementById("scope");
const inherit = document.getElementById("inherit");

const projectScope = () => scope.value === "project";

// The pet in effect for the scope being edited.
function refresh() {
  chosen = projectScope() ? choiceFor(project.id, fallbackPet, overrides) : fallbackPet;
  inherit.hidden = !projectScope() || !Object.hasOwn(overrides, project.id);
  render();
  showPreview();
}
let request = 0;

const more = document.createElement("button");
more.type = "button";
more.textContent = "Show more";
more.addEventListener("click", () => {
  limit += PAGE;
  render();
});
const moreItem = document.createElement("li");
moreItem.append(more);

async function showPreview() {
  const mine = ++request;
  const pet = chosen;
  player.play(null);
  preview.className = "";
  previewName.textContent = pet ? `Loading ${pet.name}…` : "Default cat";
  if (!pet) return;
  try {
    const sprite = await loadSprite(pet);
    if (mine !== request) return;
    preview.className = "sprite";
    previewName.textContent = pet.name;
    player.play(sprite);
  } catch (err) {
    if (mine === request) previewName.textContent = `Could not load ${pet.name}: ${err.message}`;
  }
}

function render() {
  const found = searchPets(pets, search.value, limit);
  fallback.classList.toggle("chosen", !chosen);
  status.textContent =
    found.total > found.pets.length
      ? `Showing ${found.pets.length} of ${found.total}`
      : `${found.total} pets`;
  list.replaceChildren(
    ...found.pets.map((pet) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = pet.name;
      button.classList.toggle("chosen", chosen?.url === pet.url);
      const detail = document.createElement("small");
      detail.textContent = [pet.kind, pet.author && `by ${pet.author}`].filter(Boolean).join(" · ");
      button.append(detail);
      button.addEventListener("click", () => choose({ slug: pet.slug, name: pet.name, url: pet.url }));
      const item = document.createElement("li");
      item.append(button);
      return item;
    }),
  );
  more.hidden = found.total <= found.pets.length;
  if (!more.hidden) list.append(moreItem);
}

async function saved() {
  refresh();
  await muxy.panels.open("pet");
  await muxy.events.emit("extension.pet.choose", {});
}

async function useDefault() {
  const { [project.id]: _, ...rest } = overrides;
  overrides = rest;
  await muxy.storage.set("projectPets", overrides);
  await saved();
}

async function choose(pet) {
  try {
    if (projectScope()) {
      overrides = { ...overrides, [project.id]: pet };
      await muxy.storage.set("projectPets", overrides);
    } else {
      fallbackPet = pet;
      await muxy.storage.set("pet", pet);
    }
    await saved();
  } catch (err) {
    status.textContent = `Could not choose the pet: ${err.message}`;
  }
}

async function load() {
  fallbackPet = await muxy.storage.get("pet");
  overrides = (await muxy.storage.get("projectPets")) ?? {};
  project = (await muxy.projects.list()).find((p) => p.isActive) ?? null;
  if (project) scope.add(new Option(`Only for ${project.name}`, "project"));
  if (project && Object.hasOwn(overrides, project.id)) scope.value = "project";
  refresh();
  const response = await muxy.http.fetch(MANIFEST_URL, { timeoutMs: 60000 });
  if (response.status !== 200 || response.truncated) {
    throw new Error(`Petdex answered ${response.status}`);
  }
  pets = parseManifest(response.body);
  search.disabled = false;
  search.focus();
  render();
}

search.addEventListener("input", () => {
  list.scrollTop = 0;
  limit = PAGE;
  render();
});
scope.addEventListener("change", refresh);
inherit.addEventListener("click", () => useDefault());
fallback.addEventListener("click", () => choose(null));
load().catch((err) => {
  status.textContent = `Could not load the pet list: ${err.message}`;
});
