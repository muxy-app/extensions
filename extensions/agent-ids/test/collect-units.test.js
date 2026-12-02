import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
