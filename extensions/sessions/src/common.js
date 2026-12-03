// Shared helpers. The build concatenates this file in front of each command script.
const NEW = "__new__";

function cli(args) {
  const result = muxy.exec(["muxy", ...args], { timeoutMs: 15000 });
  if (result.exitCode !== 0) {
    throw new Error((result.stderr || result.stdout || "muxy " + args.join(" ") + " failed").trim());
  }
  return result.stdout;
}

function notify(body) {
  muxy.notifications.notify({ title: "Sessions", body });
}

function shortDir(dir) {
  return String(dir || "").replace(/^\/Users\/[^/]+/, "~") || "~";
}

function setting(key, fallback) {
  const value = muxy.settings.get(key);
  return value === null || value === undefined ? fallback : value;
}

// Where the user is: the focused terminal's folder, else the active project's.
function context() {
  try {
    const panes = muxy.panes.list();
    const pane = panes.find(p => p.isFocused) || panes[0];
    if (pane && pane.workingDirectory) return { dir: pane.workingDirectory, project: pane.projectID };
  } catch (_) {}
  try {
    const project = muxy.projects.list().find(p => p.isActive);
    if (project) return { dir: project.path, project: project.id };
  } catch (_) {}
  return { dir: null, project: null };
}

// Session names must be nonempty, trimmed, no control characters, at most 256 bytes.
function cleanName(name) {
  return String(name || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

function dirLabel(dir) {
  const short = shortDir(dir);
  if (short === "~") return "~";
  return short.split("/").filter(Boolean).pop() || short;
}

function autoName(dir, command) {
  const parts = [];
  if (setting("nameFromDirectory", true) === true && dir) parts.push(dirLabel(dir));
  if (setting("nameFromCommand", true) === true && command) parts.push(command.trim().slice(0, 40));
  return cleanName(parts.join(" · "));
}

// Creates a persistent session, names it as the settings say, and shows it in a tab.
function createSession() {
  const where = context();
  const auto = setting("autoName", false) === true;
  let command = null;
  let name = null;

  if (auto) {
    if (setting("nameFromCommand", true) === true) {
      command = muxy.dialog.prompt({
        title: "New session: command",
        message: "Command to run in the new session (optional). It is also used to name the session.",
        placeholder: "npm run dev",
      });
      if (command === null) return; // cancelled
      command = command.trim();
    }
    name = autoName(where.dir, command);
  } else {
    const typed = muxy.dialog.prompt({ title: "Name the new session", placeholder: "Leave empty for no name" });
    if (typed === null) return; // cancelled
    name = cleanName(typed);
  }

  const args = ["session", "create", "--json"];
  if (where.project) args.push(where.project);
  if (where.dir) args.push("--directory", where.dir);
  if (command) args.push("--", command);

  let id;
  try {
    const out = cli(args).trim();
    try { id = String(JSON.parse(out).id); } catch (_) { id = out.match(/\d+/)[0]; }
  } catch (error) {
    notify("Could not create a session, opening a plain terminal: " + String(error.message || error));
    muxy.tabs.open({ kind: "terminal" });
    return;
  }

  if (name) {
    try { cli(["session", "rename", id, name]); }
    catch (error) { notify("Created the session but could not name it: " + String(error.message || error)); }
  }
  try { cli(["session", "show", id]); }
  catch (error) { notify("Created the session but could not show it: " + String(error.message || error)); }
}

function liveSessions() {
  return JSON.parse(cli(["session", "list", "--json"]))
    .filter(s => s.status === "Live")
    .map(s => {
      let name = null;
      try { name = JSON.parse(cli(["session", "inspect", s.id, "--json"])).name; } catch (_) {}
      return { id: s.id, name, directory: s.directory, attached: s.attached };
    });
}

function sessionItem(s) {
  return {
    id: s.id,
    title: s.name || shortDir(s.directory),
    subtitle: (s.name ? shortDir(s.directory) + " · " : "") + "session " + s.id + (s.attached ? " · open in app" : " · not open"),
  };
}
