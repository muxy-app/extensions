import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { COLLECT_SCRIPT } from "../dist/src/collect.js";
import { parseCollect } from "../dist/src/scan.js";

const collector = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "collect.pl");
const base = realpathSync(mkdtempSync(join(tmpdir(), "agent-ids-collect-")));
const started = [];
after(() => {
  for (const pid of started) spawnSync("/bin/kill", ["-9", String(pid)]);
  rmSync(base, { recursive: true, force: true });
});

function folder(...parts) {
  const path = join(base, ...parts);
  mkdirSync(path, { recursive: true });
  return path;
}

function records(output, kind) {
  return output.split("\n").filter((line) => line.startsWith(`${kind}\t`)).map((line) => line.split("\t"));
}

const H = (c) => c.repeat(32);
const LOCAL = H("a");
const SESSION = "9007199254740993";
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";
const UPPER = "A1234567-B123-4123-8123-C123456789AB";
const canary = randomBytes(16).toString("hex");
const promptCanary = randomBytes(8).toString("hex");
const KEEP = "setTimeout(() => {}, 60000)";

function start(program, args, env, options = {}) {
  const child = spawn(program, args, { env: { PATH: "/usr/bin:/bin", ...env }, stdio: "ignore", ...options });
  started.push(child.pid);
  return child.pid;
}

const bin = folder("Muxy.app", "Contents", "MacOS");
symlinkSync(process.execPath, join(bin, "claude"));
symlinkSync(process.execPath, join(bin, "codex"));
symlinkSync("/usr/bin/script", join(bin, "muxy-server"));
// The muxy program next to the server. Like the real one, it uses the profile in MUXY_DIR
// and does not accept an empty value. It prints what the server of the profile says.
const callsFile = join(base, "muxy-calls");
const downFile = join(base, "muxy-down");
writeFileSync(
  join(bin, "muxy"),
  `#!/bin/sh
echo "$MUXY_DIR|$*" >> '${callsFile}'
[ -n "$MUXY_DIR" ] || exit 1
case "$*" in
  "server status --json") [ ! -e '${downFile}' ] && echo '{}' ;;
  "activity list --json") exec /bin/cat "$MUXY_DIR/activity.json" ;;
  *) exit 1 ;;
esac
`,
  { mode: 0o755 },
);
// A muxy-server outside an app bundle, with another program called muxy next to it.
const loose = folder("loose");
symlinkSync("/usr/bin/script", join(loose, "muxy-server"));
writeFileSync(join(loose, "muxy"), `#!/bin/sh\necho "loose|$*" >> '${callsFile}'\n[ "$1" = activity ] && echo '{"agents":[{"session":"8890","provider":"Claude"}]}'\nexit 0\n`, { mode: 0o755 });
const secondProfile = folder("second profile");
const writeActivity = (file, agents) => writeFileSync(file, JSON.stringify({ revision: 1, agents: agents.map(([session, provider]) => ({ session, project: H("9"), provider, state: "idle" })), events: [{ session: "5555", provider: "Claude" }] }));
const claude = join(bin, "claude");
const codex = join(bin, "codex");
const home = folder("home");
const config = folder("config", "sessions").replace(/\/sessions$/, "");
const linkedConfig = folder("linked-config");
symlinkSync(folder("elsewhere", "sessions"), join(linkedConfig, "sessions"));
const spaced = folder("with space", "sessions").replace(/\/sessions$/, "");
const env = { MUXY_SESSION_ID: SESSION, MUXY_SERVER_ID: LOCAL, CLAUDE_CONFIG_DIR: config, HOME: home, SECRET_CANARY: canary };
// A script file, so that the launch fixture has only options that Claude Code knows.
const keepScript = join(base, "keep.js");
writeFileSync(keepScript, KEEP);
const claudeArgs = (...extra) => ["-e", KEEP, `PROMPT ${promptCanary}`, "--private-token", ...extra];

// Muxy data: one good profile, one too large (MUXY_DIR), one symlinked state file.
const profile = folder("home", "Library", "Application Support", "Muxy 2");
const activityFile = join(profile, "activity.json");
const activity = (agents) => writeActivity(activityFile, agents);
writeFileSync(
  join(profile, "desktop-state.json"),
  `{"version":3,"servers":{"${H("1")}":{"identity":"${LOCAL}"}},"projects":[{"id":"${H("p")}","server_id":"${H("1")}",` +
    `"tabs":[{"id":"${H("b")}","panes":[{"id":"${H("c")}","content":{"type":"terminal","session":${SESSION}}},` +
    `{"id":"${H("e")}","content":{"type":"browser","url":"https://x/?token=${canary}"}}]}]}]}`,
);
writeFileSync(join(folder("home", "Library", "Application Support", "Muxy 2", "sessions"), "catalog.json"), `{"server":"${LOCAL}"}`);
const devProfile = folder("home", "Library", "Application Support", "Muxy Dev");
symlinkSync(join(profile, "desktop-state.json"), join(devProfile, "desktop-state.json"));
const bigProfile = folder(`big-profile-${randomBytes(4).toString("hex")}`);
writeFileSync(join(bigProfile, "desktop-state.json"), "x".repeat(2097153));

// A prompt that starts with the name of a Codex command, as a script file that Node can run.
const promptFolder = folder("prompt");
writeFileSync(join(promptFolder, "a bug in login"), KEEP);
const serverFolder = folder("server");
writeFileSync(join(serverFolder, "app-server"), KEEP);

// The program that a Muxy server starts in a new terminal. It starts each fixture
// in that terminal, as a shell does, and writes the process IDs to a file.
const launcher = join(base, "launcher.js");
writeFileSync(
  launcher,
  `const { spawn } = require("child_process"), fs = require("fs");
   const pids = {};
   for (const [name, spec] of Object.entries(JSON.parse(fs.readFileSync(process.argv[2], "utf8"))))
     pids[name] = spawn(spec.program, spec.args, { env: { PATH: "/usr/bin:/bin", ...spec.env }, cwd: spec.cwd, stdio: "ignore" }).pid;
   fs.writeFileSync(process.argv[3] + ".new", JSON.stringify({ shell: process.pid, pids }));
   fs.renameSync(process.argv[3] + ".new", process.argv[3]);
   ${KEEP};`,
);
// Starts a program as its child, for a chain of three agents.
const chain = join(folder("chain"), "exec");
writeFileSync(chain, `process.on("SIGUSR1", () => process.execve(process.execPath, [process.execPath, "-e", ${JSON.stringify(KEEP)}], process.env));
   require("child_process").spawn(${JSON.stringify(codex)}, [${JSON.stringify(keepScript)}], { stdio: "ignore" }); ${KEEP};`);
const chainTop = join(base, "chain-top.js");
writeFileSync(chainTop, `require("child_process").spawn(${JSON.stringify(codex)}, ["exec"], { cwd: ${JSON.stringify(dirname(chain))}, stdio: "ignore" }); ${KEEP};`);
// The same with two batch programs.
const chainUpper = join(folder("chain-upper"), "exec");
writeFileSync(chainUpper, `process.on("SIGUSR1", () => process.execve(process.execPath, [process.execPath, "-e", ${JSON.stringify(KEEP)}], process.env));
   require("child_process").spawn(${JSON.stringify(codex)}, ["exec"], { cwd: ${JSON.stringify(dirname(chain))}, stdio: "ignore" }); ${KEEP};`);
const chainLong = join(base, "chain-long.js");
writeFileSync(chainLong, `require("child_process").spawn(${JSON.stringify(codex)}, ["exec"], { cwd: ${JSON.stringify(dirname(chainUpper))}, stdio: "ignore" }); ${KEEP};`);
// Starts a program below itself, through "depth" more processes.
const nest = join(base, "nest.js");
writeFileSync(
  nest,
  `const { spawn } = require("child_process");
   const [depth, ...command] = process.argv.slice(2);
   if (depth === "0") spawn(command[0], command.slice(1), { stdio: "ignore" });
   else spawn(process.execPath, [__filename, String(depth - 1), ...command], { stdio: "ignore" });
   ${KEEP};`,
);

const spec = (program, args, env, extra = {}) => ({ program, args, env, ...extra });
const [NESTED, OUTSIDE, DEEP, TWIN, ALONE, MIXED1, MIXED2, CHAIN, LONG] = ["777", "888", "999", "1111", "2222", "3333", "4444", "5555", "6666"];
const [BACK, SECOND, SECOND_CODEX, LOOSE, NO_SOCKET] = ["7777", "8888", "8889", "8890", "8891"];
const withSession = (session) => ({ ...env, MUXY_SESSION_ID: session });
const keepAgent = (session) => spec(claude, ["-e", KEEP], withSession(session));
const specs = {
  ok: spec(claude, claudeArgs(), env),
  launch: spec(claude, [keepScript, "--resume", U2], env),
  unknownOption: spec(claude, claudeArgs("--resume", U2), env),
  print: spec(claude, claudeArgs("-p"), env),
  symlinkToFifo: spec(claude, claudeArgs(), env),
  fifo: spec(claude, claudeArgs(), env),
  directory: spec(claude, claudeArgs(), env),
  large: spec(claude, claudeArgs(), env),
  missing: spec(claude, claudeArgs(), env),
  badId: spec(claude, claudeArgs(), env),
  notInteractive: spec(claude, claudeArgs(), env),
  otherProcess: spec(claude, claudeArgs(), env),
  badJson: spec(claude, claudeArgs(), env),
  stale: spec(claude, claudeArgs(), env),
  sameSecond: spec(claude, claudeArgs(), env),
  linkedSessions: spec(claude, claudeArgs(), { ...env, CLAUDE_CONFIG_DIR: linkedConfig }),
  spacedConfig: spec(claude, claudeArgs(), { ...env, CLAUDE_CONFIG_DIR: spaced }),
  relativeConfig: spec(claude, claudeArgs(), { ...env, CLAUDE_CONFIG_DIR: "relative/config" }),
  noServer: spec(claude, claudeArgs(), { ...env, MUXY_SERVER_ID: "not-hex" }),
  codexPrompt: spec(codex, ["a bug in login"], env, { cwd: promptFolder }),
  server: spec(codex, ["app-server"], env, { cwd: serverFolder }),
  fake: spec(claude, ["-e", KEEP], { HOME: home, FAKE: `x MUXY_SESSION_ID=${SESSION} MUXY_SERVER_ID=${LOCAL}` }),
  plain: spec(process.execPath, ["-e", KEEP], env),
  execs: spec(
    claude,
    ["-e", `process.on("SIGUSR1", () => process.execve(process.execPath, [process.execPath, "-e", ${JSON.stringify(KEEP)}], process.env)); ${KEEP}`],
    env,
  ),
  // A second terminal inside the Muxy terminal, as tmux makes one.
  nested: spec("/usr/bin/script", ["-q", "/dev/null", claude, "-e", KEEP], { ...env, MUXY_SESSION_ID: NESTED }),
  noStart: spec(claude, claudeArgs(), env),
  sameStart: spec(claude, claudeArgs(), env),
  wrongStart: spec(claude, claudeArgs(), env),
  listStart: spec(claude, claudeArgs(), env),
  upperId: spec(claude, claudeArgs(), env),
  nodeClaude: spec(process.execPath, ["-e", KEEP], env),
  badSession: spec(claude, ["-e", KEEP], { ...env, MUXY_SESSION_ID: "007" }),
};
// Starts a Muxy terminal with these programs in it.
let terminals = 0;
async function terminal(programs, { folder: serverFolder = bin, socket = ["--socket", join(profile, "server.sock")] } = {}) {
  terminals += 1;
  const [input, result] = [join(base, `specs-${terminals}.json`), join(base, `pids-${terminals}.json`)];
  writeFileSync(input, JSON.stringify(programs));
  start(join(serverFolder, "muxy-server"), ["-q", "/dev/null", process.execPath, launcher, input, result, ...socket], {});
  for (let i = 0; i < 100 && !existsSync(result); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  const made = JSON.parse(readFileSync(result, "utf8"));
  started.push(made.shell, ...Object.values(made.pids));
  return made;
}
const { shell, pids } = await terminal(specs);
const deepTerminal = await terminal({ deep: spec(process.execPath, [nest, "1", claude, "-e", KEEP], withSession(DEEP)) });
pids.deep = deepTerminal.pids.deep;
// A screen program, below it a batch program, below it a screen program.
const chained = (await terminal({ top: spec(codex, [chainTop], withSession(CHAIN)) })).pids;
const long = (await terminal({ top: spec(codex, [chainLong], withSession(LONG)) })).pids;
// The Muxy values of one pane in two terminals: an agent in one, any program in the other.
const twin = (await terminal({ agent: keepAgent(TWIN) })).pids;
const other = (await terminal({ program: spec(process.execPath, ["-e", KEEP], withSession(TWIN)), agent: keepAgent(TWIN) })).pids;
// The Muxy values of two panes in one terminal.
const mixed = (await terminal({ first: keepAgent(MIXED1), second: keepAgent(MIXED2) })).pids;
// An agent that is not in the foreground of its terminal, as after Ctrl+Z.
const inBackground = (program, args) => ["-e", "setpgrp(0, 0); exec { $ARGV[0] } @ARGV", program, ...args];
const back = (await terminal({ front: keepAgent(BACK), suspended: spec("/usr/bin/perl", inBackground(codex, [keepScript]), withSession(BACK)) })).pids;
// A second server, for another profile. It also has an agent without Muxy values.
const second = { socket: ["--socket", join(secondProfile, "server.sock")] };
const secondAgents = { claude: await terminal({ agent: keepAgent(SECOND) }, second), codex: await terminal({ agent: spec(codex, [keepScript], withSession(SECOND_CODEX)) }, second) };
const noValues = await terminal({ agent: spec(codex, [keepScript], { HOME: home }), suspended: spec("/usr/bin/perl", inBackground(claude, [keepScript]), { HOME: home }) }, second);
await terminal({ agent: keepAgent(LOOSE) }, { folder: loose });
await terminal({ agent: keepAgent(NO_SOCKET) }, { socket: [] });
// Starts a program with the values of the "alone" pane when the file "late" appears.
const late = join(base, "late.js");
writeFileSync(
  late,
  `const { spawn } = require("child_process"), fs = require("fs");
   const timer = setInterval(() => {
     if (!fs.existsSync(${JSON.stringify(join(base, "late"))})) return;
     clearInterval(timer);
     const child = spawn(process.execPath, ["-e", ${JSON.stringify(KEEP)}], { env: { ...process.env, MUXY_SESSION_ID: "${"$"}{process.env.LATE_SESSION}" }, stdio: "ignore" });
     fs.writeFileSync(${JSON.stringify(join(base, "pids-late.new"))}, JSON.stringify({ pid: child.pid }));
     setTimeout(() => fs.renameSync(${JSON.stringify(join(base, "pids-late.new"))}, ${JSON.stringify(join(base, "pids-late.json"))}), 300);
   }, 50);
   ${KEEP};`.replace('"${process.env.LATE_SESSION}"', "process.env.LATE_SESSION"),
);
await terminal({ late: spec(process.execPath, [late], { LATE_SESSION: ALONE }) });
const alone = (await terminal({ agent: keepAgent(ALONE), program: spec(process.execPath, ["-e", KEEP], withSession(ALONE)) })).pids;
// The same values in the environment, but no Muxy terminal.
const outside = start(claude, ["-e", KEEP], withSession(OUTSIDE), { detached: true });

const sessions = join(config, "sessions");
// The process start that Claude Code writes: the start time from ps, in UTC.
const utcStart = (pid) => spawnSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { env: { TZ: "UTC", LC_ALL: "C" }, encoding: "utf8" }).stdout.trim();
const sessionFile = (pid, body) => writeFileSync(join(sessions, `${pid}.json`), body);
sessionFile(pids.ok, `{\n  "pid": ${pids.ok},\n  "sessionId": "${U1}",\n  "kind": "interactive",\n  "procStart": "${utcStart(pids.ok)}",\n  "cwd": "/tmp/${canary}"\n}\n`);
sessionFile(pids.badId, `{"pid": ${pids.badId}, "sessionId": "${canary}\\tX", "kind": "interactive", "procStart": "${utcStart(pids.badId)}"}`);
sessionFile(pids.notInteractive, `{"pid": ${pids.notInteractive}, "sessionId": "${U1}", "kind": "${canary}", "procStart": "${utcStart(pids.notInteractive)}"}`);
sessionFile(pids.otherProcess, `{"pid": 1, "sessionId": "${U1}", "kind": "interactive"}`);
sessionFile(pids.badJson, `${canary} not json`);
sessionFile(pids.stale, `{"pid": ${pids.stale}, "sessionId": "${U1}", "kind": "interactive", "procStart": "${utcStart(pids.stale)}"}`);
const hourAgo = Date.now() / 1000 - 3600;
utimesSync(join(sessions, `${pids.stale}.json`), hourAgo, hourAgo);
// A file from an earlier process in the same second as the process start: its
// modification time is after the whole second of the start but before the start.
const exactStart = Number(
  spawnSync("/usr/bin/perl", ["-e", `do ${JSON.stringify(collector)} or die; print start_time(${pids.sameSecond});`], { encoding: "utf8" }).stdout,
);
// Checked in a test below, not here: a failure at this level would stop the file
// before the cleanup is registered, and the fixture processes would stay.
const fraction = exactStart - Math.floor(exactStart);
const earlierSameSecond = Math.floor(exactStart) + fraction / 2;
sessionFile(pids.sameSecond, `{"pid": ${pids.sameSecond}, "sessionId": "${U1}", "kind": "interactive", "procStart": "${utcStart(pids.sameSecond)}"}`);
utimesSync(join(sessions, `${pids.sameSecond}.json`), earlierSameSecond, earlierSameSecond);
const withStart = (pid, value) => sessionFile(pid, JSON.stringify({ pid, sessionId: U3, kind: "interactive", procStart: value }));
withStart(pids.noStart, undefined);
withStart(pids.sameStart, utcStart(pids.sameStart));
withStart(pids.wrongStart, "Mon Nov  2 18:44:25 2026");
withStart(pids.listStart, [utcStart(pids.listStart)]);
sessionFile(pids.nodeClaude, JSON.stringify({ pid: pids.nodeClaude, sessionId: U2, kind: "interactive", procStart: utcStart(pids.nodeClaude) }));
sessionFile(pids.upperId, JSON.stringify({ pid: pids.upperId, sessionId: UPPER, kind: "interactive", procStart: utcStart(pids.upperId) }));
sessionFile(pids.large, `{"pad":"${"x".repeat(70000)}"}`);
writeFileSync(join(spaced, "sessions", `${pids.spacedConfig}.json`), `{"pid": ${pids.spacedConfig}, "sessionId": "${U3}", "kind": "interactive", "procStart": "${utcStart(pids.spacedConfig)}"}`);
mkdirSync(join(sessions, `${pids.directory}.json`));

// A FIFO writer blocks until a reader opens the FIFO. If the collector opens it, the marker file appears.
function fifoWithWriter(path, marker) {
  assert.equal(spawnSync("/usr/bin/mkfifo", [path]).status, 0);
  start(process.execPath, ["-e", `require("fs").openSync(${JSON.stringify(path)}, "w"); require("fs").writeFileSync(${JSON.stringify(marker)}, "opened")`], {});
}
const markers = { trap: join(base, "trap-opened"), fifo: join(base, "fifo-opened") };
fifoWithWriter(join(base, "trap"), markers.trap);
symlinkSync(join(base, "trap"), join(sessions, `${pids.symlinkToFifo}.json`));
fifoWithWriter(join(sessions, `${pids.fifo}.json`), markers.fifo);

const ACTIVITY = [[SESSION, "Claude"], [DEEP, "Codex"], [MIXED1, "Pi"], [TWIN, "Claude"], ["123456", "Claude"], [SECOND, "Codex"], [LOOSE, "Claude"], [NO_SOCKET, "Claude"]];
activity(ACTIVITY);
writeActivity(join(secondProfile, "activity.json"), [[SECOND, "Claude"], [SECOND_CODEX, "Codex"], [SESSION, "Codex"]]);
await new Promise((resolve) => setTimeout(resolve, 800));
const collectEnv = { HOME: home, MUXY_DIR: bigProfile, PATH: "/usr/bin:/bin" };
const run = spawnSync("/bin/sh", ["-c", COLLECT_SCRIPT], { env: collectEnv, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 30000 });
const output = run.stdout ?? "";
const raw = spawnSync("/usr/bin/perl", ["-e", readFileSync(collector, "utf8")], { env: collectEnv, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 30000 });
const processes = spawnSync("/bin/ps", ["-A", "-o", "pid=,ppid=,tty=,comm="], { encoding: "utf8" }).stdout
  .trim().split("\n").map((line) => line.trim().split(/\s+/)).map(([pid, ppid, tty, comm]) => ({ pid: Number(pid), ppid: Number(ppid), tty, comm }));
const childOf = (pid) => processes.find((item) => item.ppid === pid);
const nestedAgent = childOf(pids.nested);
const deepMiddle = childOf(pids.deep);
const deepAgent = childOf(deepMiddle?.pid);
started.push(...[nestedAgent, deepMiddle, deepAgent].filter(Boolean).map((item) => item.pid));
const ours = new Set(Object.values(pids).map(String));

test("the built collector finishes, exits with 0, and the Perl source writes nothing to stderr", () => {
  assert.equal(run.status, 0, "the collector did not finish");
  const lines = output.trimEnd().split("\n");
  assert.equal(lines[0], "V\t5");
  assert.equal(lines.at(-1), "Z\tend");
  assert.equal(raw.status, 0);
  // Other Muxy terminals of this computer can be in the list. Their muxy program writes its own errors.
  assert.equal(raw.stderr.split("\n").filter((line) => !line.startsWith("muxy: ")).join(""), "");
});

test("control: ps shows the canaries to the collector, so the leak tests are real", () => {
  const ps = spawnSync("/bin/ps", ["-ww", "-E", "-o", "command=", "-p", String(pids.ok)], { encoding: "utf8" });
  assert.ok(ps.stdout.includes(canary));
  assert.ok(ps.stdout.includes(promptCanary));
});

test("no environment value, prompt word, file content, file name, URL or profile path leaves the collector", () => {
  for (const [name, value] of [["environment, URL or file", canary], ["prompt", promptCanary], ["MUXY_DIR path", bigProfile]]) {
    assert.ok(!output.includes(value), `the ${name} canary is in the output`);
  }
  assert.ok(!output.includes("--private-token"));
  assert.ok(!output.includes("PROMPT"));
});

test("no FIFO is opened, also through a symlink", async () => {
  assert.equal(existsSync(markers.trap), false, "the symlinked FIFO was opened");
  assert.equal(existsSync(markers.fifo), false, "the FIFO was opened");
  // Control: when a reader opens the FIFO, the marker appears. So the check above is real.
  const fd = openSync(join(base, "trap"), constants.O_RDONLY | constants.O_NONBLOCK);
  for (let i = 0; i < 40 && !existsSync(markers.trap); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  closeSync(fd);
  assert.equal(existsSync(markers.trap), true, "control: the writer did not see the reader");
});

test("profiles get an index and a status, and only the pane map", () => {
  assert.deepEqual(records(output, "D"), [["D", "1", "too-large"], ["D", "2", "ok"], ["D", "3", "not-a-file"]]);
  assert.deepEqual(records(output, "I"), [["I", "2", LOCAL]]);
  assert.deepEqual(records(output, "M"), [["M", "2", H("c"), H("b"), LOCAL, SESSION]]);
});

test("agent records carry only the session, the computer ID, the role and a launch-time ID", () => {
  const agents = new Map(records(output, "A").filter((row) => ours.has(row[2])).map((row) => [Number(row[2]), row]));
  const expected = Object.keys(pids).filter((key) => !["fake", "plain", "nested", "server", "badSession"].includes(key)).map((key) => pids[key]);
  expected.splice(expected.indexOf(pids.deep), 1);
  assert.deepEqual([...agents.keys()].sort(), expected.sort());
  assert.deepEqual(agents.get(pids.ok), ["A", "claude", String(pids.ok), "-", SESSION, LOCAL, "screen", "-"]);
  for (const key of ["launch", "unknownOption", "print"]) assert.deepEqual(agents.get(pids[key]).slice(6), ["screen", "-"], "no Claude command line gives an ID");
  assert.deepEqual(agents.get(pids.nodeClaude).slice(1, 2).concat(agents.get(pids.nodeClaude).slice(6)), ["claude", "screen", "-"]);
  assert.equal(agents.get(pids.noServer)[5], "-");
  assert.deepEqual(agents.get(pids.codexPrompt).slice(1, 2).concat(agents.get(pids.codexPrompt).slice(6)), ["codex", "screen", "-"]);
});

test("an agent counts only in a terminal that a Muxy server started", () => {
  const sessions = new Set(records(output, "A").map((row) => row[4]));
  const tty = (pid) => processes.find((item) => item.pid === pid)?.tty;
  assert.ok(tty(shell).startsWith("tty"), "control: the Muxy terminal has a tty");
  assert.equal(tty(pids.ok), tty(shell), "control: the agent is in the Muxy terminal");
  assert.ok(nestedAgent.comm.endsWith("/claude") && nestedAgent.tty.startsWith("tty") && nestedAgent.tty !== tty(shell), "control: the nested agent has its own tty");
  assert.equal(tty(outside), "??", "control: the outside agent has no tty");
  assert.ok(!sessions.has(NESTED), "an agent in a nested terminal is not in the pane");
  assert.ok(!sessions.has(OUTSIDE), "an agent outside a Muxy terminal is not in the pane");
  assert.ok(sessions.has(DEEP), "an agent below other processes in the terminal is in the pane");
});

test("the parent of an agent is the next agent above it, also across a batch program", () => {
  const rows = records(output, "A").filter((row) => row[4] === CHAIN);
  const batch = childOf(chained.top);
  const last = childOf(batch?.pid);
  started.push(batch.pid, last.pid);
  assert.deepEqual(new Map(rows.map((row) => [row[2], row[3]])), new Map([[String(chained.top), "-"], [String(last.pid), String(chained.top)]]));
});

test("an agent whose Muxy values disagree with the terminals is marked", () => {
  const marked = new Set(records(output, "W").map((row) => Number(row[1])));
  assert.ok(marked.has(twin.agent) && marked.has(other.agent), "one session in two terminals");
  assert.ok(marked.has(mixed.first) && marked.has(mixed.second), "two sessions in one terminal");
  assert.ok(!marked.has(other.program), "only agents are marked");
  assert.ok(!marked.has(alone.agent), "control: one session in one terminal, also in two programs");
  assert.ok(!marked.has(pids.ok), "control: an agent of the first terminal");
});

test("the collector prints what the Muxy server says, only for the sessions of agents", () => {
  assert.deepEqual(answers(output), {
    [SESSION]: "claude", [DEEP]: "codex", [MIXED1]: "other", [TWIN]: "claude", [SECOND]: "claude",
    [SECOND_CODEX]: "unknown", [LOOSE]: "unknown", [NO_SOCKET]: "unknown",
  });
});

test("the scan asks each server through the profile of the server, also if MUXY_DIR is empty or not set", () => {
  for (const extra of [{}, { MUXY_DIR: "" }, { MUXY_DIR: secondProfile }]) {
    rmSync(callsFile, { force: true });
    const result = spawnSync("/bin/sh", ["-c", COLLECT_SCRIPT], { env: { HOME: home, PATH: "/usr/bin:/bin", ...extra }, encoding: "utf8", timeout: 30000 });
    assert.deepEqual([answers(result.stdout)[SESSION], answers(result.stdout)[SECOND]], ["claude", "claude"], JSON.stringify(extra));
    assert.deepEqual(readFileSync(callsFile, "utf8").trim().split("\n").sort(), [profile, secondProfile].flatMap((folder) => [`${folder}|activity list --json`, `${folder}|server status --json`]).sort());
  }
});

test("if an agent has no Muxy values and its terminal is not known, no agent of that kind is confirmed", () => {
  assert.equal(answers(output)[SECOND_CODEX], "unknown");
  assert.equal(answers(output)[SECOND], "claude", "an agent of another kind");
  assert.equal(answers(output)[DEEP], "codex", "an agent of another server");
  assert.equal(answers(output)[SESSION], "claude", "an agent without values in a terminal that another program tells the session of");
  assert.ok(processes.some((item) => item.pid === noValues.pids.agent && item.tty.startsWith("tty")), "control: the agent without values is in a terminal");
  // Also if only one of the two process lists has the agent without values.
  const pid = noValues.pids.agent;
  const other = (hook) => answers(spawnSync("/usr/bin/perl", ["-e", `do ${JSON.stringify(collector)} or die($@ || $!); no warnings; my $real = \\&process_list; my $calls = 0;
    *process_list = sub { my $list = $real->(); $calls += 1; ${hook} return $list }; collect();`], { env: collectEnv, encoding: "utf8", timeout: 30000 }).stdout)[SECOND_CODEX];
  assert.equal(other(`delete $list->{${pid}};`), "codex", "control: in no list");
  assert.equal(other(`delete $list->{${pid}} if $calls == 1;`), "unknown", "only in the second list");
  assert.equal(other(`delete $list->{${pid}} if $calls == 2;`), "unknown", "only in the first list");
  process.kill(pid, "SIGKILL");
  assert.equal(answers(hookedRun("1;").stdout)[SECOND_CODEX], "codex", "control: without that agent");
});

test("an agent that is not in the foreground of its terminal is not an agent of the pane", () => {
  const agents = records(output, "A").filter((row) => row[4] === BACK).map((row) => Number(row[2]));
  assert.deepEqual(agents, [back.front]);
  const item = processes.find(({ pid }) => pid === back.suspended);
  assert.ok(item.comm.endsWith("/codex") && item.tty === processes.find(({ pid }) => pid === back.front).tty, "control: it is in the same terminal");
});

test("an agent that leaves the foreground during the scan is marked changed", () => {
  const hooked = hookedRun(`no warnings; my $real = \\&process_list; *process_list = sub { my $list = $real->(); $list->{${back.front}}{front} = 0; return $list };`);
  assert.equal(hooked.status, 0, hooked.stderr);
  assert.deepEqual(records(hooked.stdout, "R").filter((row) => row[1] === String(back.front)), [["R", String(back.front)]]);
});

test("without a valid answer from its Muxy server an agent is marked unknown", () => {
  const good = readFileSync(activityFile, "utf8");
  const answer = () => {
    const run = hookedRun("1;");
    assert.equal(run.status, 0);
    assert.ok(run.stdout.endsWith("Z\tend\n"));
    return answers(run.stdout)[SESSION];
  };
  const calls = () => readFileSync(callsFile, "utf8").trim().split("\n").filter((line) => line.startsWith(`${profile}|`)).map((line) => line.slice(profile.length + 1));
  try {
    for (const [name, text] of Object.entries({
      "no JSON": "not json", "no list": "{}", "an agent without a session": '{"agents":[{"provider":"Claude"}]}',
      "an agent without a provider": `{"agents":[{"session":"${SESSION}"}]}`, "a bad session": '{"agents":[{"session":"0","provider":"Claude"}]}',
      "an item that is not an object": '{"agents":["x"]}',
    })) {
      writeFileSync(activityFile, text);
      assert.equal(answer(), "unknown", name);
    }
    activity([[SESSION, "Claude"], [SESSION, "Codex"]]);
    assert.equal(answer(), "other", "two answers for one session");
    activity([]);
    rmSync(callsFile);
    assert.equal(answer(), undefined, "the server sees no agent");
    assert.deepEqual(calls(), ["server status --json", "activity list --json"], "one question for all terminals of the server");
    rmSync(callsFile);
    writeFileSync(downFile, "");
    assert.equal(answer(), "unknown", "no server");
    assert.deepEqual(calls(), ["server status --json"], "a command that can start a server does not run");
    rmSync(downFile);
    renameSync(join(bin, "muxy"), join(bin, "muxy-away"));
    assert.equal(answer(), "unknown", "no muxy program");
    // Other Muxy servers of this computer can be in the list. Their muxy program writes its own errors.
    assert.equal(hookedRun("1;").stderr.split("\n").filter((line) => !line.startsWith("muxy: ")).join(""), "", "the scan does not try to start a program that is not there");
  } finally {
    rmSync(downFile, { force: true });
    if (existsSync(join(bin, "muxy-away"))) renameSync(join(bin, "muxy-away"), join(bin, "muxy"));
    writeFileSync(activityFile, good);
  }
});

test("with no terminal pane in the Muxy data of the computer, the collector does not read the processes", () => {
  const empty = folder("empty-home");
  const noPanes = folder("no-panes");
  writeFileSync(join(noPanes, "desktop-state.json"), '{"projects":[]}');
  const program = `do ${JSON.stringify(collector)} or die($@ || $!); no warnings; *process_list = sub { die "read the processes" }; collect();`;
  const run = (extra) => spawnSync("/usr/bin/perl", ["-e", program], { env: { HOME: empty, PATH: "/usr/bin:/bin", ...extra }, encoding: "utf8" });
  assert.match(run({ HOME: home }).stderr, /read the processes/, "control: with panes, the collector reads the processes");
  assert.deepEqual([run({}).status, run({}).stdout], [0, "V\t5\nZ\tend\n"]);
  const result = run({ MUXY_DIR: noPanes });
  assert.deepEqual([result.status, result.stdout], [0, "V\t5\nD\t1\tok\nI\t1\t-\nZ\tend\n"]);
});

test("the collector prints only its own record kinds, and process IDs only for agents", () => {
  const rows = output.trimEnd().split("\n").map((line) => line.split("\t"));
  assert.deepEqual([...new Set(rows.map((row) => row[0]))].sort(), ["A", "D", "G", "I", "M", "S", "V", "W", "Z"]);
  const agents = new Set(records(output, "A").map((row) => row[2]));
  for (const key of ["server", "plain"]) assert.ok(!output.split(/\s/).includes(String(pids[key])), `the process ID of ${key} is in the output`);
  for (const row of records(output, "A")) assert.ok(row[3] === "-" || agents.has(row[3]), `parent ${row[3]} is not an agent`);
  assert.equal(parseCollect(output).unknownLines, 0);
});

test("the session file reader validates each file and each field", () => {
  const status = new Map(records(output, "S").filter((row) => ours.has(row[1])).map((row) => [Number(row[1]), row.slice(2)]));
  const expected = {
    ok: ["ok", U1], launch: ["missing"], unknownOption: ["missing"], symlinkToFifo: ["symlink"], fifo: ["not-a-file"], directory: ["not-a-file"],
    large: ["too-large"], missing: ["missing"], badId: ["bad-id"], notInteractive: ["not-interactive"],
    otherProcess: ["other-process"], badJson: ["bad-json"], stale: ["stale"], sameSecond: ["stale"], linkedSessions: ["symlink"], spacedConfig: ["ok", U3],
    noStart: ["no-start"], sameStart: ["ok", U3], wrongStart: ["stale"], listStart: ["no-start"], upperId: ["ok", UPPER], nodeClaude: ["ok", U2], print: ["missing"],
    relativeConfig: ["unknown-config"], noServer: ["missing"], execs: ["missing"],
  };
  for (const [name, value] of Object.entries(expected)) assert.deepEqual(status.get(pids[name]), value, name);
  assert.equal(status.size, Object.keys(expected).length);
});

test("no process changed during the scan", () => {
  assert.deepEqual(records(output, "R").filter((row) => ours.has(row[1])), []);
});

test("a process that runs a new program during the file reads is marked changed", () => {
  const hook = `kill "USR1", ${pids.execs}; my $done = 0;
    for (1 .. 100) { my $a = procargs(${pids.execs}); if ($a && $a->{argv}[0] eq ${JSON.stringify(process.execPath)}) { $done = 1; last } select(undef, undef, undef, 0.05); }
    die "the process did not run the new program\\n" unless $done;`;
  const program = `do ${JSON.stringify(collector)} or die($@ || $!); collect(after_reads => sub { ${hook} });`;
  const hooked = spawnSync("/usr/bin/perl", ["-e", program], { env: collectEnv, encoding: "utf8", timeout: 30000 });
  assert.equal(hooked.status, 0, hooked.stderr);
  assert.ok(records(hooked.stdout, "A").some((row) => row[2] === String(pids.execs)), "the process was an agent before");
  assert.deepEqual(records(hooked.stdout, "R").filter((row) => ours.has(row[1])), [["R", String(pids.execs)]]);
});

test("the same-second fixture has a start time with a fraction of a second", () => {
  assert.ok(fraction > 0.000002, `start time ${exactStart} has a fraction of a second`);
});

// What the collector prints about the fixture sessions.
function answers(text) {
  const mine = new Set([SESSION, NESTED, OUTSIDE, DEEP, TWIN, ALONE, MIXED1, MIXED2, CHAIN, LONG, BACK, SECOND, SECOND_CODEX, LOOSE, NO_SOCKET, "123456"]);
  return Object.fromEntries(records(text, "G").map((row) => row.slice(1)).filter(([session]) => mine.has(session)));
}

function hookedRun(hook) {
  const program = `do ${JSON.stringify(collector)} or die($@ || $!); collect(after_reads => sub { ${hook} });`;
  return spawnSync("/usr/bin/perl", ["-e", program], { env: collectEnv, encoding: "utf8", timeout: 30000 });
}

test("an agent whose session file changes during the scan is marked changed", () => {
  const path = join(sessions, `${pids.ok}.json`);
  const original = readFileSync(path, "utf8");
  const changedFile = join(base, "changed-session.json");
  writeFileSync(changedFile, original.replace(U1, U2));
  const control = hookedRun("1;");
  assert.deepEqual(records(control.stdout, "R").filter((row) => ours.has(row[1])), [], "control: no change");
  const hooked = hookedRun(`system("/bin/cp", ${JSON.stringify(changedFile)}, ${JSON.stringify(path)}) == 0 or die "cp";`);
  writeFileSync(path, original);
  assert.equal(hooked.status, 0, hooked.stderr);
  assert.ok(hooked.stdout.includes(`S\t${pids.ok}\tok\t${U1}\n`), "the first read gave the first ID");
  assert.deepEqual(records(hooked.stdout, "R").filter((row) => ours.has(row[1])), [["R", String(pids.ok)]]);
});

test("an agent is marked if a batch program between it and its parent agent runs another program", () => {
  const [batch, last] = [childOf(chained.top), childOf(childOf(chained.top).pid)];
  const control = hookedRun("1;");
  assert.ok(!records(control.stdout, "R").some((row) => Number(row[1]) === last.pid), "control: no change");
  const hooked = hookedRun(`kill "USR1", ${batch.pid}; my $done = 0;
    for (1 .. 100) { my $a = procargs(${batch.pid}); if ($a && $a->{argv}[0] eq ${JSON.stringify(process.execPath)}) { $done = 1; last } select(undef, undef, undef, 0.05); }
    die "the process did not run the new program" unless $done;`);
  assert.equal(hooked.status, 0, hooked.stderr);
  assert.deepEqual(records(hooked.stdout, "R").map((row) => Number(row[1])).filter((pid) => [chained.top, last.pid].includes(pid)), [last.pid]);
});

test("an agent is marked if the upper of two batch programs above it runs another program", () => {
  const upper = childOf(long.top);
  const last = childOf(childOf(upper.pid).pid);
  started.push(upper.pid, childOf(upper.pid).pid, last.pid);
  assert.deepEqual(records(output, "A").filter((row) => row[4] === LONG).map((row) => [row[2], row[3]]).sort(), [[String(long.top), "-"], [String(last.pid), String(long.top)]].sort());
  const control = hookedRun("1;");
  assert.ok(!records(control.stdout, "R").some((row) => Number(row[1]) === last.pid), "control: no change");
  const hooked = hookedRun(`kill "USR1", ${upper.pid}; my $done = 0;
    for (1 .. 100) { my $a = procargs(${upper.pid}); if ($a && $a->{argv}[0] eq ${JSON.stringify(process.execPath)}) { $done = 1; last } select(undef, undef, undef, 0.05); }
    die "the process did not run the new program" unless $done;`);
  assert.equal(hooked.status, 0, hooked.stderr);
  assert.deepEqual(records(hooked.stdout, "R").map((row) => Number(row[1])).filter((pid) => [long.top, last.pid].includes(pid)), [last.pid]);
});

test("an agent is marked also if only the first process list shows the conflict", () => {
  const hooked = hookedRun(`kill "KILL", ${other.program}, ${other.agent}; my $done = 0;
    for (1 .. 100) { my $list = process_list() or die; if (!$list->{${other.program}} && !$list->{${other.agent}}) { $done = 1; last } select(undef, undef, undef, 0.05); }
    die "the programs did not end" unless $done;`);
  assert.equal(hooked.status, 0, hooked.stderr);
  assert.ok(records(hooked.stdout, "W").some((row) => Number(row[1]) === twin.agent));
  const control = hookedRun("1;");
  assert.ok(!records(control.stdout, "W").some((row) => Number(row[1]) === twin.agent), "control: no conflict after the programs ended");
});

test("an agent is marked also if only the second process list shows the conflict", () => {
  const control = hookedRun("1;");
  assert.ok(!records(control.stdout, "W").some((row) => Number(row[1]) === alone.agent), "control: no conflict");
  const marker = join(base, "pids-late.json");
  const hooked = hookedRun(`open(my $f, ">", ${JSON.stringify(join(base, "late"))}) or die; close($f); my $done = 0;
    for (1 .. 100) { if (-e ${JSON.stringify(marker)}) { $done = 1; last } select(undef, undef, undef, 0.05); } die "no late program" unless $done;`);
  assert.equal(hooked.status, 0, hooked.stderr);
  started.push(JSON.parse(readFileSync(marker, "utf8")).pid);
  assert.ok(records(hooked.stdout, "W").some((row) => Number(row[1]) === alone.agent));
});

test("an agent that leaves its Muxy terminal during the scan is marked changed", () => {
  const before = hookedRun("1;");
  assert.ok(records(before.stdout, "A").some((row) => row[2] === String(deepAgent.pid)), "control: the agent is in the pane");
  assert.ok(!records(before.stdout, "R").some((row) => row[1] === String(deepAgent.pid)), "control: no change");
  const hooked = hookedRun(`kill "KILL", ${pids.deep}; my $done = 0;
    for (1 .. 100) { my $list = process_list() or die; if ($list->{${deepMiddle.pid}}{ppid} == 1) { $done = 1; last } select(undef, undef, undef, 0.05); }
    die "the process did not move" unless $done; die "the agent moved" unless process_list()->{${deepAgent.pid}}{ppid} == ${deepMiddle.pid};`);
  assert.equal(hooked.status, 0, hooked.stderr);
  assert.deepEqual(records(hooked.stdout, "R").filter((row) => row[1] === String(deepAgent.pid)), [["R", String(deepAgent.pid)]]);
});

test("Perl startup variables in the environment cannot load code before the collector", () => {
  const library = folder("perl-lib");
  const marker = randomBytes(8).toString("hex");
  writeFileSync(join(library, "AgentIdsCanary.pm"), `package AgentIdsCanary; print "CANARY-${marker}\\n"; 1;\n`);
  const hostile = { ...collectEnv, PERL5OPT: "-MAgentIdsCanary", PERL5LIB: library, PERLLIB: library };
  const control = spawnSync("/usr/bin/perl", ["-e", "1"], { env: hostile, encoding: "utf8" });
  assert.ok(control.stdout.includes(`CANARY-${marker}`), "control: Perl loads the module from these variables");
  const guarded = spawnSync("/bin/sh", ["-c", COLLECT_SCRIPT], { env: hostile, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 30000 });
  assert.equal(guarded.status, 0);
  assert.ok(!guarded.stdout.includes(marker), "the built command loaded the module");
  assert.equal(guarded.stdout.split("\n")[0], "V\t5");
});
