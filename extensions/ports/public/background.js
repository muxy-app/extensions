// Ports extension background process.
//
// This process owns all `muxy.exec` calls. The panel communicates through
// extension events so UI code never executes shell commands directly.

const POLL_MS = 5000;
const KILL_REFRESH_DELAY_MS = 350;

let cache = []; // { port, pid, command, cwd, container, bind }
let server = null; // { name, address, mac } of the active project's server

function portFromName(name) {
  const idx = name.lastIndexOf(":");
  if (idx === -1) return null;

  const port = Number(name.slice(idx + 1));
  return Number.isInteger(port) && port > 0 ? port : null;
}

// `lsof -F pcn`: `p<pid>`, `c<command>`, `n<host:port>`.
function parseListeners(stdout) {
  const seen = new Map();
  let pid = null;
  let command = "";

  for (const line of stdout.split("\n")) {
    if (!line) continue;

    const tag = line[0];
    const rest = line.slice(1);

    if (tag === "p") {
      pid = Number(rest);
      command = "";
    } else if (tag === "c") {
      command = rest;
    } else if (tag === "n") {
      const port = portFromName(rest);
      if (port && pid && !seen.has(port)) {
        seen.set(port, { port, pid, command });
      }
    }
  }

  return [...seen.values()];
}

// `lsof -a -d cwd -F n -p <pids>` gives each pid's current working directory.
function parseCwds(stdout) {
  const cwds = new Map();
  let pid = null;

  for (const line of stdout.split("\n")) {
    if (!line) continue;

    const tag = line[0];
    const rest = line.slice(1);

    if (tag === "p") pid = Number(rest);
    else if (tag === "n" && pid) cwds.set(pid, rest);
  }

  return cwds;
}

async function scanMac() {
  let listenOut = "";

  try {
    const res = await muxy.exec(["lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"], {
      timeoutMs: 8000,
    });
    listenOut = res.stdout || "";
  } catch (err) {
    console.warn("ports: lsof listen scan failed", err?.message || err);
    return cache;
  }

  const records = parseListeners(listenOut);
  if (records.length === 0) return [];

  const pids = [...new Set(records.map((rec) => rec.pid).filter(Boolean))];
  let cwds = new Map();

  try {
    const res = await muxy.exec(["lsof", "-a", "-d", "cwd", "-F", "n", "-p", pids.join(",")], {
      timeoutMs: 8000,
    });
    cwds = parseCwds(res.stdout || "");
  } catch (err) {
    console.warn("ports: lsof cwd scan failed", err?.message || err);
  }

  const out = [];
  for (const rec of records) {
    const cwd = cwds.get(rec.pid) || "";
    if (cwd === "" || cwd === "/") continue;
    out.push({ ...rec, cwd });
  }

  return out;
}

// `muxy.exec` runs on the server of the active project, so everything below
// describes that server: this Mac, or a remote Muxy server (usually Linux).
async function probe() {
  const res = await muxy.exec(
    { shell: "uname -s; hostname; hostname -I 2>/dev/null; true" },
    { timeoutMs: 8000 },
  );
  const [os = "", name = "", ips = ""] = (res.stdout || "").split("\n");
  const address =
    ips.trim().split(/\s+/).find((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip)) || name.trim();

  return { name: name.trim(), address, mac: os.trim() === "Darwin" };
}

// Linux: `ss` lists the listeners (`sudo -n`, when allowed, also shows other
// users' processes). The cgroup of each pid names its Docker container and
// `docker ps` covers ports published through docker-proxy.
const LINUX_SCRIPT = [
  'S=""; sudo -n true 2>/dev/null && S="sudo -n"',
  'OUT=$($S ss -H -tlnp 2>/dev/null)',
  'echo "$OUT"',
  "echo '@@DOCKER'",
  "docker ps --no-trunc --format '{{.ID}}\\t{{.Names}}\\t{{.Ports}}' 2>/dev/null",
  "echo '@@CGROUP'",
  `echo "$OUT" | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u | while read p; do echo "$p $(grep -o '[0-9a-f]\\{64\\}' /proc/$p/cgroup 2>/dev/null | head -1)"; done`,
].join("\n");

function parseLinux(stdout) {
  const sections = { ss: [], docker: [], cgroup: [] };
  let current = "ss";

  for (const line of stdout.split("\n")) {
    if (line === "@@DOCKER") current = "docker";
    else if (line === "@@CGROUP") current = "cgroup";
    else if (line.trim()) sections[current].push(line);
  }

  const nameById = new Map();
  const nameByPort = new Map();
  for (const line of sections.docker) {
    const [id, name, ports = ""] = line.split("\t");
    if (!id || !name) continue;

    nameById.set(id, name);
    for (const m of ports.matchAll(/(?:\d+\.\d+\.\d+\.\d+|\[::\]):(\d+)(?:-(\d+))?->/g)) {
      const from = Number(m[1]);
      const to = Number(m[2] || m[1]);
      for (let port = from; port <= to && port - from < 1000; port++) nameByPort.set(port, name);
    }
  }

  const containerByPid = new Map();
  for (const line of sections.cgroup) {
    const [pid, id] = line.trim().split(/\s+/);
    if (pid && id && nameById.has(id)) containerByPid.set(Number(pid), nameById.get(id));
  }

  const seen = new Map();
  for (const line of sections.ss) {
    const local = line.trim().split(/\s+/)[3];
    const port = local && portFromName(local);
    if (!port) continue;

    const proc = line.match(/\("([^"]+)",pid=(\d+)/);
    const pid = proc ? Number(proc[2]) : 0;
    const rec = {
      port,
      pid,
      command: proc ? proc[1] : "",
      cwd: "",
      container: containerByPid.get(pid) || nameByPort.get(port) || "",
      bind: local.slice(0, local.lastIndexOf(":")),
    };

    // IPv4 and IPv6 listeners share a port: keep the one that says the most.
    const prev = seen.get(port);
    if (!prev || (!prev.pid && rec.pid) || (!prev.container && rec.container)) {
      seen.set(port, rec);
    }
  }

  return [...seen.values()];
}

async function scanLinux() {
  const res = await muxy.exec({ shell: LINUX_SCRIPT }, { timeoutMs: 15000 });
  return parseLinux(res.stdout || "");
}

async function scan() {
  try {
    server = await probe();
    return server.mac ? await scanMac() : await scanLinux();
  } catch (err) {
    console.warn("ports: scan failed", err?.message || err);
    return cache;
  }
}

async function refresh() {
  cache = await scan();
  await emitData();
}

async function emitData() {
  await muxy.events.emit("extension.ports.data", { records: cache, server });
}

const CONTAINER_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

// One entry per thing to stop: a container (several ports can share one), or a pid.
function targetRecords(payload) {
  const requestedPorts = new Set(
    (payload?.ports || [])
      .map((port) => Number(port))
      .filter((port) => Number.isInteger(port) && port > 0),
  );
  const requestedPids = new Set(
    (payload?.pids || [])
      .map((pid) => Number(pid))
      .filter((pid) => Number.isInteger(pid) && pid > 0),
  );
  const targets = new Map();

  for (const rec of cache) {
    if (!requestedPorts.has(rec.port) && !requestedPids.has(rec.pid)) continue;
    targets.set(rec.container ? `c:${rec.container}` : `p:${rec.pid}:${rec.port}`, rec);
  }

  return [...targets.values()];
}

async function stopRecord(rec) {
  if (rec.container) {
    if (!CONTAINER_RE.test(rec.container)) throw new Error(`bad container name ${rec.container}`);
    await muxy.exec(["docker", "stop", rec.container], { timeoutMs: 30000 });
    return rec.container;
  }
  if (!rec.pid) throw new Error("process unknown (needs passwordless sudo on the server)");

  // Other users' processes (e.g. root-owned services on a Linux server) need sudo.
  const pid = String(rec.pid);
  if (server?.mac) {
    await muxy.exec(["kill", "-TERM", pid], { timeoutMs: 5000 });
  } else {
    try {
      await muxy.exec(["kill", "-TERM", pid], { timeoutMs: 5000 });
    } catch {
      await muxy.exec(["sudo", "-n", "kill", "-TERM", pid], { timeoutMs: 5000 });
    }
  }
  return rec.pid;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function killPorts(payload) {
  const killed = [];
  const failed = [];

  // `muxy.exec` follows the active project. Make sure it is still the server
  // that was listed before stopping anything on it.
  const current = await probe();
  if (current.name !== server?.name) {
    await refresh();
    throw new Error("the active project is on a different server now");
  }

  for (const rec of targetRecords(payload)) {
    try {
      killed.push(await stopRecord(rec));
    } catch (err) {
      failed.push({ pid: rec.pid, message: err?.message || String(err) });
    }
  }

  await sleep(KILL_REFRESH_DELAY_MS);
  await refresh();

  await muxy.events.emit("extension.ports.killResult", { killed, failed });
}

muxy.events.subscribe("extension.ports.request", () => {
  emitData();
});

muxy.events.subscribe("extension.ports.open", async (payload) => {
  const port = payload?.port;
  if (!port) return;

  // Open on this computer (`open` would run on the server), at the server's address.
  const host = server && !server.mac ? server.address : "localhost";

  try {
    await muxy.app.openExternal(`http://${host}:${port}`);
  } catch (err) {
    console.warn("ports: open failed", err?.message || err);
  }
});

muxy.events.subscribe("extension.ports.kill", async (payload) => {
  try {
    await killPorts(payload);
  } catch (err) {
    await muxy.events.emit("extension.ports.killResult", {
      killed: [],
      failed: [{ message: err?.message || String(err) }],
    });
  }
});

// A different project can live on a different server: rescan right away.
muxy.events.subscribe("project.switched", () => {
  cache = [];
  refresh();
});

refresh();
setInterval(refresh, POLL_MS);
