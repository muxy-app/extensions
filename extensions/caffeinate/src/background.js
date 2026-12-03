const ICON_IDLE = "cup.and.saucer";
const ICON_ACTIVE = "cup.and.saucer.fill";
const DEFAULT_SETTINGS = { defaultSession: "hours:1", startOnLaunch: false, agentBuffer: 60, notify: true };
const WATCHDOG_MS = 60 * 1000;
const HEARTBEAT_MS = 10 * 1000;
const RESTART_WINDOW_MS = 30 * 1000;

// One constant command string, so "Allow & Remember" covers every call.
const HELPER = `
# The app window is the muxy-app that isn't muxy-server's parent; the server outlives app restarts.
launcher=""
pid=$PPID
while [ -n "$pid" ] && [ "$pid" -gt 1 ]; do
  case "$(ps -p "$pid" -o comm= 2>/dev/null)" in *muxy-server) launcher=$(ps -p "$pid" -o ppid= 2>/dev/null | tr -d ' ') ;; esac
  pid=$(ps -p "$pid" -o ppid= 2>/dev/null | tr -d ' ')
done
app=""
for p in $(pgrep -x muxy-app); do [ "$p" != "$launcher" ] && app=$p; done
alive() { [ -n "$CAFF_PID" ] && ps -p "$CAFF_PID" -o comm= 2>/dev/null | grep -q caffeinate; }
case "$CAFF_ACTION" in
  start)
    set -- -i
    if [ -n "$CAFF_DISPLAY" ]; then set -- "$@" -d; fi
    if [ -n "$CAFF_SECONDS" ]; then set -- "$@" -t "$CAFF_SECONDS"; fi
    if [ -n "$CAFF_WAIT_APP" ] && [ -n "$app" ]; then set -- "$@" -w "$app"; fi
    set -m # own process group: Muxy kills the exec's group when it returns
    nohup caffeinate "$@" >/dev/null 2>&1 &
    echo "$! \${app:-0}"
    ;;
  stop)
    alive && kill "$CAFF_PID"
    echo "ok \${app:-0}"
    ;;
  probe)
    if alive; then echo "yes \${app:-0}"; else echo "no \${app:-0}"; fi
    ;;
esac
`;

// A reload or disable ends this script mid-call; swallow that instead of surfacing it as an error toast.
function guard(fn) {
  return (...args) => {
    try {
      return fn(...args);
    } catch (error) {
      if (!String(error?.message).includes("no longer active")) console.error(error);
    }
  };
}

const SUPPORTED = muxy.app.info().platform === "macos";

let session = null;
let expiryTimer = null;
let graceTimer = null;
let graceEndsAt = null;
const agentStatus = {};
let settings = { ...DEFAULT_SETTINGS, ...muxy.storage.get("settings") };

function describeSession(value) {
  const [kind, amount] = value.split(":");
  const n = Number(amount);
  if (kind === "minutes") return { mode: "timer", seconds: n * 60, label: `${n} minute${n === 1 ? "" : "s"}` };
  if (kind === "hours") return { mode: "timer", seconds: n * 3600, label: `${n} hour${n === 1 ? "" : "s"}` };
  if (kind === "app") return { mode: "app", label: "Until Muxy quits" };
  return { mode: "agents", label: "While agents work" };
}

function notify(title, body) {
  if (settings.notify) muxy.notifications.notify({ title, body });
}

function helper(action, env = {}) {
  let result;
  try {
    result = muxy.exec({ shell: HELPER, env: { CAFF_ACTION: action, ...env } });
  } catch (error) {
    console.error(`caffeinate ${action} failed: ${error.message}`);
    return null;
  }
  if (result.exitCode !== 0) {
    console.error(`caffeinate ${action} failed: ${result.stderr}`);
    return null;
  }
  const [first, appPid] = result.stdout.trim().split(/\s+/);
  return { first, appPid: Number(appPid) || null };
}

function isAlive(pid) {
  if (!pid) return false;
  const res = helper("probe", { CAFF_PID: String(pid) });
  return res?.first === "yes";
}

function currentAppPid() {
  return helper("probe")?.appPid ?? null;
}

function spawn() {
  let seconds = "";
  if (session.mode === "timer") {
    const remaining = Math.ceil((session.endsAt - Date.now()) / 1000);
    if (remaining <= 0) return endSession();
    seconds = String(remaining);
  }
  const res = helper("start", {
    CAFF_DISPLAY: session.allowDisplaySleep ? "" : "1",
    CAFF_SECONDS: seconds,
    CAFF_WAIT_APP: "1",
  });
  const pid = Number(res?.first);
  session.pid = pid > 0 ? pid : null;
}

function release() {
  if (session?.pid) helper("stop", { CAFF_PID: String(session.pid) });
  if (session) session.pid = null;
}

function agentsBusy() {
  return Object.values(agentStatus).filter((s) => s === "working" || s === "waiting").length;
}

function clearGrace() {
  if (graceTimer) clearTimeout(graceTimer);
  graceTimer = null;
  graceEndsAt = null;
}

function evaluateAgents() {
  if (session?.mode !== "agents") return;
  if (agentsBusy() > 0) {
    clearGrace();
    if (!session.pid) spawn();
  } else if (session.pid && !graceTimer) {
    const bufferMs = settings.agentBuffer * 1000;
    if (bufferMs <= 0) {
      release();
      return notify("Agents went idle", "Your Mac can sleep again. It stays awake again when an agent starts working.");
    }
    graceEndsAt = Date.now() + bufferMs;
    graceTimer = setTimeout(guard(() => {
      graceTimer = null;
      graceEndsAt = null;
      release();
      publish();
      notify("Agents went idle", "Your Mac can sleep again. It stays awake again when an agent starts working.");
    }), bufferMs);
  }
}

function scheduleExpiry() {
  if (expiryTimer) clearTimeout(expiryTimer);
  expiryTimer = null;
  if (session?.mode === "timer") {
    expiryTimer = setTimeout(guard(expire), Math.max(0, session.endsAt - Date.now()));
  }
}

function snapshot() {
  return {
    session,
    agents: { busy: agentsBusy(), graceEndsAt },
    settings,
    supported: SUPPORTED,
    now: Date.now(),
  };
}

function publish() {
  muxy.storage.set("session", session);
  muxy.topbar.set({ id: "caffeinate", icon: session?.pid ? ICON_ACTIVE : ICON_IDLE });
  muxy.events.emit("extension.state", snapshot());
}

function startSession({ mode, seconds, label }) {
  if (!SUPPORTED) return;
  const allowDisplaySleep = session?.allowDisplaySleep ?? false;
  if (session) release();
  clearGrace();
  session = {
    mode,
    label,
    startedAt: Date.now(),
    endsAt: mode === "timer" ? Date.now() + seconds * 1000 : null,
    allowDisplaySleep,
    pid: null,
  };
  if (mode === "agents") {
    evaluateAgents();
  } else {
    spawn();
  }
  scheduleExpiry();
  publish();
}

function expire() {
  const label = session?.label;
  endSession();
  if (label) notify("Caffeinate session ended", `${label} ${label.startsWith("1 ") ? "is" : "are"} up. Your Mac can sleep again.`);
}

function endSession() {
  release();
  clearGrace();
  session = null;
  scheduleExpiry();
  publish();
}

function setDisplaySleep(allow) {
  if (!session) return;
  session.allowDisplaySleep = allow;
  if (session.pid) {
    release();
    spawn();
  }
  publish();
}

function updateSettings(patch) {
  settings = { ...settings, ...patch };
  muxy.storage.set("settings", settings);
  publish();
}

function startDefault() {
  startSession(describeSession(settings.defaultSession));
}

function watchdog() {
  if (!session?.pid || isAlive(session.pid)) return;
  if (session.mode === "agents") {
    session.pid = null;
    clearGrace();
    evaluateAgents();
    publish();
  } else {
    endSession();
  }
}

// Muxy doesn't say whether it quit or restarted, so a launch soon after the last heartbeat counts as a restart.
function detectLaunch() {
  const appPid = currentAppPid();
  const previousAppPid = muxy.storage.get("launchAppPid");
  const lastSeen = muxy.storage.get("heartbeat") ?? 0;
  muxy.storage.set("launchAppPid", appPid);
  const launched = Boolean(appPid) && appPid !== previousAppPid;
  return { launched, restarted: launched && Date.now() - lastSeen < RESTART_WINDOW_MS };
}

function restore({ launched, restarted }) {
  session = muxy.storage.get("session");
  if (!session) return publish();

  const expired = session.mode === "timer" && session.endsAt <= Date.now();
  if (expired || (launched && !restarted)) return endSession();

  if (launched) {
    release();
  } else if (session.pid && !isAlive(session.pid)) {
    if (session.mode !== "agents") return endSession();
    session.pid = null;
  }
  if (!session.pid && session.mode !== "agents") spawn();
  evaluateAgents();
  scheduleExpiry();
  publish();
}

muxy.events.subscribe("agent.status", guard(({ worktreeID, status }) => {
  agentStatus[worktreeID] = status;
  if (session?.mode !== "agents") return;
  evaluateAgents();
  publish();
}));

muxy.events.subscribe("extension.request", guard((req) => {
  switch (req?.type) {
    case "start":
      return startSession(req);
    case "end":
      return endSession();
    case "displaySleep":
      return setDisplaySleep(Boolean(req.allow));
    case "settings":
      return updateSettings(req.patch ?? {});
    case "sync":
      watchdog();
      return muxy.events.emit("extension.state", snapshot());
  }
}));

muxy.events.subscribe("command.while-app", guard(() => startSession({ mode: "app", label: "Until Muxy quits" })));
muxy.events.subscribe("command.while-agents", guard(() => startSession({ mode: "agents", label: "While agents work" })));
muxy.events.subscribe("command.end-session", guard(endSession));

const heartbeat = guard(() => muxy.storage.set("heartbeat", Date.now()));

guard(() => {
  if (!SUPPORTED) return publish();
  for (const agent of muxy.agents.list()) agentStatus[agent.worktreeID] = agent.status;
  const launch = detectLaunch();
  restore(launch);
  if (launch.launched && !launch.restarted && settings.startOnLaunch && !session) startDefault();
  heartbeat();
})();

if (SUPPORTED) {
  setInterval(heartbeat, HEARTBEAT_MS);
  setInterval(guard(watchdog), WATCHDOG_MS);
}
