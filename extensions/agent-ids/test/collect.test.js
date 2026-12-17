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

// How many MUXY_SESSION_ID values a fixture process has in the environment that it started with. Only the count leaves Perl.
function sessionValues(pid) {
  const run = spawnSync("/usr/bin/perl", ["-e", `do ${JSON.stringify(collector)} or die; my $args = procargs(${pid}) or die "no arguments"; print scalar(grep { /\\AMUXY_SESSION_ID=/ } @{ $args->{env} });`], { encoding: "utf8" });
  return run.status === 0 && /^\d+$/.test(run.stdout) ? Number(run.stdout) : null;
}

// What lsof says about the files that a process holds open: names are escaped, as the collector reads them.
// The collector runs lsof with LC_ALL=C, which escapes every byte that is not printable ASCII.
const lsof = (...args) => spawnSync("/usr/sbin/lsof", ["-a", "-n", "-P", "-w", ...args], { env: { LC_ALL: "C" }, encoding: "utf8" }).stdout;
function heldBy(pid) {
  return lsof("-p", String(pid), "-F", "n");
}
const lsofEscaped = (path) => Buffer.from(path).toString("latin1").replace(/[^\x20-\x7e]|\\/g, (char) => (char === "\\" ? "\\\\" : `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`));
const holds = (pid, path) => heldBy(pid).split("\n").includes(`n${lsofEscaped(path)}`);

const H = (c) => c.repeat(32);
const LOCAL = H("a");
const SESSION = "9007199254740993";
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";
const [U4, U5, U6, U7, U8, U9] = ["4", "5", "6", "7", "8", "9"].map((digit) => `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`);
const UPPER = "A1234567-B123-4123-8123-C123456789AB";
const canary = randomBytes(16).toString("hex");
const promptCanary = randomBytes(8).toString("hex");
const lockCanary = randomBytes(8).toString("hex");
// The fixture processes stay for 10 minutes: this file runs for about a minute, and a process that ended early would fail the later tests.
const KEEP = "setTimeout(() => {}, 600000)";

function start(program, args, env, options = {}) {
  const child = spawn(program, args, { env: { PATH: "/usr/bin:/bin", ...env }, stdio: "ignore", ...options });
  started.push(child.pid);
  return child.pid;
}

const bin = folder("Muxy.app", "Contents", "MacOS");
symlinkSync(process.execPath, join(bin, "claude"));
symlinkSync(process.execPath, join(bin, "codex"));
// Programs that run as the shell of a terminal, and a login shell, which has a leading "-" in its name.
symlinkSync(process.execPath, join(bin, "zsh"));
symlinkSync(process.execPath, join(bin, "-zsh"));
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
  "session list --json") exec /bin/cat "$MUXY_DIR/sessions.json" ;;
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
// The folder list that the page gives on stdin. The scan prints only the index of the first folder that is the config folder of an agent.
const folderCanary = randomBytes(8).toString("hex");
const codexFolder = folder("home", `codex-${folderCanary}`);
const configLink = join(base, "config-link");
symlinkSync(config, configLink);
// Two folders with names that are not ASCII: one in the list as raw UTF-8, one with \u escapes.
const rawFolder = folder("home", "Документы");
const escapedFolder = folder("home", "café");
const escapes = (text) => text.replace(/[^\x00-\x7f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
const folderList = [folder("not-matching"), configLink, `~/codex-${folderCanary}/`, config, join(base, "missing-folder"), "~/Документы/", "~/café"];
const stdinFolders = `{"folders":[${folderList.map((entry, index) => (index === 6 ? escapes(JSON.stringify(entry)) : JSON.stringify(entry))).join(",")}]}`;
assert.ok(stdinFolders.includes("Документы") && stdinFolders.includes("caf\\u00e9") && !stdinFolders.includes("café"), "control: one entry is raw UTF-8, the other is escaped");
// A script file, so that the launch fixture has only options that Claude Code knows.
const keepScript = join(base, "keep.js");
writeFileSync(keepScript, KEEP);
const claudeArgs = (...extra) => ["-e", KEEP, `PROMPT ${promptCanary}`, "--private-token", ...extra];

// Muxy data: one good profile, one too large (MUXY_DIR), one symlinked state file.
const profile = folder("home", "Library", "Application Support", "Muxy 2");
const activityFile = join(profile, "activity.json");
const activity = (agents) => writeActivity(activityFile, agents);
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
// `codex fork <ID>` makes Node run the script "fork" of the folder that it starts in.
const forkFolder = folder("fork");
writeFileSync(join(forkFolder, "fork"), KEEP);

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
const [BACK, SECOND, SECOND_CODEX, LOOSE, NO_SOCKET, IDLE, LOGIN, BUSY, DIRECT, MAPPED] = ["7777", "8888", "8889", "8890", "8891", "9991", "9992", "9993", "9994", "9995"];
const withSession = (session) => ({ ...env, MUXY_SESSION_ID: session });
const [UCWD, SWITCH] = ["4040", "7300"];

// The folders of the panes: the starting folder of each terminal pane is a byte array in starting_directories. Some agents run in their pane's folder.
const startHere = folder(`start-${lockCanary}`);
const aloneStart = folder("start-alone");
const twinStarts = [folder("start-twin-1"), folder("start-twin-2")];
const unicodeStart = folder("\u0420\u0430\u0431\u043e\u0447\u0430\u044f \u043f\u0430\u043f\u043a\u0430 \u00e9");
const terminalPane = (id, session) => `{"id":"${id}","content":{"type":"terminal","session":${session}}}`;
// The same session in two panes with two folders, a session in no pane, a browser pane with a folder, and the main pane.
const paneStarts = { [H("c")]: startHere, [H("d")]: aloneStart, [H("f")]: twinStarts[0], [H("2")]: twinStarts[1], [H("3")]: unicodeStart, [H("e")]: `/tmp/${canary}` };
writeFileSync(
  join(profile, "desktop-state.json"),
  `{"version":3,"servers":{"${H("1")}":{"identity":"${LOCAL}"}},"projects":[{"id":"${H("p")}","server_id":"${H("1")}",` +
    `"tabs":[{"id":"${H("b")}","panes":[${[
      terminalPane(H("c"), SESSION),
      `{"id":"${H("e")}","content":{"type":"browser","url":"https://x/?token=${canary}"}}`,
      terminalPane(H("d"), ALONE), terminalPane(H("f"), TWIN), terminalPane(H("2"), TWIN), terminalPane(H("3"), UCWD),
    ].join(",")}]}]}],"starting_directories":{${Object.entries(paneStarts).map(([id, path]) => `"${id}":${JSON.stringify([...Buffer.from(path)])}`).join(",")}}}`,
);

// Codex homes with lock files and marker files. A fake Codex holds some of the locks open.
function codexHomeFolder(name, locks, markers) {
  const dir = folder(name);
  mkdirSync(join(dir, "thread-writer-locks"), { recursive: true });
  mkdirSync(join(dir, "tui-thread-reference-capabilities"), { recursive: true });
  for (const id of locks) writeFileSync(join(dir, "thread-writer-locks", `${id}.lock`), "");
  for (const id of markers) writeFileSync(join(dir, "tui-thread-reference-capabilities", id), "");
  return dir;
}
const lockFile = (dir, id) => join(dir, "thread-writer-locks", `${id}.lock`);
const locksOf = (dir, ids) => ids.map((id) => lockFile(dir, id));
// Codex homes: two held locks and one marker (and a held lock whose name is no UUID), two held locks with two markers,
// a lock with a marker that nobody holds, a home with a name that is not ASCII, and two locks for the agent that switches.
const markedHome = codexHomeFolder(`codex-marked-${lockCanary}`, [U3, U4, lockCanary], [U3]);
const manyHome = codexHomeFolder("codex-many", [U5, U6], [U5, U6]);
const noneHome = codexHomeFolder("codex-none", [U5], [U5]);
const unicodeHome = codexHomeFolder("\u041a\u043e\u0434\u0435\u043a\u0441 \u00e9", [U7], [U7]);
const switchHome = codexHomeFolder("codex-switch", [U8, U9], [U8, U9]);
// Opens each file that it gets, and keeps them open.
const holdScript = join(base, "hold.js");
writeFileSync(holdScript, `for (const path of process.argv.slice(2)) require("fs").openSync(path, "r"); ${KEEP};`);
// Holds the first file. Each SIGUSR1 makes it hold the other file instead, and writes the number of switches to a file.
const switchScript = join(base, "switch.js");
const switchFlag = join(base, "switched");
writeFileSync(
  switchScript,
  `const fs = require("fs");
   const [flag, first, second] = process.argv.slice(2);
   let held = fs.openSync(first, "r"), turn = 0;
   process.on("SIGUSR1", () => {
     const next = fs.openSync(turn % 2 === 0 ? second : first, "r");
     fs.closeSync(held);
     held = next;
     turn += 1;
     fs.writeFileSync(flag + ".new", String(turn));
     fs.renameSync(flag + ".new", flag);
   });
   ${KEEP};`,
);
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
  codexHome: spec(codex, [keepScript], { ...env, CODEX_HOME: codexFolder }),
  codexFork: spec(codex, ["fork", U3], env, { cwd: forkFolder }),
  lockMarked: spec(codex, [holdScript, ...locksOf(markedHome, [U3, U4, lockCanary])], { ...env, CODEX_HOME: markedHome }, { cwd: startHere }),
  lockMany: spec(codex, [holdScript, ...locksOf(manyHome, [U5, U6])], { ...env, CODEX_HOME: manyHome }),
  lockNone: spec(codex, [holdScript], { ...env, CODEX_HOME: noneHome }),
  lockUnicode: spec(codex, [holdScript, ...locksOf(unicodeHome, [U7])], { ...env, CODEX_HOME: unicodeHome }),
  // Holds a lock of the marked home, but its environment does not say which Codex home it has.
  lockNoHome: spec(codex, [holdScript, ...locksOf(markedHome, [U3])], { ...env, HOME: "relative" }),
  codexRaw: spec(codex, [keepScript], { ...env, CODEX_HOME: rawFolder }),
  codexEscaped: spec(codex, [keepScript], { ...env, CODEX_HOME: escapedFolder }),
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
async function terminal(programs, { folder: serverFolder = bin, socket = ["--socket", join(profile, "server.sock")], session, shell = process.execPath } = {}) {
  terminals += 1;
  const [input, result] = [join(base, `specs-${terminals}.json`), join(base, `pids-${terminals}.json`)];
  writeFileSync(input, JSON.stringify(programs));
  // The launcher is the first program of the terminal, the shell. An older Muxy gives its session to that program, and every program
  // below it has it too. Muxy 2.5.0 starts the shell with an empty environment: without `session`, only the programs that have it in
  // their own spec get a session.
  const server = start(join(serverFolder, "muxy-server"), ["-q", "/dev/null", shell, launcher, input, result, ...socket], session ? { MUXY_SESSION_ID: session } : {});
  for (let i = 0; i < 100 && !existsSync(result); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  const made = JSON.parse(readFileSync(result, "utf8"));
  started.push(made.shell, ...Object.values(made.pids));
  return { ...made, server };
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
// A shell in front, also a login shell, with a program that is not in front: idle. A shell with a program in front, also one that is no agent: busy.
// A program that Muxy starts with no shell is in front and is not a shell: busy.
const zsh = join(bin, "zsh");
const idleTerminal = await terminal({ background: spec("/usr/bin/perl", inBackground(codex, [keepScript]), withSession(IDLE)) }, { session: IDLE, shell: zsh });
const loginTerminal = await terminal({}, { session: LOGIN, shell: join(bin, "-zsh") });
const busyTerminal = await terminal({ program: spec(process.execPath, ["-e", KEEP], withSession(BUSY)) }, { session: BUSY, shell: zsh });
const directTerminal = await terminal({}, { session: DIRECT });
// As in Muxy 2.5.0: the shell has no session, a program below it that is not in front has it. The tty maps to that session.
const mappedTerminal = await terminal({ background: spec("/usr/bin/perl", inBackground(codex, [keepScript]), withSession(MAPPED)) }, { shell: zsh });
// A second server, for another profile. It also has an agent without Muxy values.
const second = { socket: ["--socket", join(secondProfile, "server.sock")] };
const secondAgents = { claude: await terminal({ agent: keepAgent(SECOND) }, second), codex: await terminal({ agent: spec(codex, [keepScript], withSession(SECOND_CODEX)) }, second) };
const noValues = await terminal({ agent: spec(codex, [keepScript], { HOME: home }), suspended: spec("/usr/bin/perl", inBackground(claude, [keepScript]), { HOME: home }) }, second);
// Two servers with no profile key: one outside an app bundle, one with no --socket argument.
const noKeyTerminals = [await terminal({ agent: keepAgent(LOOSE) }, { folder: loose }), await terminal({ agent: keepAgent(NO_SOCKET) }, { socket: [] })];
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
// A Codex agent in a folder with a name that is not ASCII, the starting folder of its pane, and one that changes the lock that it holds.
const unicodeCwd = (await terminal({ agent: spec(codex, [keepScript], withSession(UCWD), { cwd: unicodeStart }) })).pids;
const switcher = (await terminal({ agent: spec(codex, [switchScript, switchFlag, ...locksOf(switchHome, [U8, U9])], { ...withSession(SWITCH), CODEX_HOME: switchHome }) })).pids;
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
const run = spawnSync("/bin/sh", ["-c", COLLECT_SCRIPT], { env: collectEnv, input: stdinFolders, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 30000 });
const output = run.stdout ?? "";
const raw = spawnSync("/usr/bin/perl", ["-e", readFileSync(collector, "utf8")], { env: collectEnv, input: stdinFolders, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 30000 });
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
  assert.equal(lines[0], "V\t6");
  assert.equal(lines.at(-1), "Z\tend");
  assert.equal(raw.status, 0);
  // Other Muxy terminals of this computer can be in the list. Their muxy program writes its own errors.
  assert.equal(raw.stderr.split("\n").filter((line) => !line.startsWith("muxy: ")).join(""), "");
});

test("control: ps shows the canaries to the collector, so the leak tests are real", () => {
  const ps = spawnSync("/bin/ps", ["-ww", "-E", "-o", "command=", "-p", String(pids.ok)], { encoding: "utf8" });
  assert.ok(ps.stdout.includes(canary));
  assert.ok(ps.stdout.includes(promptCanary));
  const psLock = spawnSync("/bin/ps", ["-ww", "-E", "-o", "command=", "-p", String(pids.lockMarked)], { encoding: "utf8" });
  assert.ok(psLock.stdout.includes(lockCanary), "control: the lock folder and the lock file are in the command line");
  assert.ok(heldBy(pids.lockMarked).includes(lockCanary), "control: lsof shows the lock folder and the lock file");
});

test("no environment value, prompt word, file content, file name, URL or profile path leaves the collector", () => {
  const names = ["thread-writer-locks", "tui-thread-reference-capabilities", "\u041a\u043e\u0434\u0435\u043a\u0441", "\u0420\u0430\u0431\u043e\u0447\u0430\u044f", "\\xd0"];
  for (const [name, value] of [
    ["environment, URL or file", canary], ["prompt", promptCanary], ["MUXY_DIR path", bigProfile], ["stdin folder", folderCanary], ["fixture folder", base],
    ["lock folder, lock file or starting folder", lockCanary], ...names.map((part) => ["lock or marker folder name", part]),
  ]) {
    assert.ok(!output.includes(value), `the ${name} canary is in the output`);
  }
  assert.deepEqual(records(output, "K").find((row) => row[1] === String(pids.codexHome)), ["K", String(pids.codexHome), "2"], "control: the collector read the canary folder from stdin");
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
  assert.deepEqual(records(output, "M"), [H("c"), H("d"), H("f"), H("2"), H("3")].map((pane, index) => ["M", "2", pane, H("b"), LOCAL, [SESSION, ALONE, TWIN, TWIN, UCWD][index]]));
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

test("the collector prints V 6", () => {
  assert.equal(output.split("\n")[0], "V\t6");
  const scan = parseCollect(output);
  assert.equal(scan.version, "6");
  assert.equal(scan.unknownLines, 0);
});

test("each agent gets a K record with the matched folder row, never the folder", () => {
  const rows = new Map(records(output, "K").map((row) => [row[1], row]));
  assert.deepEqual([...rows.keys()].sort(), records(output, "A").map((row) => row[2]).sort(), "one K for each A, and no other");
  const row = (name) => rows.get(String(pids[name]));
  // The first folder of the list that is the config folder: the symlink at row 1, not the folder itself at row 3.
  assert.deepEqual(row("ok"), ["K", String(pids.ok), "1"]);
  for (const name of ["launch", "print", "noServer", "nodeClaude", "upperId"]) assert.equal(row(name)[2], "1", name);
  assert.equal(row("codexHome")[2], "2", "CODEX_HOME, listed with ~ and a trailing slash");
  assert.equal(row("codexRaw")[2], "5", "a folder with a name that is not ASCII, listed as raw UTF-8");
  assert.equal(row("codexEscaped")[2], "6", "a folder with a name that is not ASCII, listed with a \\u escape");
  assert.deepEqual(row("codexPrompt"), ["K", String(pids.codexPrompt), "-"], "a Codex agent with HOME/.codex, which is not in the list");
  for (const name of ["linkedSessions", "spacedConfig", "relativeConfig"]) assert.equal(row(name)[2], "-", `${name}: a config folder that is not in the list or not known`);
  for (const path of [base, config, configLink, codexFolder, folderCanary]) assert.ok(!output.includes(path), `${path} is in the output`);
  // The same scan with no input, and with bad input: no row matches.
  const fixtureAgents = records(output, "A").filter((item) => ours.has(item[2])).length;
  assert.ok(fixtureAgents > 10, "control: the fixture agents are in A");
  for (const input of [undefined, "", "not json", JSON.stringify({ folders: "x" })]) {
    const result = hookedRun("1;", input);
    assert.equal(result.status, 0, result.stderr);
    const bare = records(result.stdout, "K").filter((item) => ours.has(item[1]));
    assert.equal(bare.length, fixtureAgents, JSON.stringify(input));
    assert.ok(bare.every((item) => item[2] === "-"), JSON.stringify(input));
  }
});

test("each terminal session gets an F record: idle with only a known shell in front, busy otherwise", () => {
  const states = new Map(records(output, "F").map((row) => [row[1], row[2]]));
  assert.equal(records(output, "F").length, states.size, "one F for each session");
  // The program that Muxy started in this terminal is node, which is not a known shell, so the terminal is busy whatever is in front.
  assert.equal(states.get(SESSION), "busy", "the first program of the terminal is not a known shell");
  assert.equal(states.get(BACK), "busy", "an agent in front and one that is not");
  assert.equal(states.get(BUSY), "busy", "a program in front that is no agent");
  assert.equal(states.get(DIRECT), "busy", "the program that Muxy started is in front, and it is not a shell");
  assert.equal(states.get(IDLE), "idle", "only the shell in front");
  assert.equal(states.get(LOGIN), "idle", "only a login shell in front");
  assert.equal(states.get(MAPPED), "idle", "only the shell in front, and the shell has no session: a program below it gives the session of the tty");
  for (const row of records(output, "A")) assert.ok(states.has(row[4]), `session ${row[4]} of an agent has no F`);
  assert.deepEqual([...states.keys()], [...states.keys()].sort(), "sorted by session");
  // Controls: the shell of the idle terminal is in front, the program is in its terminal but not in front, and the busy one is in front.
  const group = (pid) => spawnSync("/bin/ps", ["-o", "pgid=,tpgid=,tty=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim().split(/\s+/);
  const [shellGroup, shellFront, shellTty] = group(idleTerminal.shell);
  const [programGroup, programFront, programTty] = group(idleTerminal.pids.background);
  assert.deepEqual([shellGroup === shellFront, programGroup === programFront, programTty === shellTty], [true, false, true], "control: idle terminal");
  const [busyGroup, busyFront] = group(busyTerminal.pids.program);
  assert.equal(busyGroup, busyFront, "control: the program of the busy terminal is in front");
  const [mappedGroup, mappedFront] = group(mappedTerminal.pids.background);
  assert.notEqual(mappedGroup, mappedFront, "control: the program with the session is not in front");
  assert.deepEqual([mappedTerminal.shell, mappedTerminal.pids.background].map(sessionValues), [0, 1], "control: only the program below the shell has a session");
  // Controls: the first program of each terminal is a direct child of the Muxy server, is in front, and has the name that the test means.
  const comm = (pid) => processes.find((item) => item.pid === pid)?.comm;
  for (const [terminal, name] of [[idleTerminal, "zsh"], [loginTerminal, "-zsh"], [busyTerminal, "zsh"], [directTerminal, "node"], [mappedTerminal, "zsh"]]) {
    const [shellGroup, shellFront] = group(terminal.shell);
    assert.equal(shellGroup, shellFront, `control: ${name} is in front`);
    assert.equal(processes.find((item) => item.pid === terminal.shell)?.comm.split("/").at(-1), name, "control: the name of the first program");
    assert.equal(comm(processes.find((item) => item.pid === terminal.shell).ppid)?.split("/").at(-1), "muxy-server", "control: its parent is the Muxy server");
  }
});

test("the K, L, P and F records come after the S records and before the G records", () => {
  const kinds = output.trimEnd().split("\n").map((line) => line[0]);
  const at = (kind) => kinds.flatMap((item, index) => (item === kind ? [index] : []));
  assert.ok(["S", "K", "L", "P", "F", "G"].every((kind) => at(kind).length > 0));
  assert.ok(Math.max(...at("S")) < Math.min(...at("K")), "K after S");
  assert.ok(Math.max(...at("K")) < Math.min(...at("L")), "L after K");
  assert.ok(Math.max(...at("L")) < Math.min(...at("P")), "P after L");
  assert.ok(Math.max(...at("P")) < Math.min(...at("F")), "F after P");
  assert.ok(Math.max(...at("F")) < Math.min(...at("G")), "G after F");
});

test("a Codex agent's ID comes from the one held lock that has a marker", () => {
  const rows = new Map(records(output, "L").map((row) => [row[1], row]));
  assert.deepEqual(rows.get(String(pids.lockMarked)), ["L", String(pids.lockMarked), "ok", U3]);
  assert.deepEqual(rows.get(String(pids.lockUnicode)), ["L", String(pids.lockUnicode), "ok", U7], "a CODEX_HOME with a name that is not ASCII");
  // Controls: the fake agents hold these files, and the other lock of the first one has no marker.
  assert.ok(locksOf(markedHome, [U3, U4]).every((path) => holds(pids.lockMarked, path)), "control: the agent holds both locks");
  assert.ok(!existsSync(join(markedHome, "tui-thread-reference-capabilities", U4)), "control: only the first lock has a marker");
  assert.ok(holds(pids.lockUnicode, lockFile(unicodeHome, U7)), "control: lsof names the lock in the home with a name that is not ASCII");
  assert.ok(/[^\x00-\x7f]/.test(unicodeHome), "control: that home has a name that is not ASCII");
  assert.ok(heldBy(pids.lockUnicode).includes("\\xd0"), "control: lsof escapes that name");
});

test("two marked locks give many, none give none, and only UUIDs are printed", () => {
  const lock = (pid) => records(output, "L").find((row) => row[1] === String(pid))?.slice(2);
  assert.deepEqual(lock(pids.lockMany), ["many"]);
  assert.deepEqual(lock(pids.lockNone), ["none"]);
  assert.deepEqual(lock(pids.lockNoHome), ["unknown-home"], "no usable Codex home");
  assert.deepEqual(lock(pids.codexPrompt), ["unknown-home"], "no CODEX_HOME and no ~/.codex");
  assert.ok(locksOf(manyHome, [U5, U6]).every((path) => holds(pids.lockMany, path)), "control: the agent holds two locks");
  assert.deepEqual(locksOf(noneHome, [U5]).map((path) => holds(pids.lockNone, path)), [false], "control: the agent holds no lock");
  // One L for every Codex agent that has a screen, and for no other agent.
  const screens = records(output, "A").filter((row) => row[1] === "codex" && row[6] === "screen").map((row) => row[2]).sort();
  assert.deepEqual(records(output, "L").map((row) => row[1]).sort(), screens);
  assert.ok(!records(output, "L").some((row) => row[1] === String(pids.codexFork)), "no L for a fork");
  assert.ok(records(output, "A").some((row) => row[2] === String(pids.codexFork) && row[6] === "fork"), "control: it is an agent with the role fork");
  assert.ok(!records(output, "L").some((row) => row[1] === String(pids.ok)), "no L for a Claude agent");
  for (const line of output.split("\n").filter((item) => item.startsWith("L\t"))) {
    assert.match(line, /^L\t[1-9]\d*\t(?:ok\t[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|none|many|unknown-home|failed)$/, line);
  }
  assert.ok(!output.includes(lockCanary), "the lock that is not a UUID is not printed");
});

test("P is yes when the agent runs in its pane's starting folder, no otherwise", () => {
  const same = new Map(records(output, "P").map((row) => [row[1], row[2]]));
  assert.equal(records(output, "P").length, same.size, "one P for each agent");
  assert.deepEqual([...same.keys()].sort(), records(output, "A").map((row) => row[2]).sort(), "one P for each A, and no other");
  assert.equal(same.get(String(pids.lockMarked)), "yes", "the agent runs in the starting folder of its pane");
  assert.equal(same.get(String(pids.lockMany)), "no", "the agent runs in another folder");
  assert.equal(same.get(String(pids.codexPrompt)), "no", "another folder, also an agent that holds no lock");
  assert.equal(same.get(String(alone.agent)), "no", "a pane with its own starting folder");
  assert.equal(same.get(String(unicodeCwd.agent)), "yes", "a folder with a name that is not ASCII");
  assert.equal(same.get(String(twin.agent)), "unknown", "two panes of the session have two starting folders");
  assert.equal(same.get(String(deepAgent.pid)), "unknown", "no pane with this session");
  assert.equal(same.get(String(mixed.first)), "unknown", "no pane with this session");
  // Controls: the agents run where the test says, and the starting folders are what the test says.
  const cwd = (pid) => lsof("-d", "cwd", "-p", String(pid), "-F", "n").split("\n").find((line) => line.startsWith("n"));
  assert.equal(cwd(pids.lockMarked), `n${startHere}`, "control: the agent runs in the starting folder");
  assert.equal(cwd(unicodeCwd.agent), `n${lsofEscaped(unicodeStart)}`, "control: lsof escapes the name of the folder");
  assert.ok(![startHere, aloneStart, ...twinStarts, unicodeStart].some((path, index, all) => all.indexOf(path) !== index), "control: five different starting folders");
  assert.notEqual(cwd(pids.lockMany), `n${startHere}`, "control: another agent runs elsewhere");
});

test("if lsof gives no answer, L is failed and P is unknown, and nothing is marked changed", () => {
  for (const [name, answer] of [["lsof fails", "return undef;"], ["lsof prints nothing", 'return "";']]) {
    const program = `do ${JSON.stringify(collector)} or die($@ || $!); no warnings; my $real = \\&run_capture;
      *run_capture = sub { if ($_[0] eq "/usr/sbin/lsof") { ${answer} } return $real->(@_) }; collect();`;
    const run = spawnSync("/usr/bin/perl", ["-e", program], { env: collectEnv, encoding: "utf8", timeout: 30000 });
    assert.equal(run.status, 0, run.stderr);
    const mine = (kind) => records(run.stdout, kind).filter((row) => ours.has(row[1]));
    const statuses = new Map(mine("L").map((row) => [row[1], row[2]]));
    assert.equal(statuses.get(String(pids.lockMarked)), "failed", name);
    assert.equal(statuses.get(String(pids.lockMany)), "failed", name);
    assert.equal(statuses.get(String(pids.lockNoHome)), "unknown-home", `${name}: the home decides first`);
    assert.ok(mine("P").length > 10 && mine("P").every((row) => row[2] === "unknown"), name);
    assert.deepEqual(mine("R"), [], `${name}: the same answer in both passes`);
  }
});

test("a Codex agent whose held lock changes between the two reads is marked R", () => {
  const pid = String(switcher.agent);
  const mine = (run, kind) => records(run.stdout, kind).filter((row) => row[1] === pid);
  const control = hookedRun("1;", undefined, { lsof: true });
  assert.deepEqual(mine(control, "L"), [["L", pid, "ok", U8]], "control: the first lock");
  assert.deepEqual(mine(control, "R"), [], "control: no change");
  // The hook runs between the two reads. It makes the agent hold the other lock, and waits until it does.
  const hooked = hookedRun(`kill "USR1", ${pid}; my $done = 0;
    for (1 .. 100) { if (-e ${JSON.stringify(switchFlag)}) { $done = 1; last } select(undef, undef, undef, 0.05); }
    die "the agent did not change its lock" unless $done;`, undefined, { lsof: true });
  assert.equal(hooked.status, 0, hooked.stderr);
  assert.deepEqual(mine(hooked, "L"), [["L", pid, "ok", U8]], "the first read gave the first lock");
  assert.deepEqual(mine(hooked, "R"), [["R", pid]]);
  assert.ok(holds(switcher.agent, lockFile(switchHome, U9)) && !holds(switcher.agent, lockFile(switchHome, U8)), "control: the agent holds the other lock now");
  assert.deepEqual(mine(hookedRun("1;", undefined, { lsof: true }), "L"), [["L", pid, "ok", U9]], "a new scan gives the new lock");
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
  assert.deepEqual([run({}).status, run({}).stdout], [0, "V\t6\nZ\tend\n"]);
  const result = run({ MUXY_DIR: noPanes });
  assert.deepEqual([result.status, result.stdout], [0, "V\t6\nD\t1\tok\nI\t1\t-\nZ\tend\n"]);
});

test("the collector prints only its own record kinds, and process IDs only for agents", () => {
  const rows = output.trimEnd().split("\n").map((line) => line.split("\t"));
  assert.deepEqual([...new Set(rows.map((row) => row[0]))].sort(), ["A", "D", "F", "G", "I", "K", "L", "M", "P", "S", "V", "W", "Z"]);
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

// Most tests are about other records. For them lsof gives no answer, which saves one lsof call for each agent in each scan
// (L is then failed or unknown-home, P is unknown, and the second pass gives the same). A test about L or P passes { lsof: true }.
function hookedRun(hook, input, { lsof = false } = {}) {
  const withoutLsof = lsof ? "" : "no warnings 'redefine'; *open_files = sub { undef };";
  const program = `do ${JSON.stringify(collector)} or die($@ || $!); ${withoutLsof} collect(after_reads => sub { ${hook} });`;
  return spawnSync("/usr/bin/perl", ["-e", program], { env: collectEnv, input, encoding: "utf8", timeout: 30000 });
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
  assert.equal(guarded.stdout.split("\n")[0], "V\t6");
});

test("a terminal whose processes have no Muxy values gets F idle only when every such terminal of its server is idle and the counts match", async () => {
  // Each terminal here is its own Muxy server, in its own profile. As in Muxy 2.5.0, the shell starts with no Muxy values, and no
  // program of these terminals has a session. The muxy program of each server prints the sessions.json of its profile.
  const [SOLO, DEAD, MORE1, MORE2, BUSY_SOLO] = ["424201", "424202", "424203", "424204", "424205"];
  const item = (id, status) => ({ id, project_id: H("9"), directory: `/tmp/${canary}`, directory_bytes: [...Buffer.from(`/tmp/${canary}`)], status, attached: false, owner: canary, name: canary });
  const cases = {
    // A bare shell. A session that is not live does not count.
    bare: [{}, [item(SOLO, "Live"), item(DEAD, "Exited")]],
    // A program in front that has no session in its environment.
    busy: [{ program: spec(process.execPath, ["-e", KEEP], { HOME: home }) }, [item(BUSY_SOLO, "Live")]],
    // One more live session than terminals with no session.
    more: [{}, [item(MORE1, "Live"), item(MORE2, "Live")]],
    // No session list: the muxy program fails.
    noList: [{}, null],
  };
  const made = {};
  try {
    for (const [name, [programs, sessions]] of Object.entries(cases)) {
      const dir = folder(`solo-${name}`);
      if (sessions) writeFileSync(join(dir, "sessions.json"), JSON.stringify(sessions));
      made[name] = { dir, ...(await terminal(programs, { shell: zsh, socket: ["--socket", join(dir, "server.sock")] })) };
    }
    const calls = (dir) => (existsSync(callsFile) ? readFileSync(callsFile, "utf8").trim().split("\n") : []).filter((line) => line.startsWith(`${dir}|`)).map((line) => line.slice(dir.length + 1));
    // How many muxy-server processes of this user have no profile key that the scan can read, of how many. Only the counts leave Perl.
    const serverKeys = () => {
      const run = spawnSync("/usr/bin/perl", ["-e", `do ${JSON.stringify(collector)} or die; my $list = process_list() or die "ps"; my %key_of; muxy_servers($list, \\%key_of); print scalar(grep { $_ eq "" } values %key_of), " ", scalar(keys %key_of);`], { encoding: "utf8" });
      assert.equal(run.status, 0, "control: the server count ran");
      const [none, all] = run.stdout.trim().split(" ").map(Number);
      return { none, all };
    };
    assert.ok(serverKeys().none >= 2, "control: the two fixture servers with no profile key run");
    // First with the two servers that have no profile key: such a server can have any profile, so nothing is idle by elimination.
    rmSync(callsFile, { force: true });
    const blocked = hookedRun("1;");
    assert.equal(blocked.status, 0, blocked.stderr);
    assert.equal(records(blocked.stdout, "F").some((row) => row[1] === SOLO), false, "no F while a server with no key runs");
    for (const one of Object.values(made)) assert.deepEqual(calls(one.dir), [], "no session list while a server with no key runs");
    // This is the last test of the file, so it can end the servers with no key and their terminals.
    for (const one of noKeyTerminals) {
      for (const pid of [one.server, one.shell, ...Object.values(one.pids)]) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    }
    const serverRuns = (pid) => spawnSync("/bin/ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim().endsWith("muxy-server");
    for (let i = 0; i < 100 && noKeyTerminals.some((one) => serverRuns(one.server)); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(!noKeyTerminals.some((one) => serverRuns(one.server)), "control: the servers with no key have ended");
    const keys = serverKeys();
    assert.equal(keys.none, 0, `control: ${keys.none} of the ${keys.all} muxy-server processes of this user, a real Muxy included, have no profile key that the scan can read. Each one must have one, or the elimination is blocked by design.`);
    rmSync(callsFile, { force: true });
    const result = hookedRun("1;");
    assert.equal(result.status, 0, result.stderr);
    const states = new Map(records(result.stdout, "F").map((row) => [row[1], row[2]]));
    assert.equal(records(result.stdout, "F").length, states.size, "one F for each session");
    assert.equal(states.get(SOLO), "idle", "one bare shell and one live session that no terminal has");
    for (const session of [DEAD, BUSY_SOLO, MORE1, MORE2]) assert.equal(states.has(session), false, `no F for ${session}`);
    assert.ok(!result.stdout.includes(canary), "nothing else of the session list leaves the collector");
    assert.equal(parseCollect(result.stdout).unknownLines, 0);
    for (const name of ["bare", "more", "noList"]) assert.deepEqual(calls(made[name].dir), ["server status --json", "session list --json"], name);
    assert.deepEqual(calls(made.busy.dir), [], "no question when a terminal with no session is busy");
    assert.ok(!calls(profile).includes("session list --json"), "control: the main profile has many servers, so the scan does not ask for its sessions");
    assert.ok(calls(profile).includes("activity list --json"), "control: the main profile was asked about its agents");
    // Controls: no process of these terminals has a session, each shell is in front, and so is the program of the busy terminal.
    const front = (pid) => {
      const [group, foreground] = spawnSync("/bin/ps", ["-o", "pgid=,tpgid=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim().split(/\s+/);
      return group === foreground;
    };
    for (const one of Object.values(made)) {
      assert.ok([one.shell, ...Object.values(one.pids)].every((pid) => sessionValues(pid) === 0), "control: no session in the terminal");
      assert.ok(front(one.shell), "control: the shell is in front");
    }
    assert.ok(front(made.busy.pids.program), "control: the program of the busy terminal is in front");
  } finally {
    for (const one of Object.values(made)) {
      for (const pid of [one.server, one.shell, ...Object.values(one.pids)]) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    }
  }
});
