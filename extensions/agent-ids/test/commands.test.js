import { test } from "node:test";
import assert from "node:assert/strict";
import { COMMANDS_KEY, DEFAULT_COMMANDS, checkList, checkRow, collectInput, commandText, readCommands } from "../src/commands.js";

const U1 = "11111111-1111-4111-8111-111111111111";
const FOLDER_ERROR = "The folder must start with / or ~/.";
const ID_ERROR = "The command must contain {id}.";
const LINE_ERROR = "The command must be one line.";
const ONCE_ERROR = "Each folder can be listed once.";
const COUNT_ERROR = "The list can have at most 64 folders.";
const LONG_ERROR = "The folder list is too long.";

const row = (folder, command = "tool {id}") => ({ folder, command });
const bytes = (text) => new TextEncoder().encode(text).length;

test("the storage key and the published defaults", () => {
  assert.equal(COMMANDS_KEY, "resume-commands");
  assert.deepEqual(DEFAULT_COMMANDS, [
    { folder: "~/.claude", command: "claude --resume {id}" },
    { folder: "~/.codex", command: "codex resume {id}" },
  ]);
});

test("defaults are the plain commands", () => assert.deepEqual(readCommands(null), DEFAULT_COMMANDS));

test("readCommands gives a fresh copy of the defaults, so that no caller can change them", () => {
  const first = readCommands(null);
  first[0].command = "changed";
  first.push(row("/x"));
  assert.deepEqual(DEFAULT_COMMANDS, [
    { folder: "~/.claude", command: "claude --resume {id}" },
    { folder: "~/.codex", command: "codex resume {id}" },
  ]);
  assert.notEqual(readCommands(null), readCommands(null));
  assert.notEqual(readCommands(null)[0], readCommands(null)[0]);
  assert.notEqual(readCommands(null), DEFAULT_COMMANDS);
  assert.notEqual(readCommands(null)[0], DEFAULT_COMMANDS[0]);
});

test("readCommands gives the defaults for any bad shape", () => {
  const bad = [
    undefined, "x", 5, true, {}, { folder: "/a", command: "x {id}" },
    ["x"], [null], [undefined], [5], [[]], [[row("/a")]],
    [{}], [{ folder: "/a" }], [{ command: "x {id}" }],
    [{ folder: 1, command: "x {id}" }], [{ folder: "/a", command: 2 }], [{ folder: null, command: "x {id}" }],
    [row("/a"), 5], [row("/a"), { folder: "/b" }],
  ];
  for (const value of bad) assert.deepEqual(readCommands(value), DEFAULT_COMMANDS, JSON.stringify(value));
});

test("readCommands keeps a good list as stored, also rows that checkRow refuses, and returns copies of the rows", () => {
  const stored = [
    { folder: "/a", command: "a --resume {id}" },
    { folder: "relative", command: "no id here", extra: "dropped" },
    { folder: "", command: "two\nlines {id}" },
  ];
  const result = readCommands(stored);
  assert.deepEqual(result, [
    { folder: "/a", command: "a --resume {id}" },
    { folder: "relative", command: "no id here" },
    { folder: "", command: "two\nlines {id}" },
  ]);
  assert.notEqual(result, stored);
  result[0].command = "changed";
  result.push(row("/z"));
  assert.equal(stored[0].command, "a --resume {id}");
  assert.equal(stored.length, 3);
});

test("readCommands keeps an empty list: the owner can delete every row", () => assert.deepEqual(readCommands([]), []));

test("checkRow gives the exact messages and null for a good row", () => {
  for (const folder of ["~", "~/", "~/.claude", "/", "/a/b", "/a b/ü"]) assert.equal(checkRow(row(folder)), null, folder);
  for (const folder of ["", " ", "a", "a/b", "./a", "../a", "~x", "~.claude", " /a", "\\a", null, undefined, 5]) {
    assert.equal(checkRow(row(folder)), FOLDER_ERROR, String(folder));
  }
  for (const command of ["", "claude", "claude --resume", "claude {ID}", "claude {id", "claude id}", "claude { id }", null, undefined, 5]) {
    assert.equal(checkRow({ folder: "/a", command }), ID_ERROR, String(command));
  }
  for (const command of ["x {id}", "{id}", "x {id} {id}", "a b  c {id} -- d"]) assert.equal(checkRow(row("/a", command)), null, command);
});

test("checkRow refuses every control character and the Unicode line separators in the command", () => {
  const refused = [0x00, 0x01, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1b, 0x1f, 0x7f, 0x80, 0x85, 0x9f, 0x2028, 0x2029];
  for (const code of refused) {
    const mark = String.fromCharCode(code);
    assert.equal(checkRow(row("/a", `x${mark} {id}`)), LINE_ERROR, code.toString(16));
    assert.equal(checkRow(row("/a", `${mark}x {id}`)), LINE_ERROR, code.toString(16));
  }
  for (const code of [0x20, 0x21, 0x7e, 0xa0, 0xa1, 0x2027, 0x202a]) {
    assert.equal(checkRow(row("/a", `x${String.fromCharCode(code)} {id}`)), null, code.toString(16));
  }
});

test("checkRow reports the folder first, then the missing {id}, then the line", () => {
  assert.equal(checkRow(row("x", "no id\n")), FOLDER_ERROR);
  assert.equal(checkRow(row("/a", "no id\n")), ID_ERROR);
  assert.equal(checkRow(row("/a", "has {id}\n")), LINE_ERROR);
});

test("checkList is null for the defaults and for an empty list", () => {
  assert.equal(checkList(DEFAULT_COMMANDS), null);
  assert.equal(checkList([]), null);
});

test("checkList gives the first row error in row order, before the duplicate and the limits", () => {
  assert.equal(checkList([row("/a"), row("b"), row("/c", "no id")]), FOLDER_ERROR);
  assert.equal(checkList([row("/a"), row("/c", "no id"), row("b")]), ID_ERROR);
  assert.equal(checkList([row("/a", "x {id}\n"), row("/a")]), LINE_ERROR);
  // A bad row wins over a duplicate that comes earlier in the list.
  assert.equal(checkList([row("/a"), row("/a"), row("/b", "no id")]), ID_ERROR);
});

test("checkList refuses a folder that is listed twice, spelled the same", () => {
  assert.equal(checkList([row("/a"), row("/b"), row("/a", "other {id}")]), ONCE_ERROR);
  assert.equal(checkList([row("~/.claude"), row("~/.claude")]), ONCE_ERROR);
  // Different spellings are different strings. The collector resolves them, but the list is checked as typed.
  assert.equal(checkList([row("/a"), row("/a/")]), null);
  assert.equal(checkList([row("~"), row("~/")]), null);
  assert.equal(checkList([row("/a"), row("/A")]), null);
});

test("checkList allows 64 folders and refuses 65", () => {
  const rows = (count) => Array.from({ length: count }, (_, index) => row(`/f${index}`));
  assert.equal(checkList(rows(63)), null);
  assert.equal(checkList(rows(64)), null);
  assert.equal(checkList(rows(65)), COUNT_ERROR);
  assert.equal(checkList(rows(200)), COUNT_ERROR);
});

test("checkList checks the length of the collector input in UTF-8 bytes: 65536 is allowed", () => {
  const overhead = bytes(collectInput([row("/")])) - 1;
  const exact = [row(`/${"a".repeat(65536 - overhead - 1)}`)];
  assert.equal(bytes(collectInput(exact)), 65536);
  assert.equal(checkList(exact), null);
  const over = [row(`/${"a".repeat(65536 - overhead)}`)];
  assert.equal(bytes(collectInput(over)), 65537);
  assert.equal(checkList(over), LONG_ERROR);
});

test("the length limit counts bytes and JSON escapes, not characters", () => {
  // 40000 two-byte characters are 40000 characters but 80000 bytes.
  const wide = [row(`/${"é".repeat(40000)}`)];
  assert.ok(collectInput(wide).length < 65536);
  assert.equal(checkList(wide), LONG_ERROR);
  // The input is 16 bytes of JSON around the folder. 65536 - 16 = 65520 bytes are left for the folder.
  const room = 65536 - (bytes(collectInput([row("/")])) - 1);
  const exactWide = [row(`/${"\u00e9".repeat((room - 2) / 2)}a`)];
  assert.equal(bytes(collectInput(exactWide)), 65536);
  assert.equal(checkList(exactWide), null);
  assert.equal(checkList([row(`/${"\u00e9".repeat((room - 2) / 2)}aa`)]), LONG_ERROR);
  // A backslash is two bytes in the JSON text.
  const slashes = [row(`/${"\\".repeat(40000)}`)];
  assert.ok(slashes[0].folder.length < 65536);
  assert.equal(checkList(slashes), LONG_ERROR);
});

test("checkList reports row errors, then the duplicate, then the count, then the length", () => {
  const many = Array.from({ length: 65 }, (_, index) => row(`/${index}${"x".repeat(2000)}`));
  assert.ok(bytes(collectInput(many)) > 65536);
  assert.equal(checkList(many), COUNT_ERROR);
  assert.equal(checkList([...many, row("/bad", "no id")]), ID_ERROR);
  assert.equal(checkList([...many, many[0]]), ONCE_ERROR);
  const long = [row(`/${"a".repeat(40000)}`), row(`/${"b".repeat(40000)}`)];
  assert.equal(checkList(long), LONG_ERROR);
});

test("commandText puts the ID in and refuses anything but a UUID", () => {
  assert.equal(commandText("p --resume {id}", U1), `p --resume ${U1}`);
  assert.throws(() => commandText("x {id}", "1; rm -rf ~"), (error) => error instanceof Error && error.message === "Not a conversation ID");
});

test("commandText replaces every {id} and nothing else", () => {
  assert.equal(commandText("{id}", U1), U1);
  assert.equal(commandText("a {id} b {id}", U1), `a ${U1} b ${U1}`);
  assert.equal(commandText("{id}{id}", U1), U1 + U1);
  assert.equal(commandText("no placeholder", U1), "no placeholder");
  assert.equal(commandText("{ID} {id } { id}", U1), "{ID} {id } { id}");
});

test("commandText does not read $-patterns in the template or in the replacement", () => {
  assert.equal(commandText("x '$&' $1 $` $' $$ {id}", U1), `x '$&' $1 $\` $' $$ ${U1}`);
  assert.equal(commandText("$& {id} $&", U1), `$& ${U1} $&`);
  assert.equal(commandText("{id}$1", U1), `${U1}$1`);
});

test("commandText accepts a UUID in either case and keeps the spelling", () => {
  const upper = "ABCDEF12-3456-7890-ABCD-EF1234567890";
  const mixed = "abcdef12-3456-7890-aBcD-ef1234567890";
  assert.equal(commandText("c {id}", upper), `c ${upper}`);
  assert.equal(commandText("c {id}", mixed), `c ${mixed}`);
});

test("commandText refuses every ID that is not exactly a UUID, and the error does not say the ID", () => {
  const refused = [
    "", "1", "1; rm -rf ~", "$(id)", "`id`", "--help",
    U1.slice(1), `${U1}0`, `${U1}\n`, `\n${U1}`, ` ${U1}`, `${U1} `, `${U1};id`, `${U1}\u2028`,
    U1.replaceAll("-", ""), U1.replace("4111", "411"), U1.replace("1111-4111", "11114111"),
    "g1111111-1111-4111-8111-111111111111", "11111111-1111-4111-8111-11111111111z",
    "11111111-1111-4111-8111-1111111111111", "1111111-1111-4111-8111-111111111111",
    `${U1}\n${U1}`, "１".repeat(8) + U1.slice(8),
    null, undefined, 5, {}, [U1], { toString: () => U1 },
  ];
  for (const id of refused) {
    assert.throws(() => commandText("x {id}", id), (error) => error instanceof Error && error.message === "Not a conversation ID", JSON.stringify(id));
  }
});

test("collectInput gives the folders as JSON, and no command", () => {
  assert.equal(collectInput([row("~/.claude", "claude --resume {id}"), row("/b")]), '{"folders":["~/.claude","/b"]}');
  assert.equal(collectInput([]), '{"folders":[]}');
  assert.equal(collectInput(DEFAULT_COMMANDS), '{"folders":["~/.claude","~/.codex"]}');
  const tricky = [row('/a"b\\c'), row("/é中")];
  assert.deepEqual(JSON.parse(collectInput(tricky)), { folders: ['/a"b\\c', "/é中"] });
  assert.ok(!collectInput(DEFAULT_COMMANDS).includes("resume"));
});
