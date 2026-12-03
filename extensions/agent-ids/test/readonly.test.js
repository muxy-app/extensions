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

test("the manifest asks only for the planned permissions", () => {
  const manifest = JSON.parse(read("package.json"));
  assert.deepEqual([...manifest.muxy.permissions].sort(), [
    "commands:exec", "panes:read", "projects:read", "tabs:read", "tabs:write",
  ]);
  assert.deepEqual(manifest.muxy.commands, [
    { id: "show", title: "Agent IDs: Show agents", action: { kind: "openTab", tabType: "agents" } },
  ]);
});

test("no source file uses a write call, HTML injection, dynamic code, the network or browser storage", () => {
  const forbidden = [
    /\.send\s*\(/, /sendKeys/, /readScreen/, /\btabs\.(open|new|close|move|select|rename)/, /\bpanes\.(send|split|close|focus)/,
    /innerHTML/, /outerHTML/, /insertAdjacentHTML/, /document\.write/, /\beval\s*\(/, /new Function/, /execAsync/,
    /\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /EventSource/, /sendBeacon/, /\bimport\s*\(/, /https?:/, /localStorage/, /indexedDB/,
  ];
  for (const path of sources) {
    const text = read(path);
    for (const pattern of forbidden) assert.ok(!pattern.test(text), `${path} matches ${pattern}`);
  }
});

test("only src/host.js runs a program, and the collector never names a .key file", () => {
  for (const path of sources) {
    if (path === join("src", "host.js")) continue;
    assert.ok(!/\bexec\s*\(/.test(read(path)), `${path} calls exec`);
  }
  assert.ok(!/\.key\b/.test(read(join("src", "collect.pl"))));
  assert.match(read(join("src", "host.js")), /api\.exec\(\{ shell: COLLECT_SCRIPT, timeoutMs: SCAN_TIMEOUT_MS \}\)/);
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
  assert.deepEqual([...source.matchAll(/run_capture\("([^"]+)"/g)].map((match) => match[1]).sort(), ["/bin/ps"]);
  assert.deepEqual(source.match(/\$ENV\{\w+\}\s*=.*/g), ['$ENV{PATH} = "/usr/bin:/bin:/usr/sbin:/sbin";', '$ENV{LC_ALL} = "C";', "$ENV{MUXY_DIR} = $profile;"]);
  assert.deepEqual([...source.matchAll(/run_capture\("?\$[^)]*\)/g)].map((match) => match[0]), [
    'run_capture($program, "server", "status", "--json")', 'run_capture($program, "activity", "list", "--json")',
  ]);
  assert.deepEqual(source.match(/\bsyscall\s*\(.*$/gm), [
    "syscall(202, $mib, 3, $buffer, $length, 0, 0) == 0;    # SYS___sysctl",
    "syscall(202, $mib, 4, $buffer, $length, 0, 0) == 0;    # SYS___sysctl",
  ]);
  // Only the two read-only sysctl names: KERN_PROCARGS2 (1, 49) and KERN_PROC_PID (1, 14, 1). newp is 0, so nothing is set.
  assert.deepEqual(source.match(/pack\("l[34]", [^;]*;/g), ['pack("l3", 1, 49, $pid);', 'pack("l4", 1, 14, 1, $pid);']);
});
