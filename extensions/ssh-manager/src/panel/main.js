import "./style.css";
import { decryptVault, encryptVault, validateEnvelope } from "../lib/crypto.js";
import { buildSshCommand } from "../lib/ssh.js";
import { emptyVault, listConnections, makeId, normalizeConnection } from "../lib/model.js";
import { closeOpenSession, listOpenSshSessions, rememberOpenSession, SSH_PANE_PREFIX } from "../lib/sessions.js";
import { switchToLinkedProject } from "../lib/location.js";

const STORAGE_KEY = "ssh-manager.encrypted-vault.v1";
const UNASSIGNED_WORKSPACE = "No workspace";
const app = document.querySelector("#app");
let vault = null;
let masterPassword = "";
let selectedId = null;
let detailOpen = false;
let query = "";
let activeView = "sessions";
let openSessions = [];
let sessionsLoading = true;
let sessionsError = "";
let sessionsRefreshId = 0;
const closingSessions = new Set();
const revealedSecrets = new Set();
let revealedConnectionId = null;

const icon = (name) => `<span class="icon" aria-hidden="true">${({ star: "★", copy: "⧉", terminal: ">_", edit: "✎", trash: "⌫", clone: "⧉" })[name] || name}</span>`;
const escapeHtml = (value) => String(value ?? "").replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[char]);
function secretInput(label, name, attributes = "") {
  return `<div class="secret-field"><label for="secret-${name}">${label}</label><div class="secret-input"><input id="secret-${name}" name="${name}" type="password" ${attributes}><button type="button" data-toggle-secret aria-label="Show ${label.toLowerCase()}" aria-pressed="false">Show</button></div></div>`;
}
function bindSecretToggles(root) {
  root.querySelectorAll("[data-toggle-secret]").forEach((button) => button.addEventListener("click", () => {
    const input = button.previousElementSibling;
    const visible = input.type === "password";
    input.type = visible ? "text" : "password";
    button.textContent = visible ? "Hide" : "Show";
    button.setAttribute("aria-label", `${visible ? "Hide" : "Show"} ${root.querySelector(`label[for="${input.id}"]`).textContent.toLowerCase()}`);
    button.setAttribute("aria-pressed", String(visible));
  }));
}
async function readEnvelope() {
  if (window.muxy?.storage?.get) return window.muxy.storage.get(STORAGE_KEY);
  return JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
}
async function writeEnvelope(value) {
  if (window.muxy?.storage?.set) return window.muxy.storage.set(STORAGE_KEY, value);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
}
async function deleteEnvelope() {
  if (window.muxy?.storage?.delete) return window.muxy.storage.delete(STORAGE_KEY);
  localStorage.removeItem(STORAGE_KEY);
}

function notify(message, error = false) {
  const toast = document.createElement("div");
  toast.className = `toast ${error ? "error" : ""}`;
  toast.textContent = message;
  document.body.append(toast);
  setTimeout(() => toast.remove(), 2600);
}

async function persist() {
  if (!vault || !masterPassword) return;
  await writeEnvelope(await encryptVault(vault, masterPassword));
}

async function rememberPassword(password) {
  if (window.muxy?.events?.emit) {
    await window.muxy.events.emit("extension.ssh-manager.session-set", { password });
  }
}

async function forgetPassword() {
  if (window.muxy?.events?.emit) {
    await window.muxy.events.emit("extension.ssh-manager.session-clear", {});
  }
}

async function restoreSession() {
  if (!window.muxy?.events?.subscribe || !window.muxy?.events?.emit) return false;
  const requestId = crypto.randomUUID();
  const password = await new Promise((resolve) => {
    let finished = false;
    let unsubscribe = () => {};
    const finish = (value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      unsubscribe();
      resolve(value);
    };
    const timeout = setTimeout(() => finish(""), 1500);
    unsubscribe = window.muxy.events.subscribe("extension.ssh-manager.session-response", (message) => {
      if (message.requestId === requestId) finish(message.password || "");
    });
    Promise.resolve(window.muxy.events.emit("extension.ssh-manager.session-request", { requestId }))
      .catch(() => finish(""));
  });
  if (!password) return false;
  try {
    const envelope = await readEnvelope();
    if (!envelope) return false;
    const restoredVault = await decryptVault(envelope, password);
    vault = restoredVault;
    masterPassword = password;
    renderApp();
    void refreshSessions();
    return true;
  } catch {
    await forgetPassword().catch(() => {});
    return false;
  }
}

function lock() {
  vault = null; masterPassword = ""; selectedId = null; detailOpen = false; revealedSecrets.clear(); revealedConnectionId = null;
  void forgetPassword().catch(() => notify("Could not clear this session's unlock", true));
  void renderLocked();
}

async function renderLocked() {
  const storedEnvelope = await readEnvelope();
  const exists = Boolean(storedEnvelope);
  app.innerHTML = `<section class="auth-shell">
    <div class="brand-mark">⌁</div><h1>SSH Manager</h1>
    <p>${exists ? "Unlock your encrypted connection vault." : "Create an encrypted vault. Your master password stays in Muxy memory until you quit or lock the vault."}</p>
    <form id="auth-form" class="stack">
      ${secretInput("Master password", "password", 'minlength="10" required autofocus autocomplete="current-password"')}
      ${exists ? "" : secretInput("Confirm password", "confirm", 'minlength="10" required autocomplete="new-password"')}
      <button class="primary" type="submit">${exists ? "Unlock vault" : "Create vault"}</button>
    </form>
    <p class="security-note">AES-256-GCM · PBKDF2-SHA-256 · 600,000 iterations</p>
    ${exists ? `<button id="import-locked" class="text-button">Import encrypted backup</button><input id="locked-file" type="file" accept="application/json,.json,.sshvault" hidden>` : ""}
  </section>`;
  bindSecretToggles(app);
  document.querySelector("#auth-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget); const password = data.get("password");
    try {
      if (exists) vault = await decryptVault(storedEnvelope, password);
      else {
        if (password !== data.get("confirm")) throw new Error("Passwords do not match");
        vault = emptyVault(); masterPassword = password; await persist();
      }
      masterPassword = password;
      await rememberPassword(password).catch(() => notify("Session unlock unavailable; unlock again when reopened", true));
      renderApp();
      void refreshSessions();
    } catch (error) { notify(error.message, true); }
  });
  document.querySelector("#import-locked")?.addEventListener("click", () => document.querySelector("#locked-file").click());
  document.querySelector("#locked-file")?.addEventListener("change", importBackupFile);
}

function renderApp() {
  const rows = listConnections(vault, query);
  const selected = rows.find((row) => row.connection.id === selectedId) || rows[0] || null;
  selectedId = selected?.connection.id || null;
  if (!selected) detailOpen = false;
  if (revealedConnectionId !== selectedId) { revealedSecrets.clear(); revealedConnectionId = selectedId; }
  app.innerHTML = `<div class="app-shell ${vault.clients.length ? "has-connections" : ""} ${detailOpen ? "detail-screen" : ""} ${activeView === "sessions" ? "sessions-screen" : ""}">
    <header><div><h1>SSH Manager</h1><small>${vault.clients.filter((client) => client.workspaceId !== null).length} workspaces · ${rows.length} connections</small></div>
      <div class="header-actions"><button id="settings" title="Vault settings">⚙</button><button id="lock" title="Lock vault">🔒</button></div></header>
    <nav class="view-switch" aria-label="SSH Manager views"><button type="button" data-view="sessions" aria-current="${activeView === "sessions" ? "page" : "false"}">Open sessions</button><button type="button" data-view="connections" aria-current="${activeView === "connections" ? "page" : "false"}">Saved connections</button></nav>
    ${activeView === "sessions" ? renderSessions() : `<div class="toolbar"><label class="search"><span>⌕</span><input id="search" value="${escapeHtml(query)}" placeholder="Search workspaces, projects, tags…"></label><button id="add" class="primary">＋ Add</button></div>
    <div class="content"><nav class="tree">${renderTree(rows)}</nav><section class="detail">${selected ? renderDetail(selected) : renderEmpty()}</section></div>`}
  </div>`;
  bindApp();
}

function renderSessions() {
  return `<section class="sessions-view"><div class="sessions-head"><div><h2>Open SSH terminals</h2><p>Terminals launched by SSH Manager across your projects.</p></div><button id="refresh-sessions" type="button">Refresh</button></div>
    ${sessionsError ? `<div class="sessions-empty" role="alert">${escapeHtml(sessionsError)}</div>` : sessionsLoading ? `<div class="sessions-empty">Loading open terminals…</div>` : openSessions.length ?
      `<div class="sessions-list">${openSessions.map((session) => `<div class="session-row"><div class="session-info"><b>${escapeHtml(session.label)}</b><small>${escapeHtml(session.project)}</small></div><div class="session-actions"><button type="button" data-focus-session="${escapeHtml(session.id)}">Go to terminal</button>${session.tabId && session.canSendExit ? `<button type="button" class="danger" data-disconnect-session="${escapeHtml(session.tabId)}">Disconnect</button>` : ""}</div></div>`).join("")}</div>` :
      `<div class="sessions-empty"><b>No SSH Manager terminals are open</b><p>Open a saved connection to see its terminal here.</p><button type="button" data-view="connections" class="primary">Saved connections</button></div>`}
  </section>`;
}

async function refreshSessions(silent = false) {
  if (activeView !== "sessions" || !vault) return;
  if (silent && sessionsLoading) return;
  const refreshId = ++sessionsRefreshId;
  if (!silent) {
    sessionsLoading = true;
    sessionsError = "";
    renderApp();
  }
  try {
    const panes = await window.muxy.panes.list();
    const projects = await window.muxy.projects.list().catch(() => []);
    if (refreshId === sessionsRefreshId) {
      const next = listOpenSshSessions(panes, projects, vault.openSessions || []);
      const changed = JSON.stringify(next) !== JSON.stringify(openSessions) || Boolean(sessionsError);
      openSessions = next;
      sessionsError = "";
      if (silent && changed && activeView === "sessions") renderApp();
    }
  } catch (error) {
    if (refreshId === sessionsRefreshId && !silent) sessionsError = error.message || "Could not load open terminals";
  } finally {
    if (refreshId === sessionsRefreshId && !silent) {
      sessionsLoading = false;
      if (activeView === "sessions" && vault) renderApp();
    }
  }
}

function disconnectSession(tabId) {
  if (closingSessions.has(tabId)) return;
  const session = openSessions.find((item) => item.tabId === tabId && item.canSendExit);
  if (!session) { void refreshSessions(); return; }
  confirmDialog("Disconnect SSH session?", "Send exit to this terminal, then close its tab? If another program is running, it may receive exit. Other panes in the tab will also close.", async () => {
    if (closingSessions.has(tabId)) return;
    closingSessions.add(tabId);
    try {
      await closeOpenSession(window.muxy, vault, session);
      await persist().catch(() => notify("Terminal closed, but session history could not be updated", true));
      await refreshSessions();
    } catch (error) {
      notify(error.message || "Could not close SSH terminal", true);
      await refreshSessions();
    } finally { closingSessions.delete(tabId); }
  });
}

function renderTree(rows) {
  if (!vault.clients.length) return `<div class="empty small"><b>No connections yet</b><span>Add an SSH connection to a project.</span></div>`;
  const visible = new Set(rows.map((row) => row.connection.id));
  return vault.clients.map((client) => {
    const projects = client.projects.map((project) => {
      const connections = project.connections.filter((connection) => visible.has(connection.id));
      if (query && !connections.length) return "";
      return `<div class="project"><div class="project-title">${escapeHtml(project.name)}</div>${connections.map((connection) =>
        `<div class="connection-card ${selectedId === connection.id ? "active" : ""}">
          <button class="connection-row" data-select="${escapeHtml(connection.id)}" aria-label="Show ${escapeHtml(connection.label)} details">
            <span class="status-dot"></span><span><b>${escapeHtml(connection.label)}</b><small>${escapeHtml(connection.username ? `${connection.username}@${connection.host}` : connection.host)}</small></span>
            ${connection.favorite ? `<span class="favorite">★</span>` : ""}</button>
          <div class="connection-actions"><button type="button" data-connect="${escapeHtml(connection.id)}">Connect</button><button type="button" data-edit="${escapeHtml(connection.id)}">Edit</button>
            <details class="connection-options"><summary>Options</summary><div class="options-menu">
              <button type="button" data-favorite="${escapeHtml(connection.id)}">${connection.favorite ? "Remove favorite" : "Add favorite"}</button>
              <button type="button" data-copy-command="${escapeHtml(connection.id)}">Copy SSH command</button>
              <button type="button" data-duplicate="${escapeHtml(connection.id)}">Duplicate</button>
              <button type="button" data-delete="${escapeHtml(connection.id)}" class="danger">Delete</button>
            </div></details></div></div>`).join("")}</div>`;
    }).join("");
    if (query && !projects) return "";
    return `<section class="client"><div class="client-title">${escapeHtml(client.name)}<span>${client.projects.length}</span></div>${projects}</section>`;
  }).join("") || `<div class="empty small">No matches</div>`;
}

function renderDetail({ client, project, connection: c }) {
  const command = buildSshCommand(c);
  return `<button id="back-to-list" class="back-to-list" type="button">← Connections</button>
    <div class="detail-head"><div><div class="breadcrumbs">${escapeHtml(client.name)} / ${escapeHtml(project.name)}</div><h2>${escapeHtml(c.label)}</h2></div>
    <button class="star ${c.favorite ? "on" : ""}" id="favorite" title="Favorite">★</button></div>
    <div class="command"><code>${escapeHtml(command)}</code><button id="copy-command">${icon("copy")} Copy</button></div>
    <button id="open-terminal" class="primary wide">${icon("terminal")} Connect via SSH</button>
    <div class="facts">
      ${fact("Host", c.host, "copy-host")}${fact("User", c.username || "—", "copy-user")}${fact("Port", c.port)}
      ${c.remoteDirectory ? fact("Start directory", c.remoteDirectory) : ""}
      ${fact("Authentication", c.authMethod === "identity" ? "Identity file" : "Password")}
      ${c.authMethod === "identity" ? fact("Identity file", c.identityFile || "—") : ""}
      ${c.authMethod === "password" || c.password ? secretFact("Password", c.password, "copy-password") : ""}
      ${c.keyPassphrase ? secretFact("Key passphrase", c.keyPassphrase, "copy-passphrase") : ""}
      ${c.proxyJump?.enabled ? fact("ProxyJump", `${c.proxyJump.username ? `${c.proxyJump.username}@` : ""}${c.proxyJump.host}:${c.proxyJump.port}`) : ""}
    </div>
    ${c.tags.length ? `<div class="tags">${c.tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</div>` : ""}
    ${c.notes ? `<div class="notes"><label>Notes</label><p>${escapeHtml(c.notes)}</p></div>` : ""}
    <div class="meta">${c.lastUsedAt ? `Last used ${new Date(c.lastUsedAt).toLocaleString()}` : "Never used"}</div>
    <footer><button id="edit">${icon("edit")} Edit</button><button id="duplicate">${icon("clone")} Duplicate</button><button id="delete" class="danger">${icon("trash")} Delete</button></footer>`;
}

function fact(label, value, copyId = "") {
  return `<div class="fact"><label>${label}</label><span>${escapeHtml(value)}</span>${copyId && value !== "—" ? `<button id="${copyId}" title="Copy ${label}">${icon("copy")}</button>` : ""}</div>`;
}
function secretFact(label, value, copyId) {
  const revealed = revealedSecrets.has(copyId);
  return `<div class="fact secret"><label>${label}</label><span>${value ? (revealed ? escapeHtml(value) : "••••••••••") : "—"}</span>${value ? `<div class="secret-actions"><button data-reveal="${copyId}" type="button" aria-label="${revealed ? "Hide" : "Show"} ${label.toLowerCase()}">${revealed ? "Hide" : "Show"}</button><button id="${copyId}" type="button" aria-label="Copy ${label.toLowerCase()}">Copy</button></div>` : ""}</div>`;
}
function renderEmpty() { return `<div class="empty"><div class="brand-mark">⌁</div><h2>Your SSH vault is empty</h2><p>Add a connection to get started.</p><button id="empty-add" class="primary">Add connection</button></div>`; }

function currentRow() { return listConnections(vault).find((row) => row.connection.id === selectedId); }
async function copyText(text, message) { await navigator.clipboard.writeText(text); notify(message); }

async function sendSavedPassword(tabId, connection) {
  if (connection.authMethod !== "password" || !connection.password) return;
  const panes = window.muxy?.panes;
  if (!panes?.list || !panes?.readScreen || !panes?.send) return;
  const deadline = Date.now() + 30000;
  const promptPattern = /(?:^|\n)[^\n]*password:\s*$/i;
  const expectedHost = connection.host.toLowerCase();
  while (Date.now() < deadline) {
    const all = await panes.list();
    const pane = all.find((item) => item.tabID === tabId || item.id === tabId);
    if (pane) {
      const screen = String(await panes.readScreen(pane.id, 12));
      const prompt = screen.match(promptPattern)?.[0] || "";
      if (prompt) {
        // A jump host can ask for a different password first. Never send the
        // destination secret unless its host appears in the prompt.
        if (!connection.proxyJump?.enabled || prompt.toLowerCase().includes(expectedHost)) {
          await panes.send(pane.id, `${connection.password}\n`);
          return;
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  notify("SSH password prompt was not detected; enter it manually", true);
}

async function labelSshPane(tabId, connection) {
  const panes = window.muxy?.panes;
  if (!panes?.list || !panes?.rename) return;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const all = await panes.list();
    const pane = all.find((item) => item.tabID === tabId || item.id === tabId);
    if (pane) {
      await panes.rename(pane.id, `${SSH_PANE_PREFIX}${connection.label.replace(/\s+/g, " ").slice(0, 40)}`);
      return pane.id;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function connectTo(row) {
  const c = row.connection;
  try {
    const command = buildSshCommand(c);
    if (!window.muxy?.tabs?.open) throw new Error("Open Terminal is available inside Muxy");
    await switchToLinkedProject(window.muxy, c);
    const tabId = await window.muxy.tabs.open({ kind: "terminal", command });
    rememberOpenSession(vault, tabId, c.label);
    c.lastUsedAt = new Date().toISOString(); await persist(); renderApp();
    const paneId = await labelSshPane(tabId, c).catch(() => { notify("Could not label the SSH tab", true); return null; });
    if (paneId) {
      rememberOpenSession(vault, tabId, c.label, paneId);
      await persist().catch(() => notify("Could not save the SSH pane ID", true));
    }
    await sendSavedPassword(tabId, c);
  } catch (error) { notify(error.message || "Unable to open terminal", true); }
}

async function toggleFavorite(row) {
  row.connection.favorite = !row.connection.favorite;
  row.connection.updatedAt = new Date().toISOString();
  await persist(); renderApp();
}

async function duplicateConnection(row) {
  const c = row.connection;
  const copy = normalizeConnection({ ...structuredClone(c), id: makeId(), label: `${c.label} copy`, createdAt: null, lastUsedAt: null });
  row.project.connections.push(copy);
  selectedId = copy.id; await persist(); renderApp(); notify("Connection duplicated");
}

function deleteConnection(row) {
  const c = row.connection;
  confirmDialog("Delete connection?", `Delete “${c.label}”? This cannot be undone.`, async () => {
    row.project.connections = row.project.connections.filter((item) => item.id !== c.id);
    selectedId = null; detailOpen = false; await persist(); renderApp();
  });
}

function bindApp() {
  document.querySelector("#lock").onclick = lock;
  document.querySelectorAll("[data-view]").forEach((button) => button.onclick = () => { activeView = button.dataset.view; detailOpen = false; renderApp(); if (activeView === "sessions") void refreshSessions(); });
  document.querySelector("#refresh-sessions")?.addEventListener("click", () => void refreshSessions());
  document.querySelectorAll("[data-focus-session]").forEach((button) => button.onclick = async () => {
    try { await window.muxy.panes.focus(button.dataset.focusSession); }
    catch (error) { notify(error.message || "Could not focus terminal", true); void refreshSessions(); }
  });
  document.querySelectorAll("[data-disconnect-session]").forEach((button) => button.onclick = () => disconnectSession(button.dataset.disconnectSession));
  document.querySelector("#search")?.addEventListener("input", (event) => { query = event.target.value; detailOpen = false; renderApp(); document.querySelector("#search")?.focus(); });
  document.querySelectorAll("[data-select]").forEach((element) => element.onclick = () => { selectedId = element.dataset.select; detailOpen = true; renderApp(); document.querySelector("#back-to-list")?.focus(); });
  const findRow = (id) => listConnections(vault).find((item) => item.connection.id === id);
  document.querySelectorAll("[data-connect]").forEach((element) => element.onclick = () => connectTo(findRow(element.dataset.connect)));
  document.querySelectorAll("[data-edit]").forEach((element) => element.onclick = () => openEditor(findRow(element.dataset.edit)));
  document.querySelectorAll("[data-favorite]").forEach((element) => element.onclick = () => toggleFavorite(findRow(element.dataset.favorite)));
  document.querySelectorAll("[data-copy-command]").forEach((element) => element.onclick = () => copyText(buildSshCommand(findRow(element.dataset.copyCommand).connection), "SSH command copied"));
  document.querySelectorAll("[data-duplicate]").forEach((element) => element.onclick = () => duplicateConnection(findRow(element.dataset.duplicate)));
  document.querySelectorAll("[data-delete]").forEach((element) => element.onclick = () => deleteConnection(findRow(element.dataset.delete)));
  document.querySelector("#add")?.addEventListener("click", () => openEditor());
  document.querySelector("#empty-add")?.addEventListener("click", () => openEditor());
  document.querySelector("#settings")?.addEventListener("click", openSettings);
  document.querySelector("#back-to-list")?.addEventListener("click", () => { detailOpen = false; renderApp(); document.querySelector(`[data-select="${CSS.escape(selectedId)}"]`)?.focus(); });
  if (activeView === "sessions") return;
  const row = currentRow(); if (!row) return;
  const c = row.connection;
  document.querySelector("#copy-command").onclick = () => copyText(buildSshCommand(c), "SSH command copied");
  document.querySelector("#copy-host")?.addEventListener("click", () => copyText(c.host, "Host copied"));
  document.querySelector("#copy-user")?.addEventListener("click", () => copyText(c.username, "Username copied"));
  document.querySelector("#copy-password")?.addEventListener("click", () => copyText(c.password, "Password copied"));
  document.querySelector("#copy-passphrase")?.addEventListener("click", () => copyText(c.keyPassphrase, "Passphrase copied"));
  document.querySelectorAll("[data-reveal]").forEach((element) => element.onclick = () => {
    const secret = element.dataset.reveal;
    const revealed = !revealedSecrets.has(secret);
    if (revealed) revealedSecrets.add(secret); else revealedSecrets.delete(secret);
    const label = secret === "copy-password" ? "password" : "key passphrase";
    element.closest(".secret").querySelector("span").textContent = revealed ? (secret === "copy-password" ? c.password : c.keyPassphrase) : "••••••••••";
    element.textContent = revealed ? "Hide" : "Show";
    element.setAttribute("aria-label", `${revealed ? "Hide" : "Show"} ${label}`);
  });
  document.querySelector("#favorite").onclick = () => toggleFavorite(row);
  document.querySelector("#edit").onclick = () => openEditor(row);
  document.querySelector("#duplicate").onclick = () => duplicateConnection(row);
  document.querySelector("#delete").onclick = () => deleteConnection(row);
  document.querySelector("#open-terminal").onclick = () => connectTo(row);
}

async function openEditor(row = null) {
  const c = row?.connection || normalizeConnection();
  let projects, workspaces;
  try {
    [projects, workspaces] = await Promise.all([window.muxy.projects.list(), window.muxy.workspaces.list()]);
  } catch (error) { notify(error.message || "Could not load Muxy projects", true); return; }
  const workspaceId = c.muxyWorkspaceId || (row?.client.workspaceId === null ? "" : row?.client.workspaceId || workspaces.find((item) => item.name === row?.client.name)?.id) || "";
  const projectId = c.muxyProjectId || projects.find((item) => item.name === row?.project.name)?.id || projects.find((item) => item.isActive)?.id || "";
  showModal(`<form id="editor" class="modal-card editor"><div class="modal-head"><div><small>${row ? "EDIT CONNECTION" : "NEW CONNECTION"}</small><h2>${row ? escapeHtml(c.label) : "Add SSH connection"}</h2></div><button type="button" data-close>×</button></div>
    <div class="form-grid"><label>Workspace (optional)<span class="select-wrap"><select name="workspace"><option value="">No workspace</option>${workspaces.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === workspaceId ? "selected" : ""}>${escapeHtml(item.name)}</option>`).join("")}</select></span></label>
    <label>Project<span class="select-wrap"><select name="project" required>${projects.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === projectId ? "selected" : ""}>${escapeHtml(item.name)}</option>`).join("")}</select></span></label></div>
    <label>Label<input name="label" required value="${escapeHtml(c.label)}"></label>
    <div class="form-grid three"><label>Host / IP<input name="host" required value="${escapeHtml(c.host)}"></label><label>Port<input name="port" type="number" min="1" max="65535" value="${c.port}"></label><label>Username<input name="username" value="${escapeHtml(c.username)}"></label></div>
    <label>Remote start directory<input name="remoteDirectory" value="${escapeHtml(c.remoteDirectory)}" placeholder="/var/www/app or ~/projects/app"><small>After login, change to this directory and open a shell.</small></label>
    <label>Authentication<span class="select-wrap"><select name="authMethod"><option value="password" ${c.authMethod === "password" ? "selected" : ""}>Password</option><option value="identity" ${c.authMethod === "identity" ? "selected" : ""}>Identity file</option></select></span></label>
    <div data-auth="password" ${c.authMethod !== "password" ? "hidden" : ""}>${secretInput("Password", "password", `value="${escapeHtml(c.password)}" autocomplete="off"`)}</div>
    <div data-auth="identity" ${c.authMethod !== "identity" ? "hidden" : ""}><label>Identity-file path<input name="identityFile" value="${escapeHtml(c.identityFile)}" placeholder="~/.ssh/id_ed25519"></label>${secretInput("Key passphrase", "keyPassphrase", `value="${escapeHtml(c.keyPassphrase)}" autocomplete="off"`)}</div>
    <fieldset><legend>ProxyJump</legend><label class="checkbox"><input name="proxyEnabled" type="checkbox" ${c.proxyJump.enabled ? "checked" : ""}> Use a jump host</label><div data-proxy-fields ${c.proxyJump.enabled ? "" : "hidden"}><div class="form-grid three"><label>Host<input name="proxyHost" value="${escapeHtml(c.proxyJump.host)}"></label><label>Port<input name="proxyPort" type="number" min="1" max="65535" value="${c.proxyJump.port}"></label><label>Username<input name="proxyUsername" value="${escapeHtml(c.proxyJump.username)}"></label></div><label>Identity-file path<input name="proxyIdentityFile" value="${escapeHtml(c.proxyJump.identityFile)}"></label></div></fieldset>
    <label>Tags<input name="tags" value="${escapeHtml(c.tags.join(", "))}" placeholder="production, database"></label><label>Notes<textarea name="notes" rows="3">${escapeHtml(c.notes)}</textarea></label>
    <div class="modal-actions"><button type="button" data-close>Cancel</button><button class="primary" type="submit">Save connection</button></div></form>`);
  const editor = document.querySelector("#editor");
  editor.elements.authMethod.onchange = () => editor.querySelectorAll("[data-auth]").forEach((section) => { section.hidden = section.dataset.auth !== editor.elements.authMethod.value; });
  editor.elements.proxyEnabled.onchange = () => { editor.querySelector("[data-proxy-fields]").hidden = !editor.elements.proxyEnabled.checked; };
  editor.onsubmit = async (event) => {
    event.preventDefault(); const data = new FormData(event.currentTarget);
    const selectedWorkspace = workspaces.find((item) => item.id === data.get("workspace"));
    const selectedProject = projects.find((item) => item.id === data.get("project"));
    if (data.get("workspace") && !selectedWorkspace) { notify("Select a valid Muxy workspace", true); return; }
    if (!selectedProject) { notify("Select a Muxy project", true); return; }
    const next = normalizeConnection({ ...c, muxyWorkspaceId: selectedWorkspace?.id || "", muxyProjectId: selectedProject.id, label: data.get("label"), host: data.get("host"), port: data.get("port"), username: data.get("username"), remoteDirectory: data.get("remoteDirectory"), authMethod: data.get("authMethod"), password: data.get("authMethod") === "password" ? data.get("password") : "", identityFile: data.get("authMethod") === "identity" ? data.get("identityFile") : "", keyPassphrase: data.get("authMethod") === "identity" ? data.get("keyPassphrase") : "", tags: data.get("tags").split(","), notes: data.get("notes"), proxyJump: { enabled: data.get("proxyEnabled") === "on", host: data.get("proxyHost"), port: data.get("proxyPort"), username: data.get("proxyUsername"), identityFile: data.get("proxyIdentityFile") } });
    const clientName = selectedWorkspace?.name || UNASSIGNED_WORKSPACE;
    let client = vault.clients.find((item) => selectedWorkspace
      ? item.workspaceId === selectedWorkspace.id || (item.workspaceId === undefined && item.name.toLowerCase() === clientName.toLowerCase())
      : item.workspaceId === null);
    if (!client) { client = { id: makeId(), name: clientName, workspaceId: selectedWorkspace?.id || null, projects: [] }; vault.clients.push(client); }
    let project = client.projects.find((item) => item.name.toLowerCase() === selectedProject.name.toLowerCase());
    if (!project) { project = { id: makeId(), name: selectedProject.name, connections: [] }; client.projects.push(project); }
    if (row) {
      row.project.connections = row.project.connections.filter((item) => item.id !== c.id);
    }
    project.connections.push(next);
    if (row && row.project !== project && !row.project.connections.length) row.client.projects = row.client.projects.filter((item) => item !== row.project);
    if (row && !row.client.projects.length) vault.clients = vault.clients.filter((item) => item !== row.client);
    selectedId = next.id; detailOpen = true; await persist(); closeModal(); renderApp(); notify("Connection saved");
  };
}

function openSettings() {
  showModal(`<div class="modal-card"><div class="modal-head"><div><small>SECURITY</small><h2>Vault settings</h2></div><button data-close>×</button></div>
    <div class="settings-list"><button id="export"><b>Export encrypted backup</b><span>Download the vault exactly as encrypted</span></button><button id="import"><b>Import encrypted backup</b><span>Replace this vault after password verification</span></button><button id="change-password"><b>Change master password</b><span>Re-encrypt the complete vault</span></button><button id="reset" class="danger"><b>Reset vault</b><span>Permanently remove all stored data</span></button></div><input id="import-file" type="file" accept="application/json,.json,.sshvault" hidden></div>`);
  document.querySelector("#export").onclick = async () => { const blob = new Blob([JSON.stringify(await readEnvelope(), null, 2)], { type: "application/json" }); const link = document.createElement("a"); link.href = URL.createObjectURL(blob); link.download = `ssh-manager-${new Date().toISOString().slice(0, 10)}.sshvault`; link.click(); URL.revokeObjectURL(link.href); notify("Encrypted backup exported"); };
  document.querySelector("#import").onclick = () => document.querySelector("#import-file").click();
  document.querySelector("#import-file").onchange = importBackupFile;
  document.querySelector("#change-password").onclick = changePassword;
  document.querySelector("#reset").onclick = () => confirmDialog("Reset the entire vault?", "All clients, projects, connections, notes, and secrets will be permanently removed. Type RESET to confirm.", () => {}, true);
}

async function importBackupFile(event) {
  const file = event.target.files?.[0]; if (!file) return;
  try {
    const imported = JSON.parse(await file.text()); if (!validateEnvelope(imported)) throw new Error("Not a valid encrypted SSH Manager backup");
    showPrompt("Unlock imported backup", "Enter the backup's master password.", async (password) => {
      const importedVault = await decryptVault(imported, password); await writeEnvelope(imported); vault = importedVault; masterPassword = password; await rememberPassword(password).catch(() => notify("Session unlock unavailable; unlock again when reopened", true)); closeModal(); renderApp(); notify("Encrypted backup imported");
    }, "password");
  } catch (error) { notify(error.message, true); }
}

function changePassword() {
  showModal(`<form id="password-form" class="modal-card"><div class="modal-head"><h2>Change master password</h2><button type="button" data-close>×</button></div>${secretInput("Current password", "current", "required")}${secretInput("New password", "next", 'minlength="10" required')}${secretInput("Confirm new password", "confirm", 'minlength="10" required')}<div class="modal-actions"><button type="button" data-close>Cancel</button><button class="primary">Change password</button></div></form>`);
  document.querySelector("#password-form").onsubmit = async (event) => { event.preventDefault(); const data = new FormData(event.currentTarget); try { await decryptVault(await readEnvelope(), data.get("current")); if (data.get("next") !== data.get("confirm")) throw new Error("New passwords do not match"); const nextPassword = data.get("next"); await writeEnvelope(await encryptVault(vault, nextPassword)); masterPassword = nextPassword; await rememberPassword(nextPassword).catch(() => notify("Session unlock unavailable; unlock again when reopened", true)); closeModal(); renderApp(); notify("Master password changed"); } catch (error) { notify(error.message, true); } };
}

function showPrompt(title, text, callback, type = "text") { showModal(`<form id="prompt" class="modal-card"><div class="modal-head"><h2>${escapeHtml(title)}</h2><button type="button" data-close>×</button></div><p>${escapeHtml(text)}</p>${type === "password" ? secretInput("Password", "value", "required autofocus") : `<input name="value" type="${type}" required autofocus>`}<div class="modal-actions"><button type="button" data-close>Cancel</button><button class="primary">Continue</button></div></form>`); document.querySelector("#prompt").onsubmit = async (event) => { event.preventDefault(); try { await callback(new FormData(event.currentTarget).get("value")); } catch (error) { notify(error.message, true); } }; }
function confirmDialog(title, text, callback, requireReset = false) { showModal(`<form id="confirm" class="modal-card"><div class="modal-head"><h2>${escapeHtml(title)}</h2><button type="button" data-close>×</button></div><p>${escapeHtml(text)}</p>${requireReset ? `<input name="confirmation" placeholder="RESET" autocomplete="off">` : ""}<div class="modal-actions"><button type="button" data-close>Cancel</button><button class="danger-solid">Confirm</button></div></form>`); document.querySelector("#confirm").onsubmit = async (event) => { event.preventDefault(); if (requireReset && new FormData(event.currentTarget).get("confirmation") !== "RESET") return notify("Type RESET exactly", true); if (requireReset) { await deleteEnvelope(); closeModal(); lock(); notify("Vault reset"); } else { await callback(); closeModal(); } }; }
function showModal(html) { closeModal(); document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop">${html}</div>`); const modal = document.querySelector(".modal-backdrop"); bindSecretToggles(modal); modal.querySelectorAll("[data-close]").forEach((button) => button.onclick = closeModal); }
function closeModal() { document.querySelector(".modal-backdrop")?.remove(); }

const sessionsPoll = setInterval(() => void refreshSessions(true), 5000);
window.addEventListener("pagehide", () => { clearInterval(sessionsPoll); vault = null; masterPassword = ""; });
window.addEventListener("beforeunload", () => { vault = null; masterPassword = ""; });
document.addEventListener("keydown", (event) => { if (event.key === "Escape") closeModal(); });
app.innerHTML = `<section class="auth-shell"><h1>SSH Manager</h1><p>Opening vault…</p></section>`;
void restoreSession().catch(() => false).then((restored) => { if (!restored) return renderLocked(); });
