// The session picker: lists live sessions with "New session" on top.
function connect(id) {
  try { cli(["session", "show", id]); }
  catch (error) { notify("Could not connect: " + String(error.message || error)); }
}

function showSessions(opts) {
  const quiet = !!(opts && opts.quiet);
  let sessions;
  try {
    sessions = liveSessions();
  } catch (error) {
    notify("Could not list sessions: " + String(error.message || error));
    throw error;
  }

  if (sessions.length === 0) {
    if (!quiet) notify("No running sessions, starting a new one.");
    createSession();
    return;
  }
  const items = [{ id: NEW, title: "New session", subtitle: "Create a new session" }].concat(
    sessions.map(sessionItem)
  );
  muxy.modal.open({
    placeholder: sessions.length + " running session" + (sessions.length === 1 ? "" : "s") + ": connect to one or create a new one",
    items,
    onSelect(item) {
      if (!item) return;
      if (item.id === NEW) createSession();
      else connect(item.id);
    },
  });
}
