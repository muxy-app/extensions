// Compares the open Agents tab with an independent reference (live-reference.py).
// Usage: node scripts/live-check.mjs <page-id> [--expect <muxy-session>=<conversation-id or none>]...
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [pageId, ...rest] = process.argv.slice(2);
if (!pageId) {
  console.error("Usage: node scripts/live-check.mjs <page-id> [--expect <muxy-session>=<conversation-id or none>]...");
  process.exit(2);
}
const expected = new Map();
for (let index = 0; index < rest.length; index += 2) {
  const match = /^(\d+)=([0-9a-f-]{36}|none)$/i.exec(rest[index + 1] ?? "");
  if (rest[index] !== "--expect" || !match) {
    console.error(`Bad argument: ${rest[index]} ${rest[index + 1] ?? ""}`);
    process.exit(2);
  }
  expected.set(match[1], match[2]);
}

const run = (file, args) => execFileSync(file, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
const pageEval = (code) => run("muxy", ["extension", "page", "eval", pageId, code]).trim();
function parse(text) {
  const value = JSON.parse(text);
  return typeof value === "string" ? JSON.parse(value) : value;
}
const reference = () => JSON.parse(run("/usr/bin/python3", ["-I", join(here, "live-reference.py")]));
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const before = reference();
pageEval("document.getElementById('refresh').click()");
const limit = Date.now() + 90000;
while (pageEval("document.body.dataset.done").replaceAll('"', "") !== "1") {
  if (Date.now() > limit) {
    console.error("The scan did not finish in 90 seconds.");
    process.exit(1);
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
}
console.log(`Page status: ${pageEval("document.getElementById('status').textContent")}`);
const rows = parse(pageEval("JSON.stringify(window.agentRows ?? [])"));
const after = reference();

const failures = [];
const compared = { claude: 0, codex: 0, none: 0, withId: 0, many: 0, notVerified: 0, skipped: 0 };
const checked = new Set(); // the sessions whose --expect value was compared with a Codex agent
const seen = new Map();
for (const row of rows) seen.set(row.paneId, (seen.get(row.paneId) ?? 0) + 1);
for (const [pane, count] of seen) if (count > 1) failures.push(`pane ${pane} appears ${count} times`);
for (const pane of Object.keys(before.panes)) {
  if (after.panes[pane] && !seen.has(pane)) failures.push(`pane ${pane} is missing from the page`);
}

for (const row of rows) {
  const saved = after.panes[row.paneId];
  if (!saved?.session || !same(before.panes[row.paneId], saved)) {
    compared.skipped += 1;
    continue;
  }
  if (!row.sessionId) {
    failures.push(`pane ${row.paneId}: no session on the page (${row.note})`);
    continue;
  }
  if (row.sessionId !== saved.session) {
    failures.push(`pane ${row.paneId}: session ${row.sessionId}, reference ${saved.session}`);
    continue;
  }
  const agents = after.agents[saved.session] ?? [];
  if (!same(before.agents[saved.session], after.agents[saved.session])) {
    compared.skipped += 1;
    continue;
  }
  if (agents.length === 0) {
    if (row.provider || row.candidates.length) failures.push(`pane ${row.paneId}: the page shows ${row.provider ?? "several agents"}, reference has none`);
    compared.none += 1;
    continue;
  }
  const shown = row.candidates.length
    ? row.candidates
    : row.provider ? [{ provider: row.provider, pid: null, conversationId: row.conversationId, idSource: row.idSource, note: row.note }] : [];
  if (shown.length !== agents.length) {
    failures.push(`pane ${row.paneId}: ${shown.length} agents (${row.note}), reference ${agents.map((item) => `${item.kind} pid ${item.pid}`).join(", ")}`);
    continue;
  }
  if (agents.length > 1) compared.many += 1;
  for (const agent of agents) {
    const item = agents.length === 1 ? shown[0] : shown.find((other) => other.pid === agent.pid);
    if (item?.provider !== agent.kind) {
      failures.push(`pane ${row.paneId}: agent ${item?.provider} (${item?.note}), reference ${agent.kind} pid ${agent.pid}`);
      continue;
    }
    compared[agent.kind] += 1;
    const id = item.conversationId ?? null;
    if (agent.known === false) {
      checked.add(saved.session);
      compared.notVerified += 1;
      if (!expected.has(saved.session)) failures.push(`pane ${row.paneId}: no reference for the Codex command line. Use --expect ${saved.session}=<id from the command line, or none>.`);
      else if ((id ?? "none") !== expected.get(saved.session).toLowerCase()) failures.push(`pane ${row.paneId}: Codex ID ${id ?? "none"}, expected ${expected.get(saved.session)}`);
      else if (id && !item.idSource.startsWith("command line")) failures.push(`pane ${row.paneId}: ID source ${item.idSource} for Codex`);
      continue;
    }
    if (id !== agent.id) {
      failures.push(`pane ${row.paneId}: ID ${id} (${item.idSource ?? item.note}), reference ${agent.id} (${agent.source}) pid ${agent.pid}`);
    } else if (agent.id && !item.idSource.startsWith(agent.source)) {
      failures.push(`pane ${row.paneId}: ID source ${item.idSource}, reference ${agent.source}`);
    } else if (agent.id) {
      compared.withId += 1;
    }
  }
}

for (const [session, id] of expected) {
  const row = rows.find((item) => item.sessionId === session);
  const shown = (row?.candidates.length ? row.candidates : row ? [row] : []).map((item) => item.conversationId ?? "none");
  if (checked.has(session)) continue;
  if (id === "none" ? !row || shown.some((item) => item !== "none") : !shown.includes(id)) failures.push(`session ${session}: ID ${shown.join(", ") || "none, no row"}, expected ${id}`);
}
if (compared.claude === 0) failures.push("0 Claude rows were compared");

console.log(`Rows: ${rows.length}. Panes in the saved state: ${Object.keys(after.panes).length}.`);
console.log(`Compared agents: ${compared.claude} Claude, ${compared.codex} Codex, ${compared.withId} with the same ID. Panes with more than one agent: ${compared.many}. Panes with no agent: ${compared.none}. Skipped: ${compared.skipped}.`);
console.log(`Codex IDs with no reference: ${compared.notVerified}.`);
console.log(`Fixed points: ${expected.size}.`);
console.log(`Mismatches: ${failures.length}`);
for (const line of failures) console.log(`  ${line}`);
process.exit(failures.length ? 1 : 0);
