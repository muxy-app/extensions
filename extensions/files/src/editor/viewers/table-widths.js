// Column widths of Rich mode tables, per file. A table is found by its header
// row, so its widths follow it when it moves; the widths are a view setting
// and never touch the Markdown. Written when a drag ends, never per frame.

import { read_json, write_json } from "@/shared/prefs";
import { table_cells } from "./markdown-table.js";

const STORAGE_KEY = "muxy.files.table-widths";
const MAX_ENTRIES = 200;

/** Identifies a table within its file by its header cells. */
export function table_key(headerLine) {
  return table_cells(headerLine).map((cell) => cell.text).join("|");
}

/** Widths in pixels, one per column, or null when the table sizes itself. */
export function read_table_widths(filePath, key) {
  if (!filePath) return null;
  const widths = read_json(STORAGE_KEY, {})?.[filePath]?.tables?.[key];
  return Array.isArray(widths) && widths.every((w) => typeof w === "number" && w > 0) ? widths : null;
}

/**
 * Saves a table's widths, or forgets them when `widths` is null. Pass
 * `previousKey` when the header changed, so the widths move with it.
 */
export function write_table_widths(filePath, key, widths, previousKey = null) {
  if (!filePath) return;
  const registry = read_json(STORAGE_KEY, {}) ?? {};
  const tables = { ...registry[filePath]?.tables };
  if (previousKey !== null) delete tables[previousKey];
  if (widths) tables[key] = widths.map((w) => Math.round(w));
  else delete tables[key];
  if (Object.keys(tables).length) registry[filePath] = { tables, updatedAt: Date.now() };
  else delete registry[filePath];
  const files = Object.keys(registry);
  if (files.length > MAX_ENTRIES) {
    files
      .sort((a, b) => (registry[a].updatedAt ?? 0) - (registry[b].updatedAt ?? 0))
      .slice(0, files.length - MAX_ENTRIES)
      .forEach((file) => delete registry[file]);
  }
  write_json(STORAGE_KEY, registry);
}
