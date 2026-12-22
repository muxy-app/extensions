import { test } from "node:test";
import assert from "node:assert/strict";
import { loadSource } from "@/diff/sources";

const EXEC_CAP = 4 * 1024 * 1024;

function mockExec(files) {
  const reads = { running: 0, most: 0, total: 0 };
  const reply = (stdout = "") => ({ exitCode: 0, stdout: stdout.slice(0, EXEC_CAP), stderr: "" });
  globalThis.muxy = {
    exec: async (argv) => {
      if (argv[1] === "status") return reply(`## main\0${[...files.keys()].map((path) => `?? ${path}\0`).join("")}`);
      if (argv[0] !== "sh") return reply();
      const [max, marker, ...paths] = argv.slice(4);
      reads.total += 1;
      reads.running += 1;
      reads.most = Math.max(reads.most, reads.running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      reads.running -= 1;
      return reply(paths.map((path) => `${files.get(path).slice(0, Number(max))}${marker}0`).join(""));
    },
  };
  return reads;
}

const patchOf = async () => (await loadSource("/r", {})).groups[1].patch;

test("untracked files cut off by the output cap are read again, 12 at a time", async () => {
  const body = "x".repeat(900 * 1024);
  const files = new Map(Array.from({ length: 300 }, (_, index) => [`f${index}.txt`, `file ${index}\n${body}`]));
  const reads = mockExec(files);
  const patch = await patchOf();
  assert.equal(reads.most, 12);
  assert.equal(reads.total, 12 + 300 - 12 * 4);
  assert.equal(patch.match(/^\+file \d+$/gm).length, 300);
  assert.ok(!patch.includes("Binary files"));
});

test("small untracked files need one read per batch", async () => {
  const reads = mockExec(new Map(Array.from({ length: 60 }, (_, index) => [`f${index}.txt`, `file ${index}\n`])));
  assert.equal((await patchOf()).match(/^\+file \d+$/gm).length, 60);
  assert.equal(reads.total, 3);
});
