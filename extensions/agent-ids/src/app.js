import { COLLECT_SCRIPT } from "./collect.js";
import { COMMANDS_KEY, checkList, collectInput, readCommands } from "./commands.js";
import { ScanError, scan } from "./host.js";
import { RESUME_NOTES, resumeSelected, returnTo } from "./resume.js";
import { SAVED_KEY, emptySaved, flagUnverified, offers, readSaved, removeEntry, scriptMark, snapshotFromScan, updateSaved } from "./saved.js";
import { liveChecked, offerKey, offerTab, renderCommands, renderOffers, renderRows, resumeSummary, summary } from "./view.js";

const SCANNING = "Reading the tabs and the agents. If Muxy asks, allow the scan command.";
const RESUMING = "Resuming the ticked agents. Muxy shows each pane while it types the command.";
const NONE_TICKED = "Tick at least one agent to resume.";
const WAIT_TO_SAVE = "Wait until the scan or the resume ends, then select Save.";
const FAILED = "Something failed. Select Refresh to try again.";
const RUN_STOPPED = "The resume run stopped with an error. Check the panes before you resume again.";
const COMPUTER_ID = /^[0-9a-f]{32}$/;
// The mark of this scan command. The background scans only a list that has it (background.js).
const MARK = scriptMark(COLLECT_SCRIPT);

const copyRow = (row) => ({ folder: row.folder, command: row.command });
const sameEntry = (a, b) => a.tabId === b.tabId && a.index === b.index && a.conversationId === b.conversationId;

export function start(api, doc, win) {
  const status = doc.getElementById("status");
  const offersNode = doc.getElementById("offers");
  const output = doc.getElementById("rows");
  const commandsNode = doc.getElementById("commands");
  const refresh = doc.getElementById("refresh");
  let busy = null;
  // What the page shows: the live rows, and the offers with their tick boxes and the Resume selected button.
  let rows = [];
  let shown = [];
  let controls = { boxes: new Map(), resumeButton: null };
  // The Resume commands list as the owner edits it. Null until the first read.
  let draft = null;

  // One action at a time. A click while one runs is ignored: it types nothing and starts no scan.
  function exclusive(task) {
    if (busy) return busy;
    refresh.disabled = true;
    doc.body.dataset.done = "0";
    busy = (async () => {
      try {
        await task();
      } catch {
        status.textContent = FAILED;
      } finally {
        refresh.disabled = false;
        doc.body.dataset.done = "1";
        busy = null;
      }
    })();
    return busy;
  }

  function showOffers(offerList) {
    shown = offerList;
    controls = renderOffers(doc, offersNode, offerList, rows);
  }

  // The keys of the lines that are not ticked now, and the same lines unticked again after the offers were drawn anew.
  const untickedKeys = () => [...controls.boxes].filter(([, box]) => !box.checked).map(([key]) => key);
  function untick(keys) {
    for (const key of keys) {
      const box = controls.boxes.get(key);
      if (box) box.checked = false;
    }
  }

  function showEditor(error) {
    renderCommands(doc, commandsNode, draft, error);
  }

  function showError(message) {
    win.agentRows = [];
    status.textContent = message;
    rows = [];
    output.replaceChildren();
    showOffers([]);
  }

  // A scan with the stored Resume commands. The same list goes to the scan, the snapshot and the offers: the scan's config rows are
  // indexes into it. A failed scan throws or has an error, and then the saved list is not touched.
  async function scanWithCommands() {
    const commands = readCommands(await api.storage.get(COMMANDS_KEY));
    if (draft === null) {
      draft = commands.map(copyRow);
      showEditor(null);
    }
    return { commands, result: await scan(api, collectInput(commands)) };
  }

  // Writes what a good scan says into the saved list, and gives the offers of the list after it, after the live check of the table.
  // The list is read just before the write.
  // A scan that does not know its computer ("-") records nothing. A list of another computer ID, or of another Muxy data file, starts
  // again: Muxy makes a new computer ID when its catalog file is missing or can't be read, and the agents of the old ID can't be
  // resumed. (A scan of an SSH project does not get here: its Muxy data has none of the panes of this app, so the scan has no profile.)
  // The list gets this profile, this computer and the mark of this scan command, which lets the background scan.
  // A list without that mark was not kept current while this tab was closed. So an agent that it still had as running, and that this
  // scan puts on offer, can be one that the owner closed on purpose: it is flagged, and its line starts unticked.
  async function record(result, commands) {
    const snapshot = snapshotFromScan(result.scan, result.profile, commands);
    const local = result.scan.profiles.get(result.profile)?.local ?? null;
    if (typeof local !== "string" || !COMPUTER_ID.test(local)) return [];
    const stored = readSaved(await api.storage.get(SAVED_KEY));
    const otherComputer = stored.local !== null && stored.local !== local;
    const otherProfile = stored.profile !== null && stored.profile !== result.profile;
    const base = otherComputer || otherProfile ? emptySaved() : stored;
    const marked = { ...base, profile: result.profile, local, scriptMark: MARK };
    const updated = snapshot === null ? marked : updateSaved(marked, snapshot, Date.now());
    const saved = stored.scriptMark === MARK ? updated : flagUnverified(marked, updated);
    await api.storage.set(SAVED_KEY, saved);
    // offers() does not compare a pane with the entry's renewed pane, so it reads the list that updateSaved made from the same snapshot.
    return snapshot === null ? [] : liveChecked(offers(saved, snapshot, commands), result.rows);
  }

  async function load() {
    status.textContent = SCANNING;
    try {
      const { commands, result } = await scanWithCommands();
      win.agentRows = result.rows;
      if (result.error) return showError(result.error);
      rows = result.rows;
      status.textContent = summary(rows);
      renderRows(doc, output, rows, commands);
      showOffers(await record(result, commands));
    } catch (error) {
      showError(error instanceof ScanError ? error.message : "The scan failed. Select Refresh to try again.");
    }
  }

  // The fresh offer for a pick: the offer of the same slot and the same conversation after a new scan, or a refusal when there is none.
  // A scan that Muxy did not run throws Muxy's own error, so that a refusal in Muxy's prompt stops the resume run (resume.js).
  async function recheck(pick) {
    let scanned;
    try {
      scanned = await scanWithCommands();
    } catch (error) {
      throw error instanceof ScanError && error.cause !== undefined ? error.cause : error;
    }
    const { commands, result } = scanned;
    const fresh = result.error ? [] : await record(result, commands);
    const offer = fresh.find((candidate) => sameEntry(candidate.entry, pick.entry));
    return offer ?? { resumable: false, reason: RESUME_NOTES.changed, paneId: null, command: null };
  }

  async function activeTab() {
    try {
      return (await api.tabs.list()).find((tab) => tab.isActive)?.id ?? null;
    } catch {
      return null;
    }
  }

  async function resume() {
    const picks = shown.filter((offer) => offer.resumable && controls.boxes.get(offerKey(offer))?.checked);
    if (picks.length === 0) {
      status.textContent = NONE_TICKED;
      return;
    }
    controls.resumeButton.disabled = true;
    status.textContent = RESUMING;
    // The summary names each skipped pick's tab as the owner saw it when they clicked. The lines that the owner unticked stay unticked.
    const labels = rows;
    const unticked = untickedKeys();
    const home = await activeTab();
    let removalFailed = false;
    // Right after its send, a typed agent leaves the saved list, so that no later check (of this run, or of another Agents tab) offers it
    // again. The list is read fresh, and the entry is removed only while it is still on offer: a scan can have seen the agent run again.
    // An error here never stops the run: the summary says so.
    const onTyped = async (pick) => {
      try {
        const saved = readSaved(await api.storage.get(SAVED_KEY));
        if (saved.entries.some((entry) => entry.state === "offered" && sameEntry(entry, pick.entry))) {
          await api.storage.set(SAVED_KEY, removeEntry(saved, pick.entry));
        }
      } catch {
        removalFailed = true;
      }
    };
    let outcome = null;
    try {
      outcome = await resumeSelected(api, picks, { recheck, onTyped });
    } catch {
      // resumeSelected catches its own errors. If one gets out all the same, the page still goes back, scans and says so.
    } finally {
      await returnTo(api, home);
      await load();
      untick(unticked);
      const tabbed = outcome?.skipped.map(({ offer, reason }) => ({ tab: offerTab(offer, labels), reason }));
      const result = outcome === null ? RUN_STOPPED : resumeSummary({ resumed: outcome.resumed, skipped: tabbed, removalFailed });
      status.textContent = `${result}\n${status.textContent}`;
    }
  }

  async function dismiss(key) {
    const offer = shown.find((candidate) => offerKey(candidate) === key);
    if (!offer) return;
    const saved = readSaved(await api.storage.get(SAVED_KEY));
    await api.storage.set(SAVED_KEY, removeEntry(saved, offer.entry));
    // The other lines keep the owner's ticks.
    const unticked = untickedKeys();
    showOffers(shown.filter((candidate) => candidate !== offer));
    untick(unticked);
  }

  function save() {
    const list = draft.map(copyRow);
    const error = checkList(list);
    if (error) return showEditor(error);
    if (busy) return showEditor(WAIT_TO_SAVE);
    exclusive(async () => {
      await api.storage.set(COMMANDS_KEY, list);
      showEditor(null);
      await load();
    });
  }

  refresh.addEventListener("click", () => exclusive(load));
  offersNode.addEventListener("click", (event) => {
    const target = event.target;
    if (target.id === "resume-selected") exclusive(resume);
    else if (target.dataset?.dismiss) exclusive(() => dismiss(target.dataset.dismiss));
  });
  commandsNode.addEventListener("input", (event) => {
    const { row, field } = event.target.dataset ?? {};
    const line = draft?.[Number(row)];
    if (line && (field === "folder" || field === "command")) line[field] = event.target.value;
  });
  commandsNode.addEventListener("click", (event) => {
    if (draft === null) return;
    const { action, remove } = event.target.dataset ?? {};
    if (action === "add") {
      draft.push({ folder: "", command: "" });
      showEditor(null);
    } else if (remove !== undefined) {
      draft.splice(Number(remove), 1);
      showEditor(null);
    } else if (action === "save") {
      save();
    }
  });
  exclusive(load);
  return () => busy;
}
