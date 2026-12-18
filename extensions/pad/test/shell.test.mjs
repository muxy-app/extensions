import { test } from "node:test";
import assert from "node:assert/strict";
import { listCall, readCall, writeCall, statCall, renameCall, trashCall, parseList } from "../src/shell.js";

const DIR = "/Users/someone/Documents/MyAlfred/01_Notes";

test("every call runs a static zsh script and passes paths as positional args", () => {
  for (const call of [listCall(DIR), readCall(`${DIR}/a b.md`), statCall(`${DIR}/a.md`), renameCall(DIR, "a.md", "b.md"), trashCall(DIR, "a.md")]) {
    assert.equal(call.argv[0], "zsh");
    assert.equal(call.argv[1], "-c");
    assert.equal(call.argv[3], "zsh");
    assert.ok(!call.argv[2].includes(DIR), "path must not be interpolated into the script");
  }
});

test("readCall passes the path verbatim, even with spaces", () => {
  const call = readCall(`${DIR}/a b.md`);
  assert.deepEqual(call.argv.slice(4), [`${DIR}/a b.md`]);
  assert.equal(call.stdin, undefined);
});

test("writeCall sends content on stdin, not in argv", () => {
  const call = writeCall(`${DIR}/x.md`, "# hi\n");
  assert.equal(call.stdin, "# hi\n");
  assert.deepEqual(call.argv.slice(4), [`${DIR}/x.md`]);
});

test("renameCall never overwrites (mv -n)", () => {
  const call = renameCall(DIR, "a.md", "b.md");
  assert.match(call.argv[2], /mv -n/);
});

test("parseList reads tab separated mtime and name lines, ms precision", () => {
  const out = "1700000000\talpha.md\n1800000000\tbeta.md\n";
  assert.deepEqual(parseList(out), [
    { name: "alpha.md", mtime: 1700000000000 },
    { name: "beta.md", mtime: 1800000000000 },
  ]);
});

test("parseList ignores blank lines and returns [] for empty output", () => {
  assert.deepEqual(parseList(""), []);
  assert.deepEqual(parseList("\n\n"), []);
});

test("expandHomeCall turns a leading ~ into the home folder and leaves other paths alone", async () => {
  const { execFileSync } = await import("node:child_process");
  const { homedir } = await import("node:os");
  const { expandHomeCall } = await import("../src/shell.js");
  const run = (dir) => {
    const [command, ...args] = expandHomeCall(dir).argv;
    return execFileSync(command, args, { encoding: "utf8" }).trim();
  };
  assert.equal(run("~/Notes folder"), `${homedir()}/Notes folder`);
  assert.equal(run("/var/notes ~x"), "/var/notes ~x");
});
