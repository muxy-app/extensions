import "./style.css";
import { newNoteName, isAutoName, slugFromText, firstHeading, sortNotes, fontStyle, notesFolder } from "./model.js";
import { expandHomeCall, listCall, readCall, writeCall, statCall, renameCall, trashCall, parseList } from "./shell.js";

const SAVE_DELAY_MS = 1000;
const DELETE_ARM_MS = 3000;
const LAST_NOTE_KEY = "pad:last-note";
let NOTES_DIR = "";

const muxy = window.muxy;
const $ = (id) => document.getElementById(id);
const ui = {
  notes: $("notes"),
  create: $("new"),
  editor: $("editor"),
  remove: $("delete"),
  conflict: $("conflict"),
  reload: $("reload"),
  overwrite: $("overwrite"),
  status: $("status"),
};

const state = {
  notes: [], // [{ name, mtime }] as listed on disk
  current: null, // { name, mtime (ms, seconds precision), saved (text last read or written) }
  conflict: false,
  deleteArmed: false,
};
let saveTimer = null;
let saveChain = Promise.resolve();
let deleteTimer = null;

const path = (name) => `${NOTES_DIR}/${name}`;
const message = (err) => String(err?.message || err).split("\n")[0].slice(0, 160);

function setStatus(text, isError = false) {
  ui.status.textContent = text;
  ui.status.hidden = !text;
  ui.status.classList.toggle("is-error", isError);
}

// Runs one fixed shell call through Muxy. A non-zero exit becomes an error with stderr's first line.
async function run(call) {
  if (!muxy?.exec) throw new Error("muxy.exec unavailable (needs commands:exec)");
  const options = call.stdin === undefined ? {} : { stdin: call.stdin };
  const res = await muxy.exec(call.argv, options);
  if ((res?.exitCode ?? 0) !== 0) {
    throw new Error((res?.stderr || "command failed").trim().split("\n")[0].slice(0, 160));
  }
  return res?.stdout ?? "";
}

async function readStored(key) {
  try {
    return (await muxy?.storage?.get?.(key)) ?? null;
  } catch {
    return null;
  }
}

// ---------- list ----------

async function refreshList() {
  state.notes = parseList(await run(listCall(NOTES_DIR)));
  renderNotes();
}

// Newest first. The options carry note names as text only.
function renderNotes() {
  const options = sortNotes(state.notes).map((note) => new Option(note.name.replace(/\.md$/, ""), note.name));
  ui.notes.replaceChildren(...options);
  ui.notes.value = state.current?.name ?? "";
}

function uniqueName(base) {
  let name = base;
  let n = 2;
  while (state.notes.some((note) => note.name === name)) {
    name = base.replace(/\.md$/, `-${n}.md`);
    n += 1;
  }
  return name;
}

// ---------- saving ----------

// Saves are queued so that a timer, a note switch and a reload never write at the same time.
function save({ force = false } = {}) {
  saveChain = saveChain.then(() => doSave(force));
  return saveChain;
}

async function doSave(force) {
  clearTimeout(saveTimer);
  saveTimer = null;
  const cur = state.current;
  if (!cur || ui.editor.value === cur.saved) return;
  if (state.conflict && !force) return;

  const text = ui.editor.value;
  const file = path(cur.name);
  if (!force) {
    const onDisk = Number(await run(statCall(file))) * 1000;
    if (onDisk > cur.mtime) {
      state.conflict = true;
      ui.conflict.hidden = false;
      setStatus("Not saved: the file changed outside Pad", true);
      return;
    }
  }
  await run(writeCall(file, text));
  cur.saved = text;
  cur.mtime = Number(await run(statCall(file))) * 1000;
  state.conflict = false;
  ui.conflict.hidden = true;
  setStatus("");
  if (ui.editor.value !== text) scheduleSave();
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => guard(save), SAVE_DELAY_MS);
}

// ---------- note lifecycle ----------

// Leaving a timestamp-named note renames it once, from its first heading: 2026-12-12-1405.md -> release-checklist.md.
async function leaveCurrent() {
  const cur = state.current;
  if (!cur) return;
  if (state.conflict) throw new Error("Resolve the conflict first: Reload or Overwrite");
  await save();
  if (!isAutoName(cur.name)) return;
  const slug = slugFromText(firstHeading(cur.saved));
  if (!slug) return;
  const target = uniqueName(`${slug}.md`);
  if (target === cur.name) return;
  await run(renameCall(NOTES_DIR, cur.name, target));
  cur.name = target;
  await refreshList();
}

async function openNote(name) {
  await leaveCurrent();
  const file = path(name);
  const text = await run(readCall(file));
  const mtime = Number(await run(statCall(file))) * 1000;
  state.current = { name, mtime, saved: text };
  state.conflict = false;
  ui.conflict.hidden = true;
  ui.editor.value = text;
  resetDelete();
  renderNotes();
  setStatus("");
  muxy?.storage?.set?.(LAST_NOTE_KEY, name).catch?.(() => {});
}

async function createNote() {
  const name = uniqueName(newNoteName(new Date()));
  await run(writeCall(path(name), ""));
  await refreshList();
  await openNote(name);
  ui.editor.focus();
}

function resetDelete() {
  clearTimeout(deleteTimer);
  state.deleteArmed = false;
  ui.remove.textContent = "×";
  ui.remove.classList.remove("btn--danger");
}

// Two clicks to delete: the first one only arms the button.
function armDelete() {
  if (!state.current) return;
  if (!state.deleteArmed) {
    state.deleteArmed = true;
    ui.remove.textContent = "Delete?";
    ui.remove.classList.add("btn--danger");
    deleteTimer = setTimeout(resetDelete, DELETE_ARM_MS);
    return;
  }
  guard(deleteCurrent);
}

async function deleteCurrent() {
  resetDelete();
  const cur = state.current;
  if (!cur) return;
  await save();
  await run(trashCall(NOTES_DIR, cur.name));
  state.current = null;
  ui.editor.value = "";
  await refreshList();
  const next = sortNotes(state.notes)[0];
  if (next) await openNote(next.name);
  else setStatus("No notes. Press + to create one.");
}

// ---------- conflict ----------

async function reloadFromDisk() {
  const cur = state.current;
  if (!cur) return;
  const text = await run(readCall(path(cur.name)));
  cur.saved = text;
  cur.mtime = Number(await run(statCall(path(cur.name)))) * 1000;
  state.conflict = false;
  ui.conflict.hidden = true;
  ui.editor.value = text;
  setStatus("");
}

// ---------- font ----------

async function applyFont() {
  const size = Number(await muxy?.settings?.get?.("fontSize")) || null;
  const family = (await muxy?.settings?.get?.("fontFamily")) ?? "";
  const style = fontStyle({ size, family });
  ui.editor.style.fontSize = style.fontSize ?? "";
  ui.editor.style.fontFamily = style.fontFamily ?? "";
}

// ---------- wiring ----------

// Every handler reports its failure in the status line instead of dying silently.
async function guard(fn, ...args) {
  try {
    await fn(...args);
  } catch (err) {
    console.error(err);
    setStatus(message(err), true);
  }
}

ui.editor.addEventListener("input", () => {
  if (!state.current || state.conflict) return;
  scheduleSave();
});
ui.create.addEventListener("click", () => guard(createNote));
// A refused switch (open conflict) puts the selection back on the note that is still open.
ui.notes.addEventListener("change", () => guard(openNote, ui.notes.value).then(renderNotes));
ui.remove.addEventListener("click", armDelete);
ui.reload.addEventListener("click", () => guard(reloadFromDisk));
ui.overwrite.addEventListener("click", () => guard(save, { force: true }));
window.addEventListener("pagehide", () => guard(save));

muxy?.events?.subscribe?.("command.new-note", () => guard(createNote));
muxy?.events?.subscribe?.("settings.changed", () => guard(applyFont));

(async () => {
  await applyFont();
  NOTES_DIR = (await run(expandHomeCall(notesFolder(await muxy?.settings?.get?.("notesFolder"))))).trim();
  await refreshList();
  const last = await readStored(LAST_NOTE_KEY);
  const names = state.notes.map((note) => note.name);
  const start = names.includes(last) ? last : sortNotes(state.notes)[0]?.name;
  if (start) await openNote(start);
  else await createNote();
})().catch((err) => setStatus(message(err), true));
