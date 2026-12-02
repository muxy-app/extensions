import { SOURCES } from "./scan.js";

const AGENT_NAMES = { claude: "Claude Code", codex: "Codex" };
const COLUMNS = ["Tab", "Folder", "Agent", "Conversation ID", "ID source", "Note"];

function element(doc, tag, text, className) {
  const node = doc.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

// Only a session file follows a conversation change in the agent.
function isFromSessionFile(row) {
  return Boolean(row.conversationId) && row.idSource === SOURCES.sessionFile;
}

export function summary(rows) {
  const agents = rows.filter((row) => row.provider || row.candidates.length).length;
  const items = rows.flatMap((row) => (row.candidates.length ? row.candidates : [row]));
  const fromFile = items.filter(isFromSessionFile).length;
  const others = items.filter((item) => item.conversationId).length - fromFile;
  return `Terminals: ${rows.length}. With an agent: ${agents}. IDs from a session file: ${fromFile}. IDs that can be old: ${others}.`;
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

function noteText(row) {
  if (!row.candidates.length) return row.note ?? "";
  const items = row.candidates.map((item) => {
    const id = item.conversationId ? `${item.conversationId}, from ${item.idSource}` : "no ID";
    const note = item.note ? ` ${item.note}` : "";
    return `${AGENT_NAMES[item.provider]} (pid ${item.pid}): ${id}.${note}`;
  });
  return `${row.note} ${items.join(" ")}`;
}

function table(doc) {
  const node = element(doc, "table");
  const head = element(doc, "tr");
  for (const title of COLUMNS) head.append(element(doc, "th", title));
  node.append(head);
  return node;
}

// One heading and one table for each project or worktree, in row order.
export function renderRows(doc, container, rows) {
  const nodes = [];
  let group = null;
  let current = null;
  for (const row of rows) {
    if (groupKey(row) !== group) {
      group = groupKey(row);
      current = table(doc);
      nodes.push(element(doc, "h2", groupTitle(row)), current);
    }
    const line = element(doc, "tr");
    line.append(element(doc, "td", tabLabel(row)));
    line.append(element(doc, "td", row.folder ?? "", "muted"));
    line.append(element(doc, "td", row.provider ? AGENT_NAMES[row.provider] : ""));
    line.append(element(doc, "td", row.conversationId ?? "", row.conversationId && !isFromSessionFile(row) ? "id muted" : "id"));
    line.append(element(doc, "td", row.idSource ?? "", "muted"));
    line.append(element(doc, "td", noteText(row), "muted"));
    current.append(line);
  }
  container.replaceChildren(...nodes);
}
