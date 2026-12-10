import { checkRow } from "./commands.js";
import { NOTES, RESUMABLE_SOURCES } from "./scan.js";

const AGENT_NAMES = { claude: "Claude Code", codex: "Codex" };
const COLUMNS = ["Tab", "Folder", "Agent", "Conversation ID", "ID source", "Note"];
// Every column has a header, also the columns of tick boxes and buttons, so that a screen reader names the column of each cell.
const OFFER_COLUMNS = ["Resume", "Tab", "Agent", "Config folder", "Conversation ID", "Note", "Action"];
const COMMAND_COLUMNS = ["Config folder", "Command", "Action"];

const NO_COMMAND = "No resume command for this config folder.";
const TAB_CLOSED = "Tab closed";
const KEEP_HINT = "To keep the list of running agents while this tab is closed, choose Allow & Remember when Muxy asks to run the scan.";
const UNVERIFIED = "The list was not kept current before the restart.";
const REMOVAL_FAILED = "A resumed agent could not be removed from the saved list, so it can show again. Select Dismiss to remove it.";

function element(doc, tag, text, className) {
  const node = doc.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(doc, text, data = {}) {
  const node = element(doc, "button", text);
  node.type = "button";
  Object.assign(node.dataset, data);
  return node;
}

function cell(doc, child) {
  const node = element(doc, "td");
  node.append(child);
  return node;
}

// A session file and a lock file follow the conversation that the agent runs now, also after a change of conversation in the agent.
// A command-line ID is the one that the agent started with, so it can be old.
function hasCurrentId(row) {
  return Boolean(row.conversationId) && RESUMABLE_SOURCES.has(row.idSource);
}

export function summary(rows) {
  const agents = rows.filter((row) => row.provider || row.candidates.length).length;
  const items = rows.flatMap((row) => (row.candidates.length ? row.candidates : [row]));
  const current = items.filter(hasCurrentId).length;
  const others = items.filter((item) => item.conversationId).length - current;
  return `Terminals: ${rows.length}. With an agent: ${agents}. IDs from a session or lock file: ${current}. IDs that can be old: ${others}.`;
}

function groupKey(row) {
  return row.group === "other" ? "other" : `${row.projectId}/${row.worktreeId}`;
}

function groupTitle(row) {
  if (row.group === "other") return "Other terminals";
  const name = row.projectName ?? "Unknown project";
  return row.worktreeId === row.projectId ? name : `${name} (worktree)`;
}

function tabLabel(row) {
  const tab = row.tabIndex == null ? row.tabTitle : `${row.tabIndex + 1}. ${row.tabTitle}`;
  return row.paneCount > 1 ? `${tab} (pane ${row.paneIndex + 1} of ${row.paneCount})` : tab;
}

// Whether the Resume commands list has a usable row for the agent's config folder. configRow is an index into the exact list that
// went to the scan, so `commands` must be that list.
export function hasCommand(row, commands) {
  const command = typeof row.configRow === "number" ? commands[row.configRow] : undefined;
  return command !== undefined && checkRow(command) === null;
}

// The note of a row. An agent with no usable Resume command is flagged while it still runs, so that the owner can add the row in time.
export function noteText(row, hasCommand) {
  let text = row.note ?? "";
  if (row.candidates.length) {
    const items = row.candidates.map((item) => {
      const id = item.conversationId ? `${item.conversationId}, from ${item.idSource}` : "no ID";
      const note = item.note ? ` ${item.note}` : "";
      return `${AGENT_NAMES[item.provider]} (pid ${item.pid}): ${id}.${note}`;
    });
    text = `${row.note} ${items.join(" ")}`;
  }
  if (!row.provider || hasCommand) return text;
  return text ? `${text} ${NO_COMMAND}` : NO_COMMAND;
}

function table(doc, columns) {
  const node = element(doc, "table");
  const head = element(doc, "tr");
  for (const title of columns) head.append(element(doc, "th", title));
  node.append(head);
  return node;
}

// One heading and one table for each project or worktree, in row order. `commands` is the list that went to the scan.
export function renderRows(doc, container, rows, commands) {
  const nodes = [];
  let group = null;
  let current = null;
  for (const row of rows) {
    if (groupKey(row) !== group) {
      group = groupKey(row);
      current = table(doc, COLUMNS);
      nodes.push(element(doc, "h2", groupTitle(row)), current);
    }
    const line = element(doc, "tr");
    line.append(element(doc, "td", tabLabel(row)));
    line.append(element(doc, "td", row.folder ?? "", "muted"));
    line.append(element(doc, "td", row.provider ? AGENT_NAMES[row.provider] : ""));
    line.append(element(doc, "td", row.conversationId ?? "", row.conversationId && !hasCurrentId(row) ? "id muted" : "id"));
    line.append(element(doc, "td", row.idSource ?? "", "muted"));
    line.append(element(doc, "td", noteText(row, hasCommand(row, commands)), "muted"));
    current.append(line);
  }
  container.replaceChildren(...nodes);
}

export const offerKey = (offer) => `${offer.entry.tabId}/${offer.entry.index}`;

// The live row of an offer's pane. The pane is the offer's (the slot's pane in the scan), never one counted from tabs.list.
const offerRow = (offer, rows) => (offer.paneId === null ? undefined : rows.find((candidate) => candidate.paneId === offer.paneId));

// The tab of an offer, as the live table names it.
export function offerTab(offer, rows) {
  const row = offerRow(offer, rows);
  return row ? tabLabel(row) : TAB_CLOSED;
}

// The offers after the live check of the table. The slots of the offers come from the saved Muxy data. When the live tabs put the pane
// of an offer in another tab, or the saved data does not have the pane, the place of the pane is not sure: such an offer is not
// resumable, and its reason is the note of the pane's row. The page shows these offers and gives them to the resume run.
export function liveChecked(offerList, rows) {
  return offerList.map((offer) => {
    const note = offerRow(offer, rows)?.note;
    if (note !== NOTES.tabMismatch && note !== NOTES.notSaved) return offer;
    return { ...offer, resumable: false, reason: note, command: null };
  });
}

const pad = (number) => String(number).padStart(2, "0");

// Local time, to the minute.
function timeText(ms) {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// The saved agents that a restart left, one line each. Only a line that can be resumed has a tick box that works, and it starts ticked,
// unless the list was not kept current before the restart (entry.verified === false): then it starts unticked, with a note.
// Gives the tick boxes by offerKey and the Resume selected button, so that the page can read and lock them. No offer: nothing.
export function renderOffers(doc, container, offerList, rows) {
  if (offerList.length === 0) {
    container.replaceChildren();
    return { boxes: new Map(), resumeButton: null };
  }
  const boxes = new Map();
  const node = table(doc, OFFER_COLUMNS);
  for (const offer of offerList) {
    const key = offerKey(offer);
    const box = element(doc, "input");
    box.type = "checkbox";
    box.dataset.key = key;
    box.setAttribute("aria-label", `Resume ${AGENT_NAMES[offer.entry.kind]} in ${offerTab(offer, rows)}`);
    const unverified = offer.entry.verified === false;
    box.disabled = !offer.resumable;
    box.checked = offer.resumable && !unverified;
    boxes.set(key, box);
    const line = element(doc, "tr");
    line.append(
      cell(doc, box),
      element(doc, "td", offerTab(offer, rows)),
      element(doc, "td", AGENT_NAMES[offer.entry.kind]),
      element(doc, "td", offer.entry.configFolder ?? "", "muted"),
      element(doc, "td", offer.entry.conversationId, "id"),
      element(doc, "td", [offer.reason, unverified ? UNVERIFIED : null].filter(Boolean).join(" "), "muted"),
      cell(doc, button(doc, "Dismiss", { dismiss: key })),
    );
    node.append(line);
  }
  const resumeButton = button(doc, "Resume selected");
  resumeButton.id = "resume-selected";
  resumeButton.disabled = !offerList.some((offer) => offer.resumable);
  const actions = element(doc, "div", null, "actions");
  actions.append(resumeButton);
  const savedAt = Math.max(...offerList.map((offer) => offer.entry.lastSeen));
  container.replaceChildren(
    element(doc, "h2", "Saved before the restart"),
    element(doc, "p", `Saved at ${timeText(savedAt)}.`, "muted"),
    node,
    actions,
  );
  return { boxes, resumeButton };
}

// The Resume commands list as the owner edits it: a folder and a command input on each line, with Remove; then Add folder and Save,
// the error of the last Save, and the hint for the background scan.
export function renderCommands(doc, container, list, error) {
  const node = table(doc, COMMAND_COLUMNS);
  list.forEach((row, index) => {
    const line = element(doc, "tr");
    for (const [field, name] of [["folder", "Config folder"], ["command", "Command"]]) {
      const input = element(doc, "input");
      input.type = "text";
      input.spellcheck = false;
      input.value = row[field];
      input.setAttribute("aria-label", `${name} ${index + 1}`);
      Object.assign(input.dataset, { row: String(index), field });
      line.append(cell(doc, input));
    }
    line.append(cell(doc, button(doc, "Remove", { remove: String(index) })));
    node.append(line);
  });
  const actions = element(doc, "div", null, "actions");
  actions.append(button(doc, "Add folder", { action: "add" }), button(doc, "Save", { action: "save" }));
  const nodes = [
    element(doc, "h2", "Resume commands"),
    element(doc, "p", "The command that resumes an agent, by the config folder that the agent runs with. {id} is the conversation ID.", "muted"),
    node,
    actions,
  ];
  if (error) nodes.push(element(doc, "p", error, "error"));
  nodes.push(element(doc, "p", KEEP_HINT, "muted"));
  container.replaceChildren(...nodes);
}

// The result of a resume run. skipped: the picks that got no command, each with its tab label and the reason. removalFailed: the page
// could not take a typed agent off the saved list.
export function resumeSummary({ resumed, skipped, removalFailed = false }) {
  const lines = [`Resumed ${resumed.length} of ${resumed.length + skipped.length}.`];
  for (const skip of skipped) lines.push(`${skip.tab}: ${skip.reason}`);
  if (removalFailed) lines.push(REMOVAL_FAILED);
  return lines.join("\n");
}
