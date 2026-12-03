// Lists the live Muxy sessions and lets you connect to one or create a new one.
function connect(id) {
  try { cli(["session", "show", id]); }
  catch (error) { notify("Could not connect: " + String(error.message || error)); }
}

let sessions;
try {
  sessions = liveSessions();
} catch (error) {
  notify("Could not list sessions: " + String(error.message || error));
  throw error;
}

if (sessions.length === 0) {
  notify("No running sessions, starting a new one.");
  createSession();
} else {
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
