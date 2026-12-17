import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sources = [
  ...readdirSync(join(root, "src")).map((name) => join("src", name)),
  ...readdirSync(join(root, "page")).map((name) => join("page", name)),
];
const read = (path) => readFileSync(join(root, path), "utf8");

test("the manifest asks only for the planned permissions, and starts the background script", () => {
  const manifest = JSON.parse(read("package.json"));
  assert.deepEqual([...manifest.muxy.permissions].sort(), [
    "agents:read", "commands:exec", "panes:read", "panes:write", "projects:read", "storage:read", "storage:write", "tabs:read", "tabs:write",
  ]);
  assert.equal(manifest.muxy.background, "src/background.js");
  assert.deepEqual(manifest.muxy.events, ["agent.status", "pane.created", "pane.closed"]);
  assert.deepEqual(manifest.muxy.commands, [
    { id: "show", title: "Agent IDs: Show agents", action: { kind: "openTab", tabType: "agents" } },
  ]);
});

// The one file that types into a pane, moves the owner's focus to a pane, or switches the tab. The page calls it only on the owner's click.
const RESUME = join("src", "resume.js");

test("no source file uses a write call, HTML injection, dynamic code, the network or browser storage", () => {
  const forbidden = [
    /sendKeys/, /readScreen/, /\btabs\.(open|new|close|move|select|rename)/, /\bpanes\.(split|close|moveToTab|moveToWindow|restart|detach)/,
    /innerHTML/, /outerHTML/, /insertAdjacentHTML/, /document\.write/, /\beval\s*\(/, /new Function/, /execAsync/,
    /\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /EventSource/, /sendBeacon/, /\bimport\s*\(/, /https?:/, /localStorage/, /indexedDB/,
  ];
  // Typing and focus calls: only src/resume.js may have them. Any call named send is one of them, so it is not allowed elsewhere either.
  const typing = [/\.send\s*\(/, /\bpanes\.(send|focus)/, /\btabs\.switchTo/];
  for (const path of sources) {
    const text = read(path);
    for (const pattern of forbidden) assert.ok(!pattern.test(text), `${path} matches ${pattern}`);
    // An attribute set by name can be an event handler, so the only one that the page sets is aria-label.
    for (const call of text.match(/\bsetAttribute\s*\([^,)]*/g) ?? []) assert.equal(call, 'setAttribute("aria-label"', `${path}: ${call}`);
    if (path === RESUME) continue;
    for (const pattern of typing) assert.ok(!pattern.test(text), `${path} matches ${pattern}`);
  }
});

test("src/resume.js has one send, one focus and one tab switch, and names no other pane or tab call", () => {
  const text = read(RESUME);
  // The text is the fresh offer's command plus Enter, and the pane is the fresh offer's pane.
  assert.deepEqual(text.match(/\.send\s*\(.*$/gm), [".send(paneId, text);"]);
  assert.deepEqual(text.match(/\bawait typeInto\(.*$/gm), ["await typeInto(api, fresh.paneId, text, { wait, tries: readyTries, delayMs: readyDelayMs });"]);
  assert.deepEqual(text.match(/\btext = .*$/gm), ['text = fresh.command + "\\r";']);
  // The fresh offer must be of the same saved agent as the pick: the same tab, place and conversation. The check comes before any typing.
  assert.deepEqual(text.match(/^const sameAgent = .*\n.*$/gm), [
    "const sameAgent = (a, b) =>\n" +
      '  typeof a?.conversationId === "string" && a.conversationId === b?.conversationId && a.tabId === b.tabId && a.index === b.index;',
  ]);
  assert.deepEqual(text.match(/^.*\bsameAgent\(.*$/gm), ["    if (!sameAgent(fresh?.entry, pick.entry)) {"]);
  assert.ok(text.indexOf("if (!sameAgent(fresh?.entry, pick.entry)) {") < text.indexOf("begun.add(fresh.paneId);"), "the check comes before the send");
  // Only Muxy's "not ready" answer, which it gives before it writes anything, is tried again.
  assert.deepEqual(text.match(/^const isNotReady = .*$/gm), ['const isNotReady = (error) => String(error?.message ?? error).startsWith("pane surface not ready");']);
  // A refusal in Muxy's prompt, for the send or for the scan of the check, stops the run: the later picks get no focus, check or send.
  assert.deepEqual(text.match(/^const isRefused = .*$/gm), ['const isRefused = (error) => String(error?.message ?? error).includes("user denied consent");']);
  assert.deepEqual(text.match(/^.*\bisRefused\(error\).*$/gm), ["      refused = isRefused(error);", "      if (isRefused(error)) return REFUSED;"].sort((a, b) => text.indexOf(a) - text.indexOf(b)));
  assert.ok(text.indexOf("if (refused) {") < text.indexOf("await api.panes.focus("), "a refused run stops before the next focus");
  assert.deepEqual(text.match(/\bapi\.panes\.\w+/g)?.sort(), ["api.panes.focus", "api.panes.send"]);
  assert.deepEqual(text.match(/\bapi\.tabs\.\w+/g), ["api.tabs.switchTo"]);
  assert.deepEqual(text.match(/\bpanes\.\w+/g)?.sort(), ["panes.focus", "panes.send"]);
  assert.deepEqual(text.match(/\btabs\.\w+/g), ["tabs.switchTo"]);
  // Only the page's own code may import it: the background script and the modules that it bundles must not.
  for (const path of sources) {
    if (path === RESUME || path === join("src", "app.js")) continue;
    assert.ok(!/resume\.js/.test(read(path)), `${path} names resume.js`);
  }
});

test("only src/host.js and src/background.js run a program, and the collector never names a .key file", () => {
  for (const path of sources) {
    if (path === join("src", "host.js") || path === join("src", "background.js")) continue;
    assert.ok(!/\bexec\s*\(/.test(read(path)), `${path} calls exec`);
  }
  assert.ok(!/\.key\b/.test(read(join("src", "collect.pl"))));
  // The page and the background script run the same shell command, with the folder list on stdin, and the same time limit.
  assert.match(read(join("src", "host.js")), /api\.exec\(\{ shell: COLLECT_SCRIPT, stdin: input, timeoutMs: SCAN_TIMEOUT_MS \}\)/);
  const background = read(join("src", "background.js"));
  assert.match(background, /muxy\.exec\(\{ shell: COLLECT_SCRIPT, stdin: input, timeoutMs: SCAN_TIMEOUT_MS \}\)/);
  assert.equal(background.match(/\bexec\s*\(/g).length, 1, "one exec call");
  assert.match(background, /import \{ COLLECT_SCRIPT \} from "\.\/collect\.js";/);
});

// The Perl collector without its comments, strings and word lists, so that only code is checked.
function perlCode() {
  return read(join("src", "collect.pl"))
    .replace(/qw\([^)]*\)/g, "qw()")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/(^|\s)#.*$/gm, "$1");
}

test("the Perl collector only reads: one read pipe, read-only opens, no write or process call", () => {
  const source = read(join("src", "collect.pl"));
  const code = perlCode();
  assert.deepEqual(source.match(/\bopen\s*\(.*$/gm), ['open(my $pipe, "-|", @command) or return undef;']);
  assert.deepEqual(source.match(/\bsysopen\s*\(.*$/gm), ["sysopen($handle, $name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)) {"]);
  assert.ok(!/O_(WRONLY|RDWR|CREAT|TRUNC|APPEND|EXLOCK|SHLOCK)/.test(source));
  const forbidden = /\b(unlink|rename|mkdir|rmdir|chmod|chown|truncate|system|exec|fork|kill|utime|symlink|link|syswrite|flock|socket|connect|bind|setpgrp|setpriority|waitpid|wait|eval\s*"|require|do)\b/;
  assert.equal(code.match(forbidden), null, `forbidden call: ${code.match(forbidden)?.[0]}`);
  assert.ok(!code.includes("`"), "no backticks");
  assert.deepEqual([...source.matchAll(/run_capture\("([^"]+)"/g)].map((match) => match[1]).sort(), ["/bin/ps", "/usr/sbin/lsof"]);
  // Standard input is read once, for the folder list. Cwd resolves a folder to its real path and does nothing else.
  assert.deepEqual(source.match(/\bSTDIN\b/g), ["STDIN"]);
  assert.deepEqual(source.match(/<STDIN>/g), ["<STDIN>"]);
  assert.deepEqual(source.match(/^use .*$/gm), [
    "use strict;", "use warnings;", "use Cwd ();", "use Errno qw(ENOENT ELOOP);", "use Fcntl qw(O_RDONLY O_NOFOLLOW O_NONBLOCK :mode);",
    "use JSON::PP ();", "use Time::HiRes ();",
  ]);
  assert.deepEqual(source.match(/\bCwd::\w+/g), ["Cwd::realpath"]);
  assert.deepEqual(source.match(/\$ENV\{\w+\}\s*=.*/g), ['$ENV{PATH} = "/usr/bin:/bin:/usr/sbin:/sbin";', '$ENV{LC_ALL} = "C";', "$ENV{MUXY_DIR} = $profile;"]);
  assert.deepEqual([...source.matchAll(/run_capture\("?\$[^)]*\)/g)].map((match) => match[0]), [
    'run_capture($program, "server", "status", "--json")', 'run_capture($program, "activity", "list", "--json")', 'run_capture($program, "session", "list", "--json")',
  ]);
  assert.deepEqual(source.match(/\bsyscall\s*\(.*$/gm), [
    "syscall(202, $mib, 3, $buffer, $length, 0, 0) == 0;    # SYS___sysctl",
    "syscall(202, $mib, 4, $buffer, $length, 0, 0) == 0;    # SYS___sysctl",
  ]);
  // Only the two read-only sysctl names: KERN_PROCARGS2 (1, 49) and KERN_PROC_PID (1, 14, 1). newp is 0, so nothing is set.
  assert.deepEqual(source.match(/pack\("l[34]", [^;]*;/g), ['pack("l3", 1, 49, $pid);', 'pack("l4", 1, 14, 1, $pid);']);
});
