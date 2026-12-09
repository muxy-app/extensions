// The resume flow: types each picked agent's resume command into its renewed pane, one pane at a time.
// This is the only file that types into a pane or moves the owner's focus, so it keeps these rules:
//   - The page calls it only when the owner clicks Resume selected.
//   - It types into a pane only after a fresh check (recheck) says, right before that send, that the pane still waits for the same
//     saved agent (the same tab, place and conversation) and that no program runs in the pane.
//   - No pane is typed into twice. Only a send that Muxy rejects with "pane surface not ready", which writes nothing, is tried again.
//   - When the owner refuses typing, or the scan of the check, in Muxy's prompt, the run types nothing more.
//   - It uses send only. Send writes the text byte for byte, so a carriage return is Enter. That needs no key-press call and so no
//     second permission prompt.

export const RESUME_NOTES = {
  changed: "The pane changed. Select Refresh.",
  notTyped: "Muxy could not type into this pane.",
};

const defaultWait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Muxy rejects a send to a pane that is not on screen yet with "pane surface not ready <id> (waited 0.0s)", before it writes anything.
const isNotReady = (error) => String(error?.message ?? error).startsWith("pane surface not ready");
// Muxy's answer when the owner selects Cancel or Deny & Remember in its prompt (for typing, or for the scan of the check), does not answer
// it in 60 seconds, or a remembered rule denies the call: "user denied consent for ...", or "exec: user denied consent for exec".
const isRefused = (error) => String(error?.message ?? error).includes("user denied consent");

// Two entries of the same saved agent: the same tab, place and conversation ID. An entry without a conversation ID matches none.
const sameAgent = (a, b) =>
  typeof a?.conversationId === "string" && a.conversationId === b?.conversationId && a.tabId === b.tabId && a.index === b.index;

// The note for a fresh offer that is not resumable: its own reason, or the changed note when it has none.
const refusalNote = (fresh) => (typeof fresh?.reason === "string" && fresh.reason !== "" ? fresh.reason : RESUME_NOTES.changed);

const TYPED = "typed";
const FAILED = "failed";
const REFUSED = "refused";

// Sends the text, and sends it again while Muxy says that the pane is not ready: tries sends in all, delayMs apart.
// Gives TYPED, or REFUSED when the owner refused typing, or FAILED for any other error, a last try that fails, or a wait that fails.
// The same text goes to the same pane every time.
async function typeInto(api, paneId, text, { wait, tries, delayMs }) {
  for (let attempt = 1; ; attempt++) {
    try {
      await api.panes.send(paneId, text);
      return TYPED;
    } catch (error) {
      if (isRefused(error)) return REFUSED;
      if (!isNotReady(error) || attempt >= tries) return FAILED;
    }
    try {
      await wait(delayMs);
    } catch {
      return FAILED;
    }
  }
}

// picks: the offers that the owner ticked. recheck(pick) scans again and gives the fresh offer for the same entry.
// onTyped(pick), when given, is called once right after each send that worked, before the next pick. Its errors never stop the run.
// Gives the picks that were typed (resumed), and the picks that were not, each with the note to show (skipped).
// A pick is skipped, and nothing is typed for it, when:
//   - the pane cannot be focused or the check fails (the changed note);
//   - the owner refused the scan of the check (the notTyped note): then the run stops as after a refused send;
//   - the fresh offer is of another saved agent (the changed note);
//   - the fresh offer is not resumable (its own reason), is for another pane, or has no command (the changed note);
//   - the pane was already typed into in this run, because a pane is never typed into twice (the changed note);
//   - the send fails (the notTyped note);
//   - the owner refused typing, or the scan of a check, for an earlier pick (the notTyped note): then the pick gets no focus, no check
//     and no send.
// It never switches tabs: the page calls returnTo once after the run.
export async function resumeSelected(api, picks, { recheck, onTyped, wait = defaultWait, readyTries = 10, readyDelayMs = 300 } = {}) {
  const resumed = [];
  const skipped = [];
  const begun = new Set();
  let refused = false;
  for (const pick of picks) {
    const skip = (reason) => void skipped.push({ offer: pick, reason });
    if (refused) {
      skip(RESUME_NOTES.notTyped);
      continue;
    }
    if (begun.has(pick.paneId)) {
      skip(RESUME_NOTES.changed);
      continue;
    }
    try {
      await api.panes.focus(pick.paneId);
    } catch {
      skip(RESUME_NOTES.changed);
      continue;
    }
    let fresh;
    try {
      fresh = await recheck(pick);
    } catch (error) {
      // A refused scan stops the run, as a refused send does.
      refused = isRefused(error);
      skip(refused ? RESUME_NOTES.notTyped : RESUME_NOTES.changed);
      continue;
    }
    if (!sameAgent(fresh?.entry, pick.entry)) {
      skip(RESUME_NOTES.changed);
      continue;
    }
    if (fresh.resumable === false) {
      skip(refusalNote(fresh));
      continue;
    }
    if (fresh.resumable !== true || fresh.paneId !== pick.paneId || typeof fresh.command !== "string" || fresh.command === "") {
      skip(RESUME_NOTES.changed);
      continue;
    }
    begun.add(fresh.paneId);
    const text = fresh.command + "\r";
    const outcome = await typeInto(api, fresh.paneId, text, { wait, tries: readyTries, delayMs: readyDelayMs });
    if (outcome !== TYPED) {
      refused = outcome === REFUSED;
      skip(RESUME_NOTES.notTyped);
      continue;
    }
    resumed.push(pick);
    if (onTyped) {
      try {
        await onTyped(pick);
      } catch {
        // The page reports its own errors. The text is typed, so the pick counts as resumed.
      }
    }
  }
  return { resumed, skipped };
}

// Back to the tab that was active before the run (the Agents tab). The page calls it once, after the run. An error is ignored.
export async function returnTo(api, tabId) {
  if (!tabId) return;
  try {
    await api.tabs.switchTo(tabId);
  } catch {
    // The owner can switch back by hand.
  }
}
