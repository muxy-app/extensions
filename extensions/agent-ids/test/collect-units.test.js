import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const collector = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "collect.pl");
const base = mkdtempSync(join(tmpdir(), "agent-ids-units-"));
after(() => rmSync(base, { recursive: true, force: true }));

// Loads collect.pl without running it, runs the Perl code, and returns its JSON output.
function perl(code, input) {
  const program = `use JSON::PP; do ${JSON.stringify(collector)} or die($@ || $!); my $in = decode_json(<STDIN>); ${code}`;
  const run = spawnSync("/usr/bin/perl", ["-e", program], { input: JSON.stringify(input ?? null) + "\n", encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, "");
  return JSON.parse(run.stdout);
}

const U1 = "11111111-1111-4111-8111-111111111111";
const U3 = "33333333-3333-7333-8333-333333333333";
const U4 = "44444444-4444-7444-8444-444444444444";
const L = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

test("Codex arguments give the role and the launch-time ID", () => {
  const cases = [
    [[], ["screen", "-"]],
    [["--full-auto", "fix it"], ["screen", "-"]],
    [["a bug in login"], ["screen", "-"]],
    [["exec this now"], ["screen", "-"]],
    [["a"], ["batch", "-"]],
    [["e", "x"], ["batch", "-"]],
    [["-c", "k=v", "-m", "x", "exec", "do"], ["batch", "-"]],
    [["app-server", "--listen", "unix://x"], ["batch", "-"]],
    [["-c", "x", "app-server"], ["batch", "-"]],
    [["-c", "app-server"], ["screen", "-"]],
    [["-m", "o", "resume", L.toUpperCase()], ["screen", L]],
    [["resume", "-m", U4, U3], ["screen", U3]],
    [["resume", "--last"], ["screen", "-"]],
    [["resume", U3, "--last"], ["screen", "-"]],
    [["resume", U3, "go on", "--last"], ["screen", "-"]],
    [["resume", U3, "--new-option"], ["screen", "-"]],
    [["resume", U3, "-i", "a.png"], ["screen", "-"]],
    [["resume", U3, "go on", "-m", "x"], ["screen", U3]],
    [["resume", U3, "--", "--last"], ["screen", U3]],
    [["resume", "--", U3], ["screen", U3]],
    [["resume", "--", "go on", U3], ["screen", "-"]],
    [["resume", "--"], ["screen", "-"]],
    [["-cmodel=example", "resume", "--help"], ["batch", "-"]],
    [["-cmodel=example", "app-server"], ["batch", "-"]],
    [["-mo", "resume", "-C/tmp", U3], ["screen", U3]],
    [["resume", "-ia.png", U3], ["screen", "-"]],
    [["fork", U3], ["fork", "-"]],
    [["--", "resume", U3], ["screen", "-"]],
    [[`resume ${U3}`], ["screen", "-"]],
    [["resume", "--remote-auth-token-env", U4, "--last"], ["screen", "-"]],
    [["resume", "--remote-auth-token-env", U4], ["screen", "-"]],
    [["resume", "-i", "a.png", U3], ["screen", "-"]],
    [["resume", "--image", "a.png", U3], ["screen", "-"]],
    [["resume", "--new-option", U3], ["screen", "-"]],
    [["resume", "--model=x", "--oss", "--remote", "ws://h", U3], ["screen", U3]],
    [["--remote-auth-token-env", "resume", U3], ["screen", "-"]],
    [["-i", "x.png", "resume", U3], ["screen", "-"]],
    [["--search", "-a", "never", "resume", U3], ["screen", U3]],
    [["--help"], ["batch", "-"]],
    [["resume", "--version"], ["batch", "-"]],
    [["resume", "--help"], ["batch", "-"]],
    [["resume", U3, "-h"], ["batch", "-"]],
    [["resume", U3, "--", "-h"], ["screen", U3]],
    [["fork", "--help"], ["batch", "-"]],
    [["fork", U3, "--last"], ["fork", "-"]],
    [["fork", U3, "--", "-h"], ["fork", "-"]],
  ];
  const result = perl("print encode_json([map { [codex_role($_)] } @$in]);", cases.map(([args]) => args));
  assert.deepEqual(result, cases.map(([, expected]) => expected));
});

test("the agent kind comes from argv[0] or the program path", () => {
  const cases = [
    [{ exe: "/x/claude", argv: ["claude", "--resume", U1] }, "claude"],
    [{ exe: "/x/2.1.333", argv: ["claude", "-c"] }, "claude"],
    [{ exe: "/n/node", argv: ["node", "/l/node_modules/@anthropic-ai/claude-code/cli.js"] }, "node"],
    [{ exe: "/v/bin/codex", argv: ["codex", "app-server"] }, "codex"],
    [{ exe: "/v/bin/codex", argv: ["renamed"] }, "codex"],
    [{ exe: "/x/claude-helper", argv: ["claude-helper"] }, null],
    [{ exe: "/bin/zsh", argv: ["-zsh"] }, null],
  ];
  assert.deepEqual(perl("print encode_json([map { agent_kind($_) } @$in]);", cases.map(([args]) => args)), cases.map(([, expected]) => expected));
});

test("the process argument buffer keeps empty and spaced arguments and stops the environment at an empty string", () => {
  const code = String.raw`
    my $raw = pack("l", 3) . "/bin/x\0\0\0" . "a\0" . "\0" . "c d\0" . "K=V\0" . "M=a b\0" . "\0" . "ptr_munge=1\0";
    my $bad = pack("l", 0) . "/bin/x\0a\0";
    my $short = pack("l", 3) . "/bin/x\0a\0";
    print encode_json([parse_procargs($raw), parse_procargs($bad), parse_procargs($short)]);`;
  assert.deepEqual(perl(code), [{ exe: "/bin/x", argv: ["a", "", "c d"], env: ["K=V", "M=a b"] }, null, null]);
});

test("an environment value is used only when its name appears exactly one time", () => {
  const code = String.raw`print encode_json([
    env_one(["A=1", "B=2"], "A"), env_one(["A=1", "A=2"], "A"), env_one(["AB=1"], "A"),
    env_one(["FAKE=x MUXY_SESSION_ID=5"], "MUXY_SESSION_ID"), [env_all(["A=1", "A=", "A=3"], "A")]]);`;
  assert.deepEqual(perl(code), ["1", null, null, null, ["1", "", "3"]]);
});

test("session IDs must be canonical u64 values", () => {
  const values = ["1", "0", "01", "18446744073709551615", "18446744073709551616", "", "12a", "99999999999999999999"];
  const result = perl("print encode_json([map { canonical_u64($_) ? 1 : 0 } @$in]);", values);
  assert.deepEqual(result, [1, 0, 0, 1, 0, 0, 0, 0]);
});

test("a process counts as changed when its parent, start time, terminal, foreground, program or arguments differ", () => {
  const code = String.raw`
    my $args = procargs($$);
    my $was = { ppid => "1", front => 1, start => "s", uid => "$<", tty => "t", args => $args };
    my $copy = { %$args, argv => [@{ $args->{argv} }, "extra"] };
    print encode_json([
      changed($was, { ppid => "1", front => 1, start => "s", uid => "$<", tty => "t" }, $$) ? 1 : 0,
      changed($was, { ppid => "2", front => 1, start => "s", uid => "$<", tty => "t" }, $$) ? 1 : 0,
      changed($was, { ppid => "1", front => 1, start => "t", uid => "$<", tty => "t" }, $$) ? 1 : 0,
      changed($was, { ppid => "1", front => 1, start => "s", uid => "$<", tty => "u" }, $$) ? 1 : 0,
      changed($was, { ppid => "1", front => 0, start => "s", uid => "$<", tty => "t" }, $$) ? 1 : 0,
      changed($was, undef, $$) ? 1 : 0,
      changed({ %$was, args => $copy }, { ppid => "1", front => 1, start => "s", uid => "$<", tty => "t" }, $$) ? 1 : 0,
    ]);`;
  assert.deepEqual(perl(code), [0, 1, 1, 1, 1, 1, 1]);
});

test("every non-interactive command of Codex gives the batch role", () => {
  const commands = [
    "exec", "e", "review", "login", "logout", "mcp", "plugin", "app-server", "remote-control", "app", "completion", "update", "doctor", "sandbox",
    "debug", "apply", "a", "queue", "archive", "delete", "migrate-rollouts", "migrate-nfs-db", "unarchive", "cloud", "exec-server", "features", "help",
  ];
  const result = perl("print encode_json([grep { (codex_role([$_, 'x']))[0] ne 'batch' } @$in]);", commands);
  assert.deepEqual(result, []);
  assert.deepEqual(perl("print encode_json([codex_role(['agents'])]);"), ["screen", "-"]);
});

test("the muxy program and the profile come from the path and the --socket argument of the server", () => {
  const exe = "/Applications/Muxy.app/Contents/MacOS/muxy-server";
  const dir = "/Users/a b/Library/Application Support/Muxy 2";
  const good = ["/Applications/Muxy.app/Contents/MacOS/muxy", dir];
  const cases = [
    [{ exe, argv: [exe, "--socket", `${dir}/server.sock`, "--log", "x"] }, good],
    [{ exe, argv: [exe, "--socket"] }, []],
    [{ exe, argv: [exe] }, []],
    [{ exe, argv: [exe, "--socket", "relative/server.sock"] }, []],
    [{ exe, argv: [exe, "--socket", "/server.sock"] }, []],
    [{ exe, argv: [exe, "--socket", `${dir}/other.sock`] }, []],
    [{ exe, argv: [exe, "--socket", "/a/../b/server.sock"] }, []],
    [{ exe, argv: [exe, "--socket", `${dir}/server.sock`, "--socket", "/b/server.sock"] }, []],
    [{ exe: "/opt/muxy/muxy-server", argv: [exe, "--socket", `${dir}/server.sock`] }, []],
    [{ exe: "/Applications/Muxy.app/Contents/MacOS/other", argv: [exe, "--socket", `${dir}/server.sock`] }, []],
    [{ exe: "/a/../Muxy.app/Contents/MacOS/muxy-server", argv: [exe, "--socket", `${dir}/server.sock`] }, []],
    [{ exe: "x/Muxy.app/Contents/MacOS/muxy-server", argv: [exe, "--socket", `${dir}/server.sock`] }, []],
  ];
  assert.deepEqual(perl("print encode_json([map { [muxy_program($_)] } @$in]);", cases.map(([args]) => args)), cases.map(([, expected]) => expected));
});

test("a process is in a Muxy terminal only below muxy-server, with the tty of that terminal", () => {
  const list = {
    100: ["1", "??", "/Applications/Muxy.app/Contents/MacOS/muxy-server"], 200: ["100", "ttys001", "/bin/zsh"], 300: ["200", "ttys001", "claude"],
    400: ["1", "??", "tmux"], 410: ["400", "ttys005", "-zsh"], 420: ["410", "ttys005", "claude"],
    500: ["200", "ttys001", "tmux"], 510: ["500", "ttys006", "-zsh"], 520: ["510", "ttys006", "claude"],
    600: ["200", "??", "claude"],
    700: ["701", "ttys007", "claude"], 701: ["700", "ttys007", "zsh"],
    800: ["100", "ttys008", "claude"],
    900: ["300", "ttys001", "muxy-server"], 910: ["900", "ttys009", "/bin/zsh"], 920: ["910", "ttys009", "claude"],
    1000: ["1", "??", "/x/muxy-server", 1], 1010: ["1000", "ttys010", "claude"],
    1100: ["1101", "ttys011", "claude"],
    1200: ["100", "ttys012", "zsh", 0, 1], 1210: ["1200", "ttys012", "claude"],
    1300: ["1", "ttys013", "muxy-server-helper"], 1310: ["1300", "ttys013", "claude"],
    1400: ["100", "??", "claude"],
  };
  const code = `my %list = map { my $r = $in->{$_}; $_ => { ppid => $r->[0], tty => $r->[1], comm => $r->[2], uid => $r->[3] ? $< + 1 : $<, duplicate => $r->[4] } } keys %$in;
    print encode_json([map { 0 + in_terminal($_, \\%list) } (300, 420, 520, 600, 700, 800, 920, 1010, 1100, 1210, 1310, 1400)]);`;
  assert.deepEqual(perl(code, list), [100, 0, 0, 0, 0, 100, 900, 0, 0, 0, 0, 0]);
});

test("safe_read reads only a regular file in a real folder, up to the size limit", () => {
  const folder = join(base, "sessions");
  mkdirSync(folder);
  writeFileSync(join(folder, "ok.json"), "{}");
  writeFileSync(join(folder, "big.json"), "x".repeat(11));
  mkdirSync(join(folder, "dir.json"));
  symlinkSync(join(folder, "ok.json"), join(folder, "link.json"));
  assert.equal(spawnSync("/usr/bin/mkfifo", [join(folder, "fifo.json")]).status, 0);
  symlinkSync(folder, join(base, "linked"));
  const cases = [
    [folder, "ok.json"], [folder, "big.json"], [folder, "dir.json"], [folder, "link.json"], [folder, "fifo.json"],
    [folder, "none.json"], [join(base, "linked"), "ok.json"], ["relative", "ok.json"], [join(base, "none"), "ok.json"],
    [`${join(base, "linked")}/`, "ok.json"], [`${join(base, "linked")}//`, "ok.json"], [`${folder}/`, "ok.json"],
    [`${join(base, "linked")}/.`, "ok.json"], [`${join(base, "linked")}/./`, "ok.json"], [`${folder}/../sessions`, "ok.json"],
  ];
  const result = perl("print encode_json([map { my @r = safe_read($_->[0], $_->[1], 10); [@r[0 .. ($#r < 1 ? $#r : 1)]] } @$in]);", cases);
  assert.deepEqual(result, [
    ["ok", "{}"], ["too-large"], ["not-a-file"], ["symlink"], ["not-a-file"], ["missing"], ["symlink"], ["no-folder"], ["no-folder"],
    ["symlink"], ["symlink"], ["ok", "{}"],
    ["no-folder"], ["no-folder"], ["no-folder"],
  ]);
  const [, , modified] = perl(`print encode_json([safe_read(${JSON.stringify(folder)}, "ok.json", 10)]);`);
  assert.ok(Math.abs(modified - Date.now() / 1000) < 60, "safe_read returns the modification time of the opened file");
});

test("start_time gives the exact start time of a process, with microseconds", () => {
  const [started, now] = perl("print encode_json([start_time($$), Time::HiRes::time()]);");
  assert.ok(started <= now && now - started < 30, `${started} ${now}`);
  assert.deepEqual(perl("print encode_json([start_time(99999999)]);"), [null]);
  // A whole-second value is below the time before fork in almost every run, so this fails without microseconds.
  const [before, child, after] = perl(
    "my $t0 = Time::HiRes::time(); my $pid = fork() // die; if (!$pid) { exec('/bin/sleep', '5') or die }" +
      " my $t1 = Time::HiRes::time(); my $s = start_time($pid); kill 9, $pid; waitpid($pid, 0); print encode_json([$t0, $s, $t1]);",
  );
  assert.ok(after - before < 0.5, `${before} ${after}`);
  assert.ok(child >= before - 0.001 && child <= after + 0.001, `start ${child} is not between ${before} and ${after}`);
});

test("safe_read checks the opened file again: growth and replacement after the first check are refused", () => {
  const folder = join(base, "race");
  mkdirSync(folder);
  const grow = 'sub { open(my $f, ">>", $_[0]) or die; print $f "x" x 20; close $f }';
  const fifo = 'sub { unlink($_[0]) or die; system("/usr/bin/mkfifo", $_[0]) == 0 or die }';
  const growMuch = 'sub { open(my $f, ">>", $_[0]) or die; print $f "x" x 1000; close $f }';
  // Each run records if the open happened (after_open) how many bytes the read loop kept and how many it read from the file (after_read).
  const probe = '$TEST_HOOK{after_open} //= sub { $main::opened = 1 }; $TEST_HOOK{after_read} = sub { ($main::kept, $main::consumed) = @_ };';
  const cases = [["after_lstat", grow], ["after_open", growMuch], ["after_lstat", fifo]];
  const result = cases.map(([hook, code], index) => {
    writeFileSync(join(folder, `f${index}.json`), "{}");
    return perl(
      `$TEST_HOOK{${hook}} = ${code}; ${probe} my ($status) = safe_read(${JSON.stringify(folder)}, "f${index}.json", 10);` +
        ` print encode_json([$status, $main::opened ? 1 : 0, $main::kept // -1, $main::consumed // -1]);`,
    );
  });
  assert.deepEqual(result, [
    ["too-large", 0, -1, -1], // the descriptor size check refuses the file before the read starts
    ["too-large", 0, 11, 11], // the read loop reads and keeps at most the limit plus one byte of a file that grew to 1002 bytes
    ["not-a-file", 0, -1, -1], // the descriptor type check refuses the FIFO
  ]);
});

test("the folder list comes from stdin JSON and bad input gives an empty list", () => {
  const limit = 64 * 1024;
  const names = (count) => Array.from({ length: count }, (_, index) => `/f${index}`);
  // JSON of exactly this many bytes, with one folder.
  const sized = (bytes) => JSON.stringify({ folders: ["x".repeat(bytes - JSON.stringify({ folders: [""] }).length)] });
  assert.equal(sized(limit).length, limit);
  const cases = [
    [JSON.stringify({ folders: ["/a", "~/b"] }), ["/a", "~/b"]],
    [`  ${JSON.stringify({ folders: ["/a"] })}\n`, ["/a"]],
    [JSON.stringify({ folders: [] }), []],
    ["", []],
    ["nope", []],
    ["{", []],
    [JSON.stringify({ folders: "x" }), []],
    [JSON.stringify({ folders: { 0: "/a" } }), []],
    [JSON.stringify({ other: ["/a"] }), []],
    [JSON.stringify(["/a"]), []],
    [JSON.stringify({ folders: ["/a", null] }), []],
    [JSON.stringify({ folders: ["/a", ["/b"]] }), []],
    [JSON.stringify({ folders: ["/a", { path: "/b" }] }), []],
    [JSON.stringify({ folders: names(64) }), names(64)],
    [JSON.stringify({ folders: names(65) }), []],
    [sized(limit), ["x".repeat(limit - JSON.stringify({ folders: [""] }).length)]],
    [sized(limit + 1), []],
  ];
  // The program reads bytes. The test gives the bytes of the text and turns each entry from UTF-8 bytes back into characters to print it.
  const code = String.raw`my $bytes = $in->{text}; utf8::encode($bytes); close(STDIN); open(STDIN, "<", \$bytes) or die $!;
    print encode_json([map { my $path = $_; utf8::decode($path); $path } @{ read_folder_list() }]);`;
  // The same folders as raw UTF-8 and as \u escapes, also an escape of a character below 256, must give the same entries.
  const escaped = (text) => text.replace(/[^\x00-\x7f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const unicode = ["~/Документы", "~/café", "/Users/Ёж/日本語", "~/😀"];
  cases.push([JSON.stringify({ folders: unicode }), unicode]);
  cases.push([escaped(JSON.stringify({ folders: unicode })), unicode]);
  cases.push(['{"folders":["~/caf\\u00e9","\\ud83d\\ude00"]}', ["~/café", "😀"]]);
  assert.ok(escaped(JSON.stringify({ folders: unicode })).includes("\\u0414"), "control: the escaped text has escapes");
  assert.ok(!/[^\x00-\x7f]/.test(escaped(JSON.stringify({ folders: unicode }))), "control: the escaped text is ASCII");
  for (const [text, expected] of cases) assert.deepEqual(perl(code, { text }), expected, text.slice(0, 60));
  // The same through a real pipe: no input at all, as when the host passes none, an input at the limit, and one byte above it.
  const viaPipe = (input) => {
    const run = spawnSync("/usr/bin/perl", ["-e", `use JSON::PP; do ${JSON.stringify(collector)} or die($@ || $!); print encode_json([map { my $path = $_; utf8::decode($path); $path } @{ read_folder_list() }]);`], { input, encoding: "utf8" });
    assert.deepEqual([run.status, run.stderr], [0, ""]);
    return JSON.parse(run.stdout);
  };
  assert.deepEqual(viaPipe(undefined), []);
  assert.deepEqual(viaPipe(""), []);
  assert.deepEqual(viaPipe(JSON.stringify({ folders: ["/a", "~/b"] })), ["/a", "~/b"]);
  assert.equal(viaPipe(sized(limit)).length, 1);
  assert.deepEqual(viaPipe(sized(limit + 1)), []);
  assert.deepEqual(viaPipe(sized(10 * limit)), []);
  assert.deepEqual(viaPipe(JSON.stringify({ folders: unicode })), unicode);
  assert.deepEqual(viaPipe(Buffer.from(escaped(JSON.stringify({ folders: unicode })))), unicode);
  // Bytes that are not UTF-8 are bad input.
  assert.deepEqual(viaPipe(Buffer.concat([Buffer.from('{"folders":["/a/'), Buffer.from([0xff, 0xfe]), Buffer.from('"]}')])), []);
  assert.deepEqual(viaPipe(Buffer.concat([Buffer.from('{"folders":["/a/'), Buffer.from([0xe9]), Buffer.from('"]}')])), [], "Latin-1 bytes");
});

test("a folder with a name that is not ASCII resolves from the list, written as raw UTF-8 or with \\u escapes", () => {
  const home = join(base, "unicode-list", "home");
  mkdirSync(join(home, "Документы", "Ёж"), { recursive: true });
  mkdirSync(join(home, "café"));
  const entries = ["~/Документы", "~/Документы/Ёж/", "~/café", join(home, "Документы"), "~/café/Нет", "~/Ё"];
  const real = (...parts) => realpathSync(join(home, ...parts));
  const expected = [real("Документы"), real("Документы", "Ёж"), real("café"), real("Документы"), null, null];
  const escaped = (text) => text.replace(/[^\x00-\x7f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const raw = JSON.stringify({ folders: entries });
  // For each entry: its bytes in hex, if Perl marks it as a character string (it must not, or the system call encodes it a second time), and where it resolves.
  const code = String.raw`my $bytes = $in->{text}; utf8::encode($bytes); close(STDIN); open(STDIN, "<", \$bytes) or die $!;
    my $home = $in->{home}; utf8::encode($home);
    print encode_json([map { my $found = resolve_folder($_, $home); utf8::decode($found) if defined $found; [unpack("H*", $_), utf8::is_utf8($_) ? 1 : 0, $found] } @{ read_folder_list() }]);`;
  const want = entries.map((entry, index) => [Buffer.from(entry).toString("hex"), 0, expected[index]]);
  assert.ok(!/[^\x00-\x7f]/.test(escaped(raw)), "control: the escaped text is ASCII");
  assert.ok(escaped(raw).includes("\\u0414"), "control: the escaped text has escapes");
  assert.deepEqual(perl(code, { text: raw, home }), want, "raw UTF-8");
  assert.deepEqual(perl(code, { text: escaped(raw), home }), want, "\\u escapes");
  // An escape below 256 is the same character as its UTF-8 bytes: "é" is the folder "café", not the byte E9.
  assert.deepEqual(perl(code, { text: '{"folders":["~/caf\\u00e9"]}', home }), [[Buffer.from("~/café").toString("hex"), 0, real("café")]]);
});

test("resolve_folder expands ~ and follows symlinks", () => {
  const root = join(base, "resolve");
  const home = join(root, "home");
  mkdirSync(join(home, "y"), { recursive: true });
  symlinkSync(join(home, "y"), join(home, "x"));
  writeFileSync(join(home, "file"), "");
  // Folders with names that are not ASCII, a symlink to one, and a home folder with such a name.
  mkdirSync(join(home, "Документы", "Ёж"), { recursive: true });
  mkdirSync(join(home, "café"));
  symlinkSync(join(home, "Документы"), join(home, "café-ссылка"));
  mkdirSync(join(root, "дом", "x"), { recursive: true });
  const real = (...parts) => realpathSync(join(home, ...parts));
  const cases = [
    [["~", home], real()],
    [["~/x", home], real("y")],
    [["~/y/", home], real("y")],
    [["~/x/..", home], real()],
    [["~/Документы", home], real("Документы")],
    [["~/Документы/Ёж/", home], real("Документы", "Ёж")],
    [["~/café", home], real("café")],
    [["~/café-ссылка/Ёж", home], real("Документы", "Ёж")],
    [[join(home, "Документы"), null], real("Документы")],
    [["~/x", join(root, "дом")], realpathSync(join(root, "дом", "x"))],
    [["~", join(root, "дом")], realpathSync(join(root, "дом"))],
    [["~/Нет", home], null],
    [[join(home, "x"), home], real("y")],
    [[join(home, "x"), null], real("y")],
    [["src", home], null],
    [["rel", home], null],
    [["", home], null],
    [["~/missing", home], null],
    [["~/file", home], null],
    [["~other", home], null],
    [["~", null], null],
    [["~", "relative"], null],
    [["~/y", ""], null],
    [["/agent-ids-no-such-folder/x", home], null],
    [[`~/y\0z`, home], null],
  ];
  // The program gets the path as bytes, as from the folder list or from the environment of a process, and the test reads the answer back as characters.
  const code = `print encode_json([map { my @path = map { my $bytes = $_; utf8::encode($bytes) if defined $bytes; $bytes } @$_;
    my $found = resolve_folder(@path); utf8::decode($found) if defined $found; $found } @$in]);`;
  const result = perl(code, cases.map(([args]) => args));
  assert.deepEqual(result, cases.map(([, expected]) => expected));
});

test("the Claude config folder is CLAUDE_CONFIG_DIR or HOME/.claude, and only an absolute path", () => {
  const cases = [
    [["CLAUDE_CONFIG_DIR=/c", "HOME=/h"], "/c"],
    [["HOME=/h"], "/h/.claude"],
    [["CLAUDE_CONFIG_DIR=rel", "HOME=/h"], null],
    [["CLAUDE_CONFIG_DIR=~/c", "HOME=/h"], null],
    [["CLAUDE_CONFIG_DIR=/a", "CLAUDE_CONFIG_DIR=/b", "HOME=/h"], null],
    [["CLAUDE_CONFIG_DIR=", "HOME=/h"], null],
    [["HOME="], null],
    [["HOME=rel"], null],
    [["HOME=/a", "HOME=/b"], null],
    [[], null],
  ];
  const result = perl("print encode_json([map { my $found = claude_config_folder($_); $found } @$in]);", cases.map(([environment]) => environment));
  assert.deepEqual(result, cases.map(([, expected]) => expected));
});

test("codex_home uses one absolute CODEX_HOME, else HOME/.codex", () => {
  const cases = [
    [["CODEX_HOME=/c"], "/c"],
    [["CODEX_HOME=/c", "HOME=/h"], "/c"],
    [["CODEX_HOME=rel", "HOME=/h"], "/h/.codex"],
    [["CODEX_HOME=", "HOME=/h"], "/h/.codex"],
    [["CODEX_HOME=/a", "CODEX_HOME=/b", "HOME=/h"], "/h/.codex"],
    [["HOME=/h"], "/h/.codex"],
    [["CODEX_HOME=rel"], null],
    [["HOME="], null],
    [["HOME=rel"], null],
    [["HOME=/a", "HOME=/b"], null],
    [[], null],
  ];
  const result = perl("print encode_json([map { my $found = codex_home($_); $found } @$in]);", cases.map(([environment]) => environment));
  assert.deepEqual(result, cases.map(([, expected]) => expected));
});

test("a terminal is idle only when a known shell is in the foreground and no other process of its tty is", () => {
  // pid: [parent, Muxy server, in the foreground, session, program, tty]. The shell is a known program whose parent is the Muxy server.
  // Every process of a tty counts, with or without a session: the shell of a Muxy 2.5.0 terminal starts with no Muxy values.
  const members = {
    10: [1, 1, 1, "1", "/bin/zsh", "t1"],
    20: [1, 1, 1, null, "/bin/zsh", "t2"], 21: [20, 1, 1, "2", "/usr/bin/vim", "t2"],
    30: [1, 1, 1, null, "/bin/zsh", "t3"], 31: [30, 1, 0, "3", "/usr/bin/vim", "t3"],
    40: [1, 1, 0, null, "/bin/zsh", "t4"], 41: [40, 1, 0, "4", "/usr/bin/vim", "t4"],
    51: [50, 1, 1, "5", "/bin/zsh", "t5"],
    60: [1, 1, 1, null, "/bin/zsh", "t6"], 61: [60, 1, 1, null, "/bin/zsh", "t6"],
    70: [1, 1, 1, null, "/bin/zsh", "t7"],
    80: [1, 1, 1, null, "/bin/zsh", "t8"], 81: [80, 1, 1, null, "/usr/bin/vim", "t8"],
    90: [1, 1, 1, null, "-zsh", "t9"],
    100: [1, 1, 1, "10", "/usr/local/bin/node", "t10"],
    110: [1, 1, 1, null, "/bin/zsh", "t11"], 111: [1, 1, 1, null, "/usr/bin/tmux", "t11"],
    120: [1, 1, 1, null, "/bin/zsh-helper", "t12"],
    130: [1, 1, 1, null, "/bin/--zsh", "t13"],
    140: [1, 1, 1, null, "", "t14"],
    150: [1, 1, 1, null, null, "t15"],
    160: [1, 1, 1, null, "/bin/zsh", "t16"], 161: [160, 1, 0, "16", "/usr/bin/vim", "t16"], 162: [160, 1, 0, "17", "/usr/bin/vim", "t16"],
    170: [1, 1, 1, null, "/bin/zsh", "t17"], 171: [2, 2, 0, null, "/bin/zsh", "t17"],
    180: [3, 3, 1, null, "/bin/zsh", "t18"],
    190: [4, 4, 1, null, "/bin/zsh", "t19"],
    200: [1, 1, 1, null, "/Applications/A Shell/bin/fish", "t20"],
  };
  // The profile key of each Muxy server: server 3 has no key (""), server 4 is not in the map.
  const keys = { 1: "A", 2: "B", 3: "" };
  const code = `my %members = map { my $r = $in->{members}{$_}; $_ => { ppid => $r->[0], muxy => $r->[1], front => $r->[2], session => $r->[3], comm => $r->[4], tty => $r->[5] } } keys %{ $in->{members} };
    print encode_json(terminal_states(\\%members, $in->{keys}));`;
  const tty = (state, sessions, key = "A") => ({ state, sessions, key });
  assert.deepEqual(perl(code, { members, keys }), {
    t1: tty("idle", ["1"]), // only the shell, in front, with the session (an older Muxy)
    t2: tty("busy", ["2"]), // a program in front below a shell that has no session
    t3: tty("idle", ["3"]), // the shell has no session, a program that is not in front has it: the tty maps to that session
    t4: tty("busy", ["4"]), // no process in front, so nothing says that the shell is in front (a program of another user can be)
    t5: tty("busy", ["5"]), // a foreground program whose shell is not a member
    t6: tty("busy", []), // a shell below the shell
    t7: tty("idle", []), // a bare shell with no Muxy values
    t8: tty("busy", []), // a program in front with no Muxy values
    t9: tty("idle", []), // a login shell: "-zsh"
    t10: tty("busy", ["10"]), // a program that Muxy started with no shell
    t11: tty("busy", []), // tmux next to the shell
    t12: tty("busy", []), // a name that only starts like a shell
    t13: tty("busy", []),
    t14: tty("busy", []),
    t15: tty("busy", []),
    t16: tty("idle", ["16", "17"]), // two sessions in one tty: the caller sees the conflict
    t17: tty("idle", [], null), // each member is compared with its own Muxy server; two servers give no key
    t18: tty("idle", [], ""), // a server with no key
    t19: tty("idle", [], null), // a server that is not in the map
    t20: tty("idle", []),
  });
  assert.deepEqual(perl("print encode_json(terminal_states({}, {}));"), {});
  // Every shell that the list names counts, and a few programs that are not shells do not.
  const names = ["sh", "bash", "zsh", "fish", "dash", "ksh", "mksh", "tcsh", "csh", "nu", "elvish", "xonsh", "pwsh", "claude", "codex", "node", "python3", "tmux", "login", "screen", "ZSH", "zsh.sh"];
  const byName = Object.fromEntries(names.map((name, index) => [index + 1, [1, 1, 1, null, `/x/${name}`, `t${index + 1}`]]));
  const states = perl(code, { members: byName, keys });
  assert.deepEqual(names.filter((_, index) => states[`t${index + 1}`].state === "idle"), names.slice(0, 13));
});

test("F: a tty with one session gives its state, a conflict gives busy, and the sessions with no tty are idle only by elimination", () => {
  // A profile key is "<muxy program>\0<profile>". K and K2 are two app paths with the same profile; L has another profile.
  const key = (program, profile) => `${program}\u0000${profile}`;
  const K = key("/A.app/Contents/MacOS/muxy", "/k");
  const K2 = key("/B.app/Contents/MacOS/muxy", "/k");
  const L = key("/A.app/Contents/MacOS/muxy", "/l");
  // A tty: [state, sessions, profile key]. The base: key K has one agent tty (busy) and two bare shells (idle).
  const base = { t1: ["busy", ["1"], K], t2: ["idle", [], K], t3: ["idle", [], K] };
  // The probe of a copied session ID: the program of t2 has session 111, the session of the bare shell t; 222 is the real session of t2.
  const copied = { t2: ["busy", ["111"], K], t: ["idle", [], K] };
  // Unless a case says otherwise: one server has the profile /k, the same process in both lists; the after list is the before list;
  // the scan asked no server about its agents.
  const cases = [
    // [note, case, expected F, expected session list questions]
    ["the counts match and every tty with no session is idle", { before: base, live: { [K]: ["1", "2", "3"] } }, { 1: "busy", 2: "idle", 3: "idle" }, [K]],
    ["a mapped tty that is idle", { before: { ...base, t1: ["idle", ["1"], K] }, live: { [K]: ["1", "2", "3"] } }, { 1: "idle", 2: "idle", 3: "idle" }, [K]],
    ["only bare shells", { before: { t2: ["idle", [], K] }, live: { [K]: ["7"] } }, { 7: "idle" }, [K]],
    ["one tty with no session is busy", { before: { ...base, t3: ["busy", [], K] }, live: { [K]: ["1", "2", "3"] } }, { 1: "busy" }, []],
    ["more live sessions than ttys with no session", { before: base, live: { [K]: ["1", "2", "3", "4"] } }, { 1: "busy" }, [K]],
    ["fewer live sessions than ttys with no session", { before: base, live: { [K]: ["1", "2"] } }, { 1: "busy" }, [K]],
    ["a mapped session that is not live", { before: base, live: { [K]: ["2", "3"] } }, { 1: "busy" }, [K]],
    ["two servers with the profile", { before: base, live: { [K]: ["1", "2", "3"] }, servers: { "/k": ["100 start", "200 start"] } }, { 1: "busy" }, []],
    ["two servers with the same profile from different app paths", {
      before: { t2: ["idle", [], K], t5: ["idle", [], K2] }, live: { [K]: ["2"], [K2]: ["5"] }, servers: { "/k": ["100 start", "200 start"] },
    }, {}, []],
    ["muxy_servers gives no list: a server has no key, or its arguments cannot be read", { before: base, live: { [K]: ["1", "2", "3"] }, servers: null }, { 1: "busy" }, []],
    // The first process list allows the question. The second one shows a change, so the answer is not used.
    ["two servers with the profile in the after list", { before: base, live: { [K]: ["1", "2", "3"] }, serversAfter: { "/k": ["100 start", "200 start"] } }, { 1: "busy" }, [K]],
    ["another server process in the after list", { before: base, live: { [K]: ["1", "2", "3"] }, serversAfter: { "/k": ["101 start"] } }, { 1: "busy" }, [K]],
    ["no server with the profile in the after list", { before: base, live: { [K]: ["1", "2", "3"] }, serversAfter: {} }, { 1: "busy" }, [K]],
    ["muxy_servers gives no list in the after list", { before: base, live: { [K]: ["1", "2", "3"] }, serversAfter: null }, { 1: "busy" }, [K]],
    ["a tty with no session ended before the after list", { before: base, after: { t1: base.t1, t2: base.t2 }, live: { [K]: ["1", "2", "3"] } }, { 1: "busy" }, [K]],
    ["a tty with no session is busy in the after list", { before: base, after: { ...base, t3: ["busy", [], K] }, live: { [K]: ["1", "2", "3"] } }, { 1: "busy" }, [K]],
    ["a new tty with no session in the after list", { before: base, after: { ...base, t4: ["idle", [], K] }, live: { [K]: ["1", "2", "3"] } }, { 1: "busy" }, [K]],
    ["a tty with no session gets a session in the after list", { before: base, after: { ...base, t3: ["idle", ["3"], K] }, live: { [K]: ["1", "2", "3"] } }, { 1: "busy" }, [K]],
    ["a conflict that only the after list shows", { before: base, after: { ...base, t1: ["busy", ["1", "9"], K] }, live: { [K]: ["1", "2", "3"] } }, { 1: "busy" }, [K]],
    ["no answer from the server", { before: base, live: { [K]: null } }, { 1: "busy" }, [K]],
    ["two sessions in one tty", { before: { ...base, t1: ["idle", ["1", "9"], K] }, live: { [K]: ["1", "9", "2", "3"] } }, { 1: "busy", 9: "busy" }, []],
    ["one session in two ttys", { before: { ...base, t4: ["idle", ["1"], K] }, live: { [K]: ["1", "2", "3"] } }, { 1: "busy" }, []],
    ["no tty with no session", { before: { t1: base.t1 }, live: { [K]: ["1"] } }, { 1: "busy" }, []],
    ["a server with no key keeps only the mapped part", { before: { t1: ["busy", ["1"], ""], t2: ["idle", [], ""] }, live: { "": ["1", "2"] }, servers: { "": ["100 start"] } }, { 1: "busy" }, []],
    ["a tty with more than one server", { before: { t1: ["busy", ["1"], K], t2: ["idle", [], null] }, live: { [K]: ["1", "2"] } }, { 1: "busy" }, []],
    ["two keys: one gives its sessions, the other has a busy tty", {
      before: { ...base, t5: ["idle", [], L], t6: ["busy", [], L] }, live: { [K]: ["1", "2", "3"], [L]: ["5", "6"] }, servers: { "/k": ["100 start"], "/l": ["300 start"] },
    }, { 1: "busy", 2: "idle", 3: "idle" }, [K]],
    ["a live session that a tty of another key maps", {
      before: { t2: ["idle", [], K], t5: ["busy", ["7"], L] }, live: { [K]: ["7"] }, servers: { "/k": ["100 start"], "/l": ["300 start"] },
    }, { 7: "busy" }, [K]],
    ["the same live session with no tty under two keys", {
      before: { t2: ["idle", [], K], t5: ["idle", [], L] }, live: { [K]: ["8"], [L]: ["8"] }, servers: { "/k": ["100 start"], "/l": ["300 start"] },
    }, {}, [K, L]],
    // A copied session ID. The server sees the agents of each terminal: an agent in a session that no tty maps has the Muxy values of another pane.
    ["the server sees an agent in a live session that no tty maps", { before: copied, live: { [K]: ["111", "222"] }, agents: { [K]: { 222: "claude" } } }, { 111: "busy" }, [K]],
    ["the server sees the agent only in its own mapped session", { before: copied, live: { [K]: ["111", "222"] }, agents: { [K]: { 111: "claude" } } }, { 111: "busy", 222: "idle" }, [K]],
    ["the server was asked about its agents and gave no valid answer", { before: copied, live: { [K]: ["111", "222"] }, agents: { [K]: null } }, { 111: "busy" }, [K]],
    ["the limit: a program that is not an agent has the session of another pane", { before: copied, live: { [K]: ["111", "222"] } }, { 111: "busy", 222: "idle" }, [K]],
  ];
  const code = String.raw`
    my $ttys = sub { my ($list) = @_; +{ map { my $r = $list->{$_}; $_ => { state => $r->[0], sessions => $r->[1], key => $r->[2] } } keys %$list } };
    print encode_json([map {
      my $case = $_;
      my $servers = exists $case->{servers} ? $case->{servers} : { "/k" => ["100 start"] };
      my $servers_after = exists $case->{serversAfter} ? $case->{serversAfter} : $servers;
      my $before = $ttys->($case->{before});
      my $asks = session_questions($before, $servers);
      my %live;
      for my $key (@$asks) {
        my $sessions = $case->{live}{$key};
        $live{$key} = $sessions ? { map { $_ => 1 } @$sessions } : undef;
      }
      my $states = session_states($before, $ttys->($case->{after} // $case->{before}), $servers, $servers_after, \%live, $case->{agents} // {});
      +{ states => $states, asks => $asks };
    } @$in]);`;
  const result = perl(code, cases.map(([, input]) => input));
  cases.forEach(([note, , states, asks], index) => assert.deepEqual(result[index], { states, asks }, note));
});

test("muxy_servers lists the Muxy servers of this user by profile, and gives no list with a server that has no key", () => {
  const app = (name) => `/Applications/${name}.app/Contents/MacOS/muxy-server`;
  // pid -> [the arguments that procargs gives (null: they cannot be read), program path in ps, another user, duplicate].
  const good = (name, profile) => [app(name), [app(name), "--socket", `${profile}/server.sock`]];
  const args = {
    100: good("Muxy", "/p1"), 200: good("Muxy", "/p2"), 300: good("Muxy Beta", "/p1"), 400: null,
    500: ["/opt/muxy/muxy-server", ["/opt/muxy/muxy-server", "--socket", "/p3/server.sock"]], 600: [app("Muxy"), [app("Muxy")]],
    700: [app("Muxy"), [app("Muxy"), "--socket", "/p4/server.sock", "--socket", "/p5/server.sock"]], 800: good("Muxy", "/p6"), 900: good("Muxy", "/p7"),
  };
  const process = (pid, { comm = app("Muxy"), other = false, duplicate = false } = {}) => ({ pid, comm, other, duplicate });
  const key = (name, profile) => `/Applications/${name}.app/Contents/MacOS/muxy\u0000${profile}`;
  const cases = [
    // [note, processes, expected servers by profile, expected pid -> key]
    ["two servers with two profiles; another program and a server of another user do not count",
      [process(100), process(200), process(800, { comm: "/bin/zsh" }), process(900, { other: true })],
      { "/p1": ["100 s100"], "/p2": ["200 s200"] }, { 100: key("Muxy", "/p1"), 200: key("Muxy", "/p2") }],
    ["two servers with the same profile from two app paths", [process(100), process(300, { comm: app("Muxy Beta") })],
      { "/p1": ["100 s100", "300 s300"] }, { 100: key("Muxy", "/p1"), 300: key("Muxy Beta", "/p1") }],
    ["a server whose arguments cannot be read", [process(100), process(400)], null, { 100: key("Muxy", "/p1"), 400: "" }],
    ["a server outside an app bundle", [process(100), process(500, { comm: "/opt/muxy/muxy-server" })], null, { 100: key("Muxy", "/p1"), 500: "" }],
    ["a server with no --socket argument", [process(100), process(600)], null, { 100: key("Muxy", "/p1"), 600: "" }],
    ["a server with two --socket arguments", [process(100), process(700)], null, { 100: key("Muxy", "/p1"), 700: "" }],
    ["a server that ps shows two times", [process(100), process(200, { duplicate: true })], null, { 100: key("Muxy", "/p1"), 200: "" }],
    ["no server", [process(800, { comm: "/bin/zsh" })], {}, {}],
  ];
  const code = String.raw`no warnings 'redefine';
    *procargs = sub { my $found = $in->{args}{ $_[0] }; return $found ? { exe => $found->[0], argv => $found->[1], env => [] } : undef };
    print encode_json([map {
      my %list = map { $_->{pid} => { uid => $_->{other} ? $< + 1 : $<, comm => $_->{comm}, start => "s$_->{pid}", duplicate => $_->{duplicate} } } @$_;
      my %key_of;
      my $servers = muxy_servers(\%list, \%key_of);
      +{ servers => $servers, keys => \%key_of };
    } @{ $in->{cases} }]);`;
  const result = perl(code, { args, cases: cases.map(([, processes]) => processes) });
  cases.forEach(([note, , servers, keys], index) => assert.deepEqual(result[index], { servers, keys }, note));
});

test("a key that needs both questions runs server status one time, and no question runs without a server", () => {
  const folderOf = join(base, "muxy-ask");
  mkdirSync(folderOf);
  const program = join(folderOf, "muxy");
  writeFileSync(program, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const answers = {
    "server status --json": "{}",
    "activity list --json": '{"agents":[{"session":"5","provider":"Claude"}]}',
    "session list --json": '[{"id":"5","status":"Live"},{"id":"6","status":"Live"}]',
  };
  // Each run asks about the agents and then about the sessions, for each key in turn, as the scan does.
  const code = String.raw`no warnings 'redefine';
    my @calls;
    *run_capture = sub { my (undef, @command) = @_; push @calls, "$ENV{MUXY_DIR}|@command"; return $in->{answers}{"@command"} };
    my %up;
    my @found = map { my $key = $_; [muxy_agents($key, \%up), muxy_sessions($key, \%up)] } @{ $in->{keys} };
    print encode_json({ calls => \@calls, found => \@found });`;
  const run = (keys, given = answers) => perl(code, { keys, answers: given });
  const key = (profile, path = program) => `${path}\u0000${profile}`;
  assert.deepEqual(run([key("/p1")]), {
    calls: ["/p1|server status --json", "/p1|activity list --json", "/p1|session list --json"],
    found: [[{ 5: "claude" }, { 5: 1, 6: 1 }]],
  });
  assert.deepEqual(run([key("/p1"), key("/p2")]).calls, [
    "/p1|server status --json", "/p1|activity list --json", "/p1|session list --json",
    "/p2|server status --json", "/p2|activity list --json", "/p2|session list --json",
  ], "one server status for each key");
  const down = run([key("/p1")], { ...answers, "server status --json": null });
  assert.deepEqual(down, { calls: ["/p1|server status --json"], found: [[null, null]] }, "no question after server status found no server, and no second server status");
  assert.deepEqual(run([key("/p1", join(folderOf, "missing"))]), { calls: [], found: [[null, null]] }, "no muxy program");
});

test("each key's session list runs right after its own activity list, so no question to another server runs between them", () => {
  const folderOf = join(base, "ask-servers");
  mkdirSync(folderOf);
  const program = join(folderOf, "muxy");
  writeFileSync(program, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const key = (profile) => `${program}\u0000${profile}`;
  const answers = {
    "server status --json": "{}",
    "activity list --json": '{"agents":[{"session":"5","provider":"Codex"}]}',
    "session list --json": '[{"id":"5","status":"Live"}]',
  };
  // Profiles in `down` have no server: server status gives nothing there. Profiles in `bad` give an activity list that is not JSON.
  const code = String.raw`no warnings 'redefine';
    my @calls;
    *run_capture = sub { my (undef, @command) = @_; push @calls, "$ENV{MUXY_DIR}|@command"; return undef if $in->{down}{ $ENV{MUXY_DIR} } && "@command" eq "server status --json"; return "not json" if $in->{bad}{ $ENV{MUXY_DIR} } && "@command" eq "activity list --json"; return $in->{answers}{"@command"} };
    my ($agents, $live) = ask_servers($in->{agents}, $in->{questions});
    my $profiles = sub { my ($by_key) = @_; +{ map { (split /\0/, $_)[1] => $by_key->{$_} } keys %$by_key } };
    print encode_json({ calls => \@calls, agents => $profiles->($agents), live => $profiles->($live) });`;
  // /a has agents and terminals with no session, /b has only agents, /c has only terminals with no session. /a is in the agent list two times.
  const run = (down = {}, bad = {}) => perl(code, { agents: [key("/a"), key("/b"), key("/a")], questions: [key("/a"), key("/c")], answers, down, bad });
  assert.deepEqual(run(), {
    calls: ["/a|server status --json", "/a|activity list --json", "/a|session list --json", "/b|server status --json", "/b|activity list --json", "/c|server status --json", "/c|session list --json"],
    agents: { "/a": { 5: "codex" }, "/b": { 5: "codex" } },
    live: { "/a": { 5: 1 }, "/c": { 5: 1 } },
  });
  assert.deepEqual(run({ "/a": 1 }), {
    calls: ["/a|server status --json", "/b|server status --json", "/b|activity list --json", "/c|server status --json", "/c|session list --json"],
    agents: { "/a": null, "/b": { 5: "codex" } },
    live: { "/a": null, "/c": { 5: 1 } },
  }, "no question to a profile with no server, and one server status for it");
  assert.deepEqual(run({}, { "/a": 1 }), {
    calls: ["/a|server status --json", "/a|activity list --json", "/b|server status --json", "/b|activity list --json", "/c|server status --json", "/c|session list --json"],
    agents: { "/a": null, "/b": { 5: "codex" } },
    live: { "/a": null, "/c": { 5: 1 } },
  }, "no session list after an activity list that cannot be used: the scan cannot use the sessions of that server");
  assert.deepEqual(perl(code, { agents: [], questions: [], answers }), { calls: [], agents: {}, live: {} }, "no question at all");
});

test("the live sessions come only from the id and the status of each item of a JSON array", () => {
  const cases = [
    ['[{"id":"5","status":"Live","directory":"/x","name":"a"},{"id":"6","status":"Exited"},{"id":"7"},{"id":"8","status":"live"},{"id":"9","status":["Live"]}]', { 5: 1 }],
    ['[{"id":5,"status":"Live"},{"id":18446744073709551615,"status":"Live"},{"id":"9007199254740993","status":"Live"}]', { "5": 1, "18446744073709551615": 1, "9007199254740993": 1 }],
    ["[]", {}],
    ["  [ ]\n", {}],
    ["{}", null],
    ['{"sessions":[]}', null],
    ["not json", null],
    ["", null],
    ['["5"]', null],
    ['[{"id":"5","status":"Live"},null]', null],
    ['[{"status":"Live"}]', null],
    ['[{"id":"0","status":"Live"}]', null],
    ['[{"id":"007","status":"Live"}]', null],
    ['[{"id":"x","status":"Live"}]', null],
    ['[{"id":"18446744073709551616","status":"Live"}]', null],
    ['[{"id":18446744073709551616,"status":"Live"}]', null],
    ['[{"id":1.5,"status":"Live"}]', null],
    ['[{"id":5.0,"status":"Live"}]', null],
    ['[{"id":5e0,"status":"Live"}]', null],
    ['[{"id":true,"status":"Live"}]', null],
    ['[{"id":["5"],"status":"Live"}]', null],
    ['[{"id":{"n":"5"},"status":"Live"}]', null],
    ['[{"id":"5","status":"Live"},{"id":"5","status":"Exited"}]', null],
    ['[{"id":"5","status":"Live"},{"id":5,"status":"Live"}]', null],
  ];
  const result = perl("print encode_json([map { live_sessions($_) } @$in]);", cases.map(([text]) => text));
  cases.forEach(([text, expected], index) => assert.deepEqual(result[index], expected, text));
});

test("lsof_name decodes the escapes of lsof -F and rejects any other backslash sequence", () => {
  // lsof writes a backslash as \\, the bytes b f n r t as \b \f \n \r \t, and a byte that is not printable ASCII as \xNN.
  // A caret stays a caret. The result is a byte string, never a character string.
  const hex = (text) => Buffer.from(text).toString("hex");
  const cases = [
    ["/plain/name.lock", hex("/plain/name.lock")],
    ["/with space/x", hex("/with space/x")],
    ["", ""],
    ["a\\\\b", hex("a\\b")],
    ["\\\\\\\\", hex("\\\\")],
    ["\\\\n", hex("\\n")],
    ["\\xd0\\x94\\xd0\\xbe", hex("\u0414\u043e")],
    ["/h/\\xd0\\x94 \\xc3\\xa9", hex("/h/\u0414 \u00e9")],
    ["\\xD0\\x94", hex("\u0414")],
    ["\\x7f", "7f"],
    ["\\x00", "00"],
    ["\\n\\t\\r\\f\\b", "0a090d0c08"],
    ["a\\nb\\tc", hex("a\nb\tc")],
    ["car^et ^A ^[", hex("car^et ^A ^[")],
    ["x\\\\\\xd0\\x94\\n", hex("x\\\u0414\n")],
    ["\\a", null], ["\\v", null], ["\\0", null], ["\\q", null], ["\\u0414", null], ["\\ ", null], ["\\/", null],
    ["\\x", null], ["\\x1", null], ["\\xg0", null], ["\\x1g", null], ["\\x 1", null],
    ["a\\", null], ["\\", null], ["\\\\\\", null], ["/ok/\\xd0\\x94/\\q", null],
  ];
  const code = String.raw`print encode_json([map { my $name = lsof_name($_); defined $name ? [unpack("H*", $name), utf8::is_utf8($name) ? 1 : 0] : undef } @$in]);`;
  assert.deepEqual(perl(code, cases.map(([text]) => text)), cases.map(([, expected]) => (expected === null ? null : [expected, 0])));
});

test("open_files reads the f and n lines of one lsof call, and gives undef without a usable answer", () => {
  const hex = (text) => Buffer.from(text).toString("hex");
  const out = (...lines) => `${lines.join("\n")}\n`;
  const cases = [
    // [pid, the lsof output (null: lsof failed), the expected cwd and names]
    [123, out("p123", "fcwd", "n/work/dir", "ftxt", "n/bin/x", "f3", "n/h/a b", "f4", "n->0x1", "f5", "ncount=0, state=0x8"),
      { cwd: hex("/work/dir"), names: ["/bin/x", "/h/a b", "->0x1", "count=0, state=0x8"].map(hex) }],
    [123, out("p123", "fcwd", "n/w/\\xd0\\x94 \\\\ \\n", "f3", "n/h/\\xd0\\xbe\\t.lock"), { cwd: hex("/w/\u0414 \\ \n"), names: [hex("/h/\u043e\t.lock")] }],
    [123, out("p123", "fcwd", "n/w/\\q", "f3", "n/h/ok"), { cwd: null, names: [hex("/h/ok")] }],
    [123, out("p123", "fcwd", "n/w", "f3", "n/h/\\q", "f4", "n/h/ok", "f5", "n/h/\\"), { cwd: hex("/w"), names: [hex("/h/ok")] }],
    [123, out("p123", "fcwd", "n/a", "f3", "n/h/x", "fcwd", "n/b"), { cwd: null, names: [hex("/h/x")] }],
    [123, out("p123", "f3", "n/h/x"), { cwd: null, names: [hex("/h/x")] }],
    [123, out("p123", "fcwd", "f3", "n/h/x"), { cwd: null, names: [hex("/h/x")] }],
    [123, out("p123", "n/before/any/f", "fcwd", "n/w"), { cwd: hex("/w"), names: [] }],
    [123, "p123\nfcwd\nn/w", { cwd: hex("/w"), names: [] }],
    [123, out("p123", "fcwd", "n/w", "ftxt", "n/a", "ftxt", "n/a"), { cwd: hex("/w"), names: [hex("/a"), hex("/a")] }],
    [123, "", null],
    [123, null, null],
    [123, out("p999", "fcwd", "n/w"), null],
    [123, out("fcwd", "n/w"), null],
    [123, out("p123", "fcwd", "n/w", "p456", "fcwd", "n/v"), null],
    [123, out("p123", "p123", "fcwd", "n/w"), null],
    [123, "garbage", null],
  ];
  const code = String.raw`no warnings;
    my @result;
    for my $case (@$in) {
      my @calls;
      *run_capture = sub { push @calls, [@_]; return $case->{output} };
      my $files = open_files($case->{pid});
      my $hex = sub { defined $_[0] ? unpack("H*", $_[0]) : undef };
      my $flagged = $files ? grep({ utf8::is_utf8($_) } grep { defined } $files->{cwd}, @{ $files->{names} }) : 0;
      push @result, { calls => \@calls, flagged => $flagged, files => $files ? { cwd => $hex->($files->{cwd}), names => [map { $hex->($_) } @{ $files->{names} }] } : undef };
    }
    print encode_json(\@result);`;
  const result = perl(code, cases.map(([pid, output]) => ({ pid: String(pid), output })));
  assert.deepEqual(result.map((item) => item.files), cases.map(([, , expected]) => expected));
  const command = ["/usr/sbin/lsof", "-a", "-n", "-P", "-w", "-p", "123", "-F", "fn"];
  for (const item of result) assert.deepEqual(item.calls, [command], "one lsof call, with these arguments");
  for (const item of result) assert.equal(item.flagged, 0, "every name is a byte string");
});

test("open_files with the real lsof gives names with spaces, backslashes, newlines and non-ASCII letters as the same bytes", () => {
  const folder = join(base, "lsof-names", "\u041a\u043e\u0434\u0435\u043a\u0441 \u00e9 \\ x\ny\tz");
  mkdirSync(folder, { recursive: true });
  const names = ["\u0424\u0430\u0439\u043b \u00e9.lock", "back\\slash.lock", "new\nline.lock", "tab\there.lock", "sp ace.lock"];
  const code = String.raw`my $dir = Cwd::realpath(encode_utf8_bytes($in->{dir}));
    sub encode_utf8_bytes { my $s = $_[0]; utf8::encode($s); return $s }
    my @held = map { my $path = "$dir/" . encode_utf8_bytes($_); open(my $handle, "<", $path) or die "$path: $!"; [$path, $handle] } @{ $in->{names} };
    chdir($dir) or die $!;
    my $files = open_files($$);
    my %have = map { $_ => 1 } @{ $files->{names} };
    print encode_json({ same_cwd => $files->{cwd} eq $dir ? 1 : 0, held => [map { $have{ $_->[0] } ? 1 : 0 } @held], flagged => scalar(grep { utf8::is_utf8($_) } @{ $files->{names} }) });`;
  for (const name of names) writeFileSync(join(folder, name), "");
  assert.deepEqual(perl(code, { dir: folder, names }), { same_cwd: 1, held: names.map(() => 1), flagged: 0 });
});

test("codex_lock takes the one held lock that has a marker, and says why it cannot decide", () => {
  const root = join(base, "locks");
  const ids = { a: L, b: U4 };
  const make = (name, locks, markers) => {
    const home = join(root, name);
    mkdirSync(join(home, "thread-writer-locks"), { recursive: true });
    mkdirSync(join(home, "tui-thread-reference-capabilities"), { recursive: true });
    for (const id of locks) writeFileSync(join(home, "thread-writer-locks", `${id}.lock`), "");
    for (const id of markers) writeFileSync(join(home, "tui-thread-reference-capabilities", id), "");
    return realpathSync(home);
  };
  const lock = (home, id) => join(home, "thread-writer-locks", `${id}.lock`);
  const one = make("one", [ids.a, ids.b], [ids.a]);
  const both = make("both", [ids.a, ids.b], [ids.a, ids.b]);
  const noMarker = make("no-marker", [ids.a, ids.b], []);
  const plain = make("plain", [ids.a], [ids.a]);
  const letters = make("\u041a\u043e\u0434\u0435\u043a\u0441 \u00e9", [ids.a], [ids.a]);
  symlinkSync(plain, join(root, "link-to-plain"));
  writeFileSync(join(root, "a-file"), "");
  // A marker that is a dangling symlink still exists: the program asks lstat and never follows or opens it.
  const dangling = make("dangling", [ids.a], []);
  symlinkSync(join(root, "nothing"), join(dangling, "tui-thread-reference-capabilities", ids.a));
  const upper = make("upper", [ids.a], [ids.a]);
  const cases = [
    // [environment, the names of the open files (null: no answer from lsof), the expected result]
    [[`CODEX_HOME=${one}`], [lock(one, ids.a), lock(one, ids.b)], ["ok", ids.a]],
    [[`CODEX_HOME=${one}`], [lock(one, ids.b), lock(one, ids.a)], ["ok", ids.a]],
    [[`CODEX_HOME=${one}`], [lock(one, ids.a), lock(one, ids.a), lock(one, ids.b)], ["ok", ids.a], "the same lock twice is one candidate"],
    [[`CODEX_HOME=${one}`, "HOME=/h"], [lock(one, ids.b)], ["none"], "a lock with no marker does not count"],
    [[`CODEX_HOME=${one}`], [lock(one, ids.a), "/etc/hosts", "/dev/null", `${one}/other.lock`], ["ok", ids.a]],
    [[`CODEX_HOME=${both}`], [lock(both, ids.a), lock(both, ids.b)], ["many"]],
    [[`CODEX_HOME=${both}`], [lock(both, ids.a)], ["ok", ids.a]],
    [[`CODEX_HOME=${noMarker}`], [lock(noMarker, ids.a), lock(noMarker, ids.b)], ["none"]],
    [[`CODEX_HOME=${one}`], [], ["none"]],
    [[`CODEX_HOME=${one}`], ["/usr/lib/dyld"], ["none"]],
    // Only a file directly in <home>/thread-writer-locks, named <uuid>.lock with a lower-case UUID.
    [[`CODEX_HOME=${both}`], [
      `${both}/${ids.a}.lock`, `${both}/thread-writer-locks/sub/${ids.a}.lock`, `${both}/thread-writer-locks/${ids.a}.lock.bak`,
      `${both}/thread-writer-locks/${ids.a}`, `${both}/thread-writer-locks/not-a-uuid.lock`, `${both}/thread-writer-locks/${ids.a.toUpperCase()}.lock`,
      `${both}/thread-writer-locks/x${ids.a}.lock`, `${both}/thread-writer-locks/${ids.a}.lock\n`, `${both}/thread-writer-locks//${ids.a}.lock`,
      `${both}x/thread-writer-locks/${ids.a}.lock`, `${one}/thread-writer-locks/${ids.a}.lock`,
    ], ["none"]],
    [[`CODEX_HOME=${upper}`], [`${upper}/thread-writer-locks/${ids.a.toUpperCase()}.lock`], ["none"], "an upper-case UUID is not a Codex lock"],
    [[`CODEX_HOME=${dangling}`], [lock(dangling, ids.a)], ["ok", ids.a], "a marker that only lstat sees"],
    [[`CODEX_HOME=${letters}`], [lock(letters, ids.a)], ["ok", ids.a], "a home with a name that is not ASCII"],
    [[`CODEX_HOME=${join(root, "link-to-plain")}`], [lock(plain, ids.a)], ["ok", ids.a], "the files that lsof names have the real path"],
    [[`CODEX_HOME=${join(root, "link-to-plain")}`], [lock(join(root, "link-to-plain"), ids.a)], ["none"], "lsof never gives a path through a symlink"],
    [[`HOME=${root}`, `CODEX_HOME=${one}`], [lock(one, ids.a)], ["ok", ids.a]],
    [[`HOME=${realpathSync(join(root, "one", ".."))}`], [lock(one, ids.a)], ["unknown-home"], "HOME/.codex does not exist"],
    // The home folder decides first, then the lsof answer.
    [[], [lock(one, ids.a)], ["unknown-home"]],
    [["HOME=relative"], [lock(one, ids.a)], ["unknown-home"]],
    [["CODEX_HOME=relative", "HOME=relative"], [lock(one, ids.a)], ["unknown-home"]],
    [[`CODEX_HOME=${join(root, "missing")}`], [lock(one, ids.a)], ["unknown-home"]],
    [[`CODEX_HOME=${join(root, "a-file")}`], [lock(one, ids.a)], ["unknown-home"]],
    [[`CODEX_HOME=${one}`, `CODEX_HOME=${both}`, "HOME=/nowhere"], [lock(one, ids.a)], ["unknown-home"], "two CODEX_HOME values"],
    [[], null, ["unknown-home"]],
    [[`CODEX_HOME=${one}`], null, ["failed"]],
  ];
  const code = String.raw`my $bytes = sub { my $s = $_[0]; utf8::encode($s); return $s };
    print encode_json([map {
      my $case = $_;
      my $files = $case->{names} ? { cwd => undef, names => [map { $bytes->($_) } @{ $case->{names} }] } : undef;
      [codex_lock({ args => { env => [map { $bytes->($_) } @{ $case->{env} }] } }, $files)];
    } @$in]);`;
  const result = perl(code, cases.map(([env, names]) => ({ env, names })));
  cases.forEach(([, , expected, note], index) => assert.deepEqual(result[index], expected, `case ${index}${note ? `: ${note}` : ""}`));
});

test("codex_lock never opens the marker", () => {
  // A FIFO as a marker: an open would wait for a writer. The program asks lstat and goes on.
  const home = join(base, "fifo-home");
  mkdirSync(join(home, "tui-thread-reference-capabilities"), { recursive: true });
  assert.equal(spawnSync("/usr/bin/mkfifo", [join(home, "tui-thread-reference-capabilities", U3)]).status, 0);
  const program = `use JSON::PP; do ${JSON.stringify(collector)} or die($@ || $!);
    print encode_json([codex_lock({ args => { env => ["CODEX_HOME=${realpathSync(home)}"] } }, { cwd => undef, names => ["${realpathSync(home)}/thread-writer-locks/${U3}.lock"] })]);`;
  const run = spawnSync("/usr/bin/perl", ["-e", program], { encoding: "utf8", timeout: 10000 });
  assert.equal(run.error, undefined, "the program waited for a writer");
  assert.deepEqual([run.status, run.stderr, JSON.parse(run.stdout)], [0, "", ["ok", U3]]);
});

test("starting_folders decodes byte arrays and drops relative paths", () => {
  const bytes = (text) => [...Buffer.from(text)];
  const hex = (text) => Buffer.from(text).toString("hex");
  // [the starting_directories value of a state, the folders that the program keeps (pane -> bytes in hex)]
  const cases = [
    [{ a: bytes("/x/Док é"), b: bytes("/tmp/a b/") }, { a: hex("/x/Док é"), b: hex("/tmp/a b/") }],
    [{ a: bytes("relative/x"), b: bytes("~/x"), c: bytes("./x"), d: bytes(""), e: bytes(" /x") }, {}],
    [{ a: [], b: "/x", c: null, d: { x: 1 }, e: 47, f: true }, {}],
    [{ a: [47, 256], b: [47, -1], c: [47, 1.5], d: [47, "a"], e: [47, null], f: [[47]], g: [47, true], i: [47, {}] }, {}],
    [{ a: bytes("/ok"), b: [47, 256], c: bytes("/also ok") }, { a: hex("/ok"), c: hex("/also ok") }],
    [{ a: [47, 255, 128, 0, 47] }, { a: "2fff80002f" }],
    [{}, {}],
  ];
  // States that have no usable starting_directories.
  const none = [{}, { other: { a: bytes("/x") } }, { starting_directories: [bytes("/x")] }, { starting_directories: "/x" }, { starting_directories: null }, { starting_directories: 7 }];
  const code = String.raw`print encode_json([map { my $found = starting_folders($_); +{ map { $_ => [unpack("H*", $found->{$_}), utf8::is_utf8($found->{$_}) ? 1 : 0] } keys %$found } } @$in]);`;
  const result = perl(code, [...cases.map(([value]) => ({ starting_directories: value })), ...none]);
  const want = (folders) => Object.fromEntries(Object.entries(folders).map(([pane, text]) => [pane, [text, 0]]));
  assert.deepEqual(result, [...cases.map(([, folders]) => want(folders)), ...none.map(() => ({}))]);
});

test("same_folder compares the real paths of the folder of the agent and the starting folder of its pane", () => {
  const root = join(base, "same");
  const [a, b, letters] = ["a", "b", "Дом é"].map((name) => {
    mkdirSync(join(root, name), { recursive: true });
    return realpathSync(join(root, name));
  });
  symlinkSync(a, join(root, "link-a"));
  symlinkSync(letters, join(root, "link-letters"));
  const sub = join(a, "sub");
  mkdirSync(sub);
  // [the session of the agent, the folder of the agent (null: lsof gave none), the folders of the sessions, the expected answer]
  const sessions = (extra = {}) => ({ 5: [a], 6: [b], 7: [a, join(root, "link-a")], 8: [a, b], 9: [join(root, "missing")], 10: [a, join(root, "missing")], 11: ["relative"], 12: [letters], 13: [join(root, "link-letters") + "/"], ...extra });
  const cases = [
    ["5", a, "yes"],
    ["5", sub, "no", "a folder below the starting folder"],
    ["5", b, "no"],
    ["5", join(root, "link-a"), "yes", "the agent folder through a symlink"],
    ["5", `${a}/`, "yes"],
    ["6", a, "no"],
    ["6", b, "yes"],
    ["7", a, "yes", "two panes of the session, the same folder"],
    ["7", b, "no"],
    ["8", a, "unknown", "two different starting folders"],
    ["8", b, "unknown"],
    ["9", a, "unknown", "the starting folder is gone"],
    ["10", a, "unknown", "one of two starting folders is gone"],
    ["11", a, "unknown", "a relative starting folder"],
    ["5", null, "unknown", "no folder of the agent"],
    ["5", join(root, "missing"), "unknown", "the folder of the agent is gone"],
    ["5", "relative", "unknown"],
    ["14", a, "unknown", "no pane for this session"],
    ["5", a, "unknown", "the session has no folders", { 5: [] }],
    ["12", letters, "yes", "a folder with a name that is not ASCII"],
    ["12", a, "no"],
    ["13", letters, "yes", "through a symlink and with a trailing slash"],
    ["5", a, "unknown", "lsof gave no answer", "no-files"],
  ];
  const code = String.raw`my $bytes = sub { my $s = $_[0]; utf8::encode($s); return $s };
    print encode_json([map {
      my $case = $_;
      my %by_session = map { my $session = $_; $session => { map { $bytes->($_) => 1 } @{ $case->{sessions}{$session} } } } keys %{ $case->{sessions} };
      my $files = $case->{nofiles} ? undef : { cwd => defined $case->{cwd} ? $bytes->($case->{cwd}) : undef, names => [] };
      same_folder({ session => $case->{session} }, $files, \%by_session);
    } @$in]);`;
  const input = cases.map(([session, cwd, , note, option]) => ({
    session, cwd, sessions: sessions(typeof option === "object" ? option : {}), nofiles: option === "no-files",
  }));
  const result = perl(code, input);
  cases.forEach(([, , expected, note], index) => assert.equal(result[index], expected, `case ${index}${typeof note === "string" ? `: ${note}` : ""}`));
});

test("read_profiles keeps the starting folders of the panes by session, and prints what it printed before", () => {
  const root = join(base, "profiles");
  const home = join(root, "home");
  const first = join(root, "first");
  const second = join(home, "Library", "Application Support", "Muxy 2");
  mkdirSync(first, { recursive: true });
  mkdirSync(second, { recursive: true });
  const bytes = (text) => JSON.stringify([...Buffer.from(text)]);
  const id = (c) => c.repeat(32);
  const terminal = (pane, session) => `{"id":"${pane}","content":{"type":"terminal","session":${session}}}`;
  const state = (panes, folders) => `{"projects":[{"id":"${id("a")}","tabs":[{"id":"${id("b")}","panes":[${panes.join(",")}]}]}],"starting_directories":{${folders.join(",")}}}`;
  writeFileSync(join(first, "desktop-state.json"), state(
    [terminal(id("1"), "11"), terminal(id("2"), "12"), terminal(id("3"), "13"), terminal(id("4"), "14"), `{"id":"${id("5")}","content":{"type":"browser","url":"x"}}`, `{"id":"${id("6")}","content":{"type":"terminal"}}`],
    [`"${id("1")}":${bytes("/first/one")}`, `"${id("3")}":${bytes("relative")}`, `"${id("4")}":${bytes("/first/Дом")}`, `"${id("5")}":${bytes("/first/browser")}`, `"${id("6")}":${bytes("/first/no-session")}`],
  ));
  writeFileSync(join(second, "desktop-state.json"), state([terminal(id("7"), "11"), terminal(id("8"), "15")], [`"${id("7")}":${bytes("/second/one")}`, `"${id("8")}":${bytes("/second/five")}`]));
  const code = String.raw`$ENV{HOME} = $in->{home}; $ENV{MUXY_DIR} = $in->{first};
    my $buffer = ""; open(my $out, ">", \$buffer) or die $!; my $old = select($out);
    my %by_session; my $good = read_profiles(\%by_session);
    select($old); close($out);
    print encode_json({ good => $good, printed => $buffer, folders => { map { my $s = $_; $s => [sort map { unpack("H*", $_) } keys %{ $by_session{$s} }] } keys %by_session } });`;
  const result = perl(code, { home, first });
  const hex = (text) => Buffer.from(text).toString("hex");
  assert.equal(result.good, 2);
  assert.deepEqual(result.printed.trimEnd().split("\n"), [
    "D\t1\tok", `I\t1\t-`,
    `M\t1\t${id("1")}\t${id("b")}\t-\t11`, `M\t1\t${id("2")}\t${id("b")}\t-\t12`, `M\t1\t${id("3")}\t${id("b")}\t-\t13`, `M\t1\t${id("4")}\t${id("b")}\t-\t14`, `M\t1\t${id("6")}\t${id("b")}\t-\t-`,
    "D\t2\tok", `I\t2\t-`,
    `M\t2\t${id("7")}\t${id("b")}\t-\t11`, `M\t2\t${id("8")}\t${id("b")}\t-\t15`,
  ]);
  assert.deepEqual(result.folders, {
    11: [hex("/first/one"), hex("/second/one")].sort(),
    14: [hex("/first/Дом")],
    15: [hex("/second/five")],
  });
});
