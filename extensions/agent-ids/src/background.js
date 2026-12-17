// The background script: it keeps the saved list current while the Agents tab is closed, so that the tab can offer to resume the
// agents after a Muxy server restart.
// The build bundles this file with the modules that it imports into dist/src/background.js, one classic script for the engine of
// the extension background. The bundle's last line calls startBackground(globalThis.muxy). This file starts nothing by itself.
// Every muxy call in the background is synchronous: it returns the value or throws.
import { COLLECT_SCRIPT } from "./collect.js";
import { COMMANDS_KEY, collectInput, readCommands } from "./commands.js";
import { SAVED_KEY, readSaved, scriptMark, snapshotFromScan, updateSaved } from "./saved.js";
import { SCAN_TIMEOUT_MS, parseCollect } from "./scan.js";

// At most one scan in this time.
export const MIN_GAP_MS = 30000;
// A check is due this long after the start, and after each scan or check. A running entry gets a scan from it, also when no event comes.
export const HEARTBEAT_MS = 300000;
// The events of the manifest. A script gets only the events that the manifest lists.
export const EVENTS = ["agent.status", "pane.created", "pane.closed"];

// Which scan command the saved list was made with. The page sets the mark after one of its scans. That scan ran the command, so the owner
// answered Muxy's prompt for it, and the background can run the same command without a prompt of its own.
const COLLECT_MARK = scriptMark(COLLECT_SCRIPT);

// The gate of a scan: a list that the page made, for a known computer, with the mark of this scan command.
const gateOpen = (saved) => saved.profile !== null && saved.local !== null && saved.scriptMark === COLLECT_MARK;

const refused = (error) => error != null && typeof error.message === "string" && error.message.includes("user denied consent");

// The owner refused the command in a prompt that the background opened. Clearing the mark closes the gate in backgroundScan: the
// background asks no more, until the next successful scan of the page sets the mark again. The rest of the list stays as it is.
function closeGate(muxy) {
  const saved = readSaved(muxy.storage.get(SAVED_KEY));
  if (saved.scriptMark !== null) muxy.storage.set(SAVED_KEY, { ...saved, scriptMark: null });
}

// One scan: "saved" when the list was written, "skipped" when it was not. It never opens a prompt of its own accord: with no mark of this
// scan command in the list, it does not run the command at all.
// The page can change the list while the command runs. So the list is read again just before the write, in the same turn, and the
// scan writes nothing if the page changed the profile, the computer or the mark in between.
// Muxy runs the command on the server of the project on screen. When that is an SSH project, the scan reads the Muxy data of another
// computer. Its snapshot says nothing about the panes of this list, so the scan writes nothing.
export function backgroundScan(muxy, now) {
  const saved = readSaved(muxy.storage.get(SAVED_KEY));
  if (!gateOpen(saved)) return "skipped";

  // One list for the scan: its folders go to the command, and the same rows name the config folder of each agent.
  const commands = readCommands(muxy.storage.get(COMMANDS_KEY));
  const input = collectInput(commands);
  let result;
  try {
    result = muxy.exec({ shell: COLLECT_SCRIPT, stdin: input, timeoutMs: SCAN_TIMEOUT_MS });
  } catch (error) {
    // Any other error, such as a server that is down during a restart, changes nothing: the next scan tries again.
    if (refused(error)) closeGate(muxy);
    return "skipped";
  }
  if (result.timedOut || result.truncated || result.exitCode !== 0) return "skipped";

  const snapshot = snapshotFromScan(parseCollect(result.stdout), saved.profile, commands);
  // A scan that does not know this computer ("-") says nothing about the list either.
  if (snapshot === null || snapshot.local === "-" || snapshot.local !== saved.local) return "skipped";

  // The fresh read and the write are two separate storage calls, not one atomic step: Muxy has no compare-and-set. A page write that
  // lands between them can be overwritten. The window is short: only readSaved and updateSaved run between the two calls.
  const fresh = readSaved(muxy.storage.get(SAVED_KEY));
  if (fresh.profile !== saved.profile || fresh.local !== saved.local || fresh.scriptMark !== saved.scriptMark) return "skipped";
  muxy.storage.set(SAVED_KEY, updateSaved(fresh, snapshot, now));
  return "saved";
}

// Subscribes to EVENTS and keeps one timer armed, so that the page can write a running entry at any time and the scans still follow.
//   An event asks for a scan at max(now, start of the last scan + MIN_GAP_MS). The earlier due time wins.
//   The check is due HEARTBEAT_MS after the start, and after each scan or check. It scans only when the list has a running entry and the
//   gate is open (the page wrote the list with the mark of this scan command). Otherwise it only arms the next check.
// There is no scan at the start: the first events after an app restart are not sent, so the first check does that work.
// One timer is pending at most. It is due at the earlier of the event's scan and the check.
export function startBackground(muxy, { now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let last = null; // when the last scan began
  let eventDue = null; // when the scan that an event asked for is due, or null
  let checkDue = now() + HEARTBEAT_MS;
  let timer = null;
  let timerAt = 0;

  function arm() {
    const at = eventDue === null ? checkDue : Math.min(eventDue, checkDue);
    if (timer !== null) {
      if (timerAt === at) return;
      clearTimer(timer);
    }
    timerAt = at;
    timer = setTimer(fire, Math.max(0, at - now()));
  }

  function checkWantsScan() {
    const saved = readSaved(muxy.storage.get(SAVED_KEY));
    return gateOpen(saved) && saved.entries.some((entry) => entry.state === "running");
  }

  function fire() {
    timer = null;
    const from = now();
    try {
      if ((eventDue !== null && eventDue <= timerAt) || checkWantsScan()) {
        last = from;
        eventDue = null;
        backgroundScan(muxy, from);
      }
    } finally {
      // Also after a failed scan or check: an error must not end the checks.
      checkDue = from + HEARTBEAT_MS;
      arm();
    }
  }

  for (const name of EVENTS) {
    muxy.events.subscribe(name, () => {
      const wanted = last === null ? now() : Math.max(now(), last + MIN_GAP_MS);
      eventDue = eventDue === null ? wanted : Math.min(eventDue, wanted);
      arm();
    });
  }
  arm();
}
