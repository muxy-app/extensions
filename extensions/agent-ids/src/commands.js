// The resume commands list: which command resumes an agent, by the config folder that the agent runs with.
// The background script bundles this file in a bare JavaScript engine, so it uses ECMAScript built-ins only.
import { utf8Bytes } from "./utf8.js";

export const COMMANDS_KEY = "resume-commands";

export const DEFAULT_COMMANDS = [
  { folder: "~/.claude", command: "claude --resume {id}" },
  { folder: "~/.codex", command: "codex resume {id}" },
];

// The limits of the collector's input (FOLDERS_MAX and FOLDER_LIST_MAX in collect.pl). Over either, it reads no folder at all.
const FOLDERS_MAX = 64;
const FOLDER_LIST_MAX = 64 * 1024;

const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// C0 and C1 controls (a typed tab triggers shell completion), and the Unicode line and paragraph separators.
const NOT_ONE_LINE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

const copyRow = (row) => ({ folder: row.folder, command: row.command });

function isRow(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) && typeof value.folder === "string" && typeof value.command === "string";
}

// A stored list as it is, or the defaults when nothing is stored or the value has the wrong shape.
// A row that checkRow refuses is kept: the page shows the error. Always a copy, so no caller can change the defaults.
export function readCommands(value) {
  const list = Array.isArray(value) && value.every(isRow) ? value : DEFAULT_COMMANDS;
  return list.map(copyRow);
}

export function checkRow({ folder, command }) {
  if (typeof folder !== "string" || !(folder === "~" || folder.startsWith("/") || folder.startsWith("~/"))) {
    return "The folder must start with / or ~/.";
  }
  if (typeof command !== "string" || !command.includes("{id}")) return "The command must contain {id}.";
  if (NOT_ONE_LINE.test(command)) return "The command must be one line.";
  return null;
}

export function checkList(list) {
  for (const row of list) {
    const error = checkRow(row);
    if (error) return error;
  }
  if (new Set(list.map((row) => row.folder)).size !== list.length) return "Each folder can be listed once.";
  if (list.length > FOLDERS_MAX) return `The list can have at most ${FOLDERS_MAX} folders.`;
  if (utf8Bytes(collectInput(list)).length > FOLDER_LIST_MAX) return "The folder list is too long.";
  return null;
}

// The ID goes into a command that is typed into a terminal, so only the exact form of a conversation ID passes.
// split and join, not replace: no $-pattern in the template is read.
export function commandText(template, id) {
  if (typeof id !== "string" || !CONVERSATION_ID.test(id)) throw new Error("Not a conversation ID");
  return template.split("{id}").join(id);
}

// The input of the scan on stdin. The collector prints the index of a folder, never the folder.
export function collectInput(list) {
  return JSON.stringify({ folders: list.map((row) => row.folder) });
}
