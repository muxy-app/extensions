// Renames a live session, like tmux's rename-session: pick it (if there is more than
// one), then edit its current name.
function rename(session) {
  const typed = muxy.dialog.prompt({
    title: "Rename session",
    message: "New name for session " + session.id + " (" + shortDir(session.directory) + ")",
    default: session.name || "",
    confirm: "Rename",
  });
  if (typed === null) return; // cancelled
  const name = cleanName(typed);
  if (!name) {
    notify("A session name can't be empty.");
    return;
  }
  try {
    cli(["session", "rename", session.id, name]);
    notify("Renamed to \"" + name + "\".");
  } catch (error) {
    notify("Could not rename: " + String(error.message || error));
  }
}

let sessions;
try {
  sessions = liveSessions();
} catch (error) {
  notify("Could not list sessions: " + String(error.message || error));
  throw error;
}

if (sessions.length === 0) {
  notify("No running sessions to rename.");
} else if (sessions.length === 1) {
  rename(sessions[0]);
} else {
  muxy.modal.open({
    placeholder: "Rename which session?",
    items: sessions.map(sessionItem),
    onSelect(item) {
      if (item) rename(sessions.find(s => s.id === item.id));
    },
  });
}
